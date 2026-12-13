import { createHmac, timingSafeEqual } from 'node:crypto'
import net from 'node:net'

// ---------------------------------------------------------------------------
// Firma de webhooks de QSS: X-QSS-Signature: t=<segundos>,v1=<hmac_sha256("t.cuerpo")>
// ---------------------------------------------------------------------------
export function verifySignature(rawBody: string, header: string | undefined, secret: string, nowMs = Date.now(), toleranceSec = 300): boolean {
  if (!header || !secret) return false
  const parts: Record<string, string> = {}
  for (const p of header.split(',')) {
    const i = p.indexOf('=')
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim()
  }
  const ts = Number(parts.t)
  const given = parts.v1
  if (!Number.isFinite(ts) || !given || !/^[0-9a-f]{64}$/i.test(given)) return false
  if (Math.abs(Math.floor(nowMs / 1000) - ts) > toleranceSec) return false
  const expected = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex')
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given.toLowerCase()))
}

// ---------------------------------------------------------------------------
// Protección contra SSRF: solo https hacia direcciones públicas.
// ---------------------------------------------------------------------------
export function isBlockedIp(ip: string): boolean {
  const v = net.isIP(ip)
  if (v === 4) {
    const [a, b, c] = ip.split('.').map(Number)
    return (
      a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19)) || a >= 224
    )
  }
  if (v === 6) {
    const h = ip.toLowerCase()
    if (h === '::' || h === '::1') return true
    const mapped = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(h)
    if (mapped) {
      if (mapped[1]) return isBlockedIp(mapped[1])
      const hi = parseInt(mapped[2], 16)
      const lo = parseInt(mapped[3], 16)
      return isBlockedIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`)
    }
    const first = parseInt(h.split(':')[0] || '0', 16)
    return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80 || (first & 0xff00) === 0xff00
  }
  return true // no es una IP válida
}

export function validateBaseUrl(input: unknown): { ok: true; origin: string } | { ok: false; error: string } {
  if (typeof input !== 'string' || input.length > 200) return { ok: false, error: 'Dirección de QSS inválida.' }
  let u: URL
  try {
    u = new URL(input.trim())
  } catch {
    return { ok: false, error: 'Dirección de QSS inválida.' }
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'La dirección de QSS debe empezar con https://' }
  if (u.username || u.password) return { ok: false, error: 'La dirección no debe incluir usuario ni contraseña.' }
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return { ok: false, error: 'Usa solo el dominio de QSS, sin rutas (por ejemplo https://qss.miempresa.com).' }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || (net.isIP(host) && isBlockedIp(host))) {
    return { ok: false, error: 'Esa dirección no es pública.' }
  }
  if (!net.isIP(host) && !host.includes('.')) return { ok: false, error: 'Esa dirección no es pública.' }
  return { ok: true, origin: u.origin }
}

export type Resolver = (hostname: string) => Promise<string[]>

export async function assertPublicHost(hostname: string, resolve: Resolver): Promise<void> {
  const h = hostname.replace(/^\[|\]$/g, '')
  const addrs = net.isIP(h) ? [h] : await resolve(h)
  if (addrs.length === 0 || addrs.some(isBlockedIp)) throw new Error('La dirección de QSS no es pública.')
}

// ---------------------------------------------------------------------------
// Cliente mínimo de la API REST de QSS
// ---------------------------------------------------------------------------
export interface QssOrderRecord {
  orderId: string
  folio: string
  title: string
  orderType: string
  priority: string
  status: string
  equipmentCode: string
  equipmentName: string
  completedAt: string | null
}

export interface QssClientDeps {
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: 'error'; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>
  resolve: Resolver
  timeoutMs?: number
}

const MAX_BODY = 2_000_000
const str = (v: unknown, max: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '')

export function normalizeOrders(payload: unknown, limit = 500): QssOrderRecord[] {
  const arr = Array.isArray(payload) ? payload : Array.isArray((payload as any)?.items) ? (payload as any).items : Array.isArray((payload as any)?.data) ? (payload as any).data : []
  const out: QssOrderRecord[] = []
  for (const o of arr as Array<Record<string, unknown>>) {
    const id = str(o?.id, 120)
    if (!id) continue
    out.push({
      orderId: id, folio: str(o.folio, 60), title: str(o.title, 200), orderType: str(o.orderType, 40), priority: str(o.priority, 40),
      status: str(o.status, 40), equipmentCode: str(o.equipmentCode, 60), equipmentName: str(o.equipmentName, 200),
      completedAt: typeof o.completedAt === 'string' ? o.completedAt : null,
    })
    if (out.length >= limit) break
  }
  return out
}

export class QssClient {
  constructor(private deps: QssClientDeps) {}

  private async call(baseUrl: string, apiKey: string, method: string, path: string, body?: unknown): Promise<unknown> {
    const v = validateBaseUrl(baseUrl)
    if (!v.ok) throw new Error(v.error)
    await assertPublicHost(new URL(v.origin).hostname, this.deps.resolve)
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), this.deps.timeoutMs ?? 10_000)
    try {
      const res = await this.deps.fetch(`${v.origin}${path}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', 'User-Agent': 'QSS-Communication/1.0', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: ctl.signal,
      })
      if (res.status === 401 || res.status === 403) throw new Error(`QSS rechazó la clave (HTTP ${res.status}). Revisa que sea válida y tenga el permiso necesario.`)
      if (!res.ok) throw new Error(`QSS respondió HTTP ${res.status}.`)
      const text = (await res.text()).slice(0, MAX_BODY)
      try {
        return text ? JSON.parse(text) : null
      } catch {
        throw new Error('QSS devolvió una respuesta que no es JSON.')
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async listOrders(baseUrl: string, apiKey: string): Promise<QssOrderRecord[]> {
    return normalizeOrders(await this.call(baseUrl, apiKey, 'GET', '/api/work-orders'))
  }

  async setStatus(baseUrl: string, apiKey: string, orderId: string, status: 'in_progress' | 'completed'): Promise<void> {
    await this.call(baseUrl, apiKey, 'PUT', `/api/work-orders/${encodeURIComponent(orderId)}`, { status })
  }
}

// ---------------------------------------------------------------------------
// Casos de uso (con dependencias inyectadas)
// ---------------------------------------------------------------------------
export interface Result {
  status: number
  body: Record<string, unknown>
}

export interface WebhookDeps {
  findConnection(id: string): Promise<{ tenantId: string; secretEnc: string; status: string } | null>
  decrypt(blob: string): string
  ingest(tenantId: string, delivery: string, event: string, data: Record<string, unknown>): Promise<string>
  nowMs?: number
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function handleWebhook(deps: WebhookDeps, connectionId: unknown, rawBody: string, headers: Record<string, string | undefined>): Promise<Result> {
  if (typeof connectionId !== 'string' || !UUID.test(connectionId)) return { status: 404, body: { error: 'No encontrado' } }
  const conn = await deps.findConnection(connectionId)
  if (!conn) return { status: 404, body: { error: 'No encontrado' } }
  let secret: string
  try {
    secret = deps.decrypt(conn.secretEnc)
  } catch {
    return { status: 500, body: { error: 'Conexión mal configurada' } }
  }
  // La firma se verifica ANTES de interpretar el cuerpo.
  if (!verifySignature(rawBody, headers['x-qss-signature'], secret, deps.nowMs)) return { status: 401, body: { error: 'Firma inválida' } }
  if (conn.status === 'paused') return { status: 200, body: { ignored: 'paused' } }
  let payload: any
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return { status: 400, body: { error: 'JSON inválido' } }
  }
  const event = str(headers['x-qss-event'] ?? payload?.event, 60)
  if (event === 'webhook.test') return { status: 200, body: { ok: true } }
  const delivery = str(headers['x-qss-delivery'] ?? payload?.id, 200)
  const data = payload?.data
  if (!delivery || !data || typeof data !== 'object') return { status: 400, body: { error: 'Evento incompleto' } }
  const outcome = await deps.ingest(conn.tenantId, delivery, event, data as Record<string, unknown>)
  return { status: 200, body: { outcome } }
}

export interface SyncDeps {
  client: Pick<QssClient, 'listOrders' | 'setStatus'>
  decrypt(blob: string): string
  pollTargets(tenantId?: string): Promise<Array<{ tenantId: string; baseUrl: string; apiKeyEnc: string }>>
  pollResult(tenantId: string, error: string | null): Promise<void>
  ingest(tenantId: string, delivery: string, event: string, data: Record<string, unknown>): Promise<string>
  claim(limit: number): Promise<Array<{ id: string; action: 'start' | 'complete'; qssOrderId: string; baseUrl: string; apiKeyEnc: string }>>
  outboxResult(id: string, error: string | null): Promise<void>
  now?: () => number
}

const norm = (s: string) => (s === 'completed' ? 'completed' : s === 'cancelled' || s === 'rejected' ? 'closed' : 'open')

/** Barrido de respaldo: por si un webhook se perdió. Idempotente (la entrega se identifica por orden + estado). */
export async function pollConnections(deps: SyncDeps, tenantId?: string, budgetMs = 40_000): Promise<{ polled: number; failed: number; applied: number }> {
  const start = (deps.now ?? Date.now)()
  let polled = 0, failed = 0, applied = 0
  for (const t of await deps.pollTargets(tenantId)) {
    if ((deps.now ?? Date.now)() - start > budgetMs) break
    try {
      const orders = await deps.client.listOrders(t.baseUrl, deps.decrypt(t.apiKeyEnc))
      for (const o of orders) {
        const out = await deps.ingest(t.tenantId, `poll:${o.orderId}:${norm(o.status)}`, 'work_order.sync', { ...o })
        if (out === 'applied') applied += 1
      }
      await deps.pollResult(t.tenantId, null)
      polled += 1
    } catch (e) {
      failed += 1
      await deps.pollResult(t.tenantId, e instanceof Error ? e.message : 'Error desconocido')
    }
  }
  return { polled, failed, applied }
}

/** Envía a QSS los cambios pendientes (iniciar / completar). Los fallos se reintentan hasta 5 veces. */
export async function processOutbox(deps: SyncDeps, limit = 20): Promise<{ sent: number; failed: number }> {
  let sent = 0, failed = 0
  for (const item of await deps.claim(limit)) {
    try {
      await deps.client.setStatus(item.baseUrl, deps.decrypt(item.apiKeyEnc), item.qssOrderId, item.action === 'start' ? 'in_progress' : 'completed')
      await deps.outboxResult(item.id, null)
      sent += 1
    } catch (e) {
      failed += 1
      await deps.outboxResult(item.id, e instanceof Error ? e.message : 'Error desconocido')
    }
  }
  return { sent, failed }
}
