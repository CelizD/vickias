import { lookup } from 'node:dns/promises'
import type { SupabaseClient } from '@supabase/supabase-js'
import { decryptSecret, parseKey } from './crypto.js'
import { QssClient, type SyncDeps, type WebhookDeps } from './qss.js'

type Admin = SupabaseClient

export function encryptionKey(): Buffer | null {
  return parseKey(process.env.INTEGRATION_ENCRYPTION_KEY)
}

export function qssClient(): QssClient {
  return new QssClient({
    fetch: (url, init) => fetch(url, init),
    resolve: async (h) => (await lookup(h, { all: true })).map((a) => a.address),
  })
}

const must = <T>(r: { data: T; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(what)
  return r.data
}

export function ingestVia(admin: Admin) {
  return async (tenantId: string, delivery: string, event: string, data: Record<string, unknown>) =>
    must(await admin.rpc('qss_ingest', { p_tenant: tenantId, p_delivery: delivery, p_event: event, p_data: data }), 'qss_ingest') as unknown as string
}

export function webhookDeps(admin: Admin, key: Buffer): WebhookDeps {
  return {
    async findConnection(id) {
      const rows = must(await admin.rpc('qss_connection_for_webhook', { p_id: id }), 'qss_connection_for_webhook') as Array<{ tenant_id: string; webhook_secret_enc: string; status: string }>
      const r = rows?.[0]
      return r ? { tenantId: r.tenant_id, secretEnc: r.webhook_secret_enc, status: r.status } : null
    },
    decrypt: (b) => decryptSecret(b, key),
    ingest: ingestVia(admin),
  }
}

export function syncDeps(admin: Admin, key: Buffer): SyncDeps {
  return {
    client: qssClient(),
    decrypt: (b) => decryptSecret(b, key),
    async pollTargets(tenantId) {
      const rows = must(await admin.rpc('qss_poll_targets'), 'qss_poll_targets') as Array<{ tenant_id: string; base_url: string; api_key_enc: string }>
      return rows.filter((r) => !tenantId || r.tenant_id === tenantId).map((r) => ({ tenantId: r.tenant_id, baseUrl: r.base_url, apiKeyEnc: r.api_key_enc }))
    },
    async pollResult(tenantId, error) {
      must(await admin.rpc('qss_poll_result', { p_tenant: tenantId, p_error: error }), 'qss_poll_result')
    },
    ingest: ingestVia(admin),
    async claim(limit) {
      const rows = must(await admin.rpc('qss_outbox_claim', { p_limit: limit }), 'qss_outbox_claim') as Array<{ id: string; action: 'start' | 'complete'; qss_order_id: string; base_url: string; api_key_enc: string }>
      return rows.map((r) => ({ id: r.id, action: r.action, qssOrderId: r.qss_order_id, baseUrl: r.base_url, apiKeyEnc: r.api_key_enc }))
    },
    async outboxResult(id, error) {
      must(await admin.rpc('qss_outbox_result', { p_id: id, p_error: error }), 'qss_outbox_result')
    },
  }
}

/** Valida el JWT y que sea administrador de la empresa. */
export async function requireTenantAdmin(admin: Admin, authHeader: string | undefined, tenantId: unknown): Promise<{ userId: string; tenantId: string } | { status: number; error: string }> {
  const jwt = /^Bearer (.+)$/.exec(authHeader ?? '')?.[1]
  if (!jwt) return { status: 401, error: 'No autorizado' }
  if (typeof tenantId !== 'string' || !/^[0-9a-f-]{36}$/i.test(tenantId)) return { status: 400, error: 'Empresa inválida' }
  const { data, error } = await admin.auth.getUser(jwt)
  if (error || !data.user) return { status: 401, error: 'No autorizado' }
  const { data: m, error: mErr } = await admin.from('tenant_members').select('role').eq('tenant_id', tenantId).eq('user_id', data.user.id).maybeSingle()
  if (mErr) {
    console.error('requireTenantAdmin lookup failed', mErr.code ?? 'unknown')
    return { status: 500, error: `No se pudo verificar tu rol (revisa SUPABASE_SERVICE_ROLE_KEY y sus permisos). Código: ${mErr.code ?? 'desconocido'}` }
  }
  if (m?.role !== 'admin') return { status: 403, error: 'Solo un administrador puede gestionar la integración' }
  return { userId: data.user.id, tenantId }
}
