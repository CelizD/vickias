import { createClient } from '@supabase/supabase-js'
import { verifyUserWithMfa } from '../_lib/auth.js'
import type { VercelRequest, VercelResponse } from '../_lib/http-types.js'
import { allow, clientIp, LIMITS } from '../_lib/rateLimit.js'
import { bridgePoster, sendSupportRequest, supportAction, syncSupportRequests, type SupportDeps } from '../_lib/support.js'

/** POST /api/support/send {id} y POST /api/support/sync. Requieren sesión; los datos salen de la base, no del cliente. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).json({ error: 'Método no permitido' })
    return
  }
  const action = supportAction(req.query, req.url)
  if (!action) {
    res.status(404).json({ error: 'No encontrado' })
    return
  }
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  if (!(await allow(admin, LIMITS.support, clientIp(req.headers)))) {
    res.setHeader('Retry-After', '600')
    res.status(429).json({ error: 'Demasiadas solicitudes. Espera unos minutos.' })
    return
  }
  const auth = await verifyUserWithMfa(admin, req.headers.authorization)
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error })
    return
  }
  const ok = <T,>(r: { data: T; error: { message: string } | null }, what: string): T => {
    if (r.error) throw new Error(what)
    return r.data
  }
  const deps: SupportDeps = {
    async getUserId() {
      return auth.userId
    },
    async loadRequest(userId, id) {
      const rows = ok(await admin.rpc('support_request_for_send', { p_user: userId, p_id: id }), 'support_request_for_send') as unknown[]
      return (rows?.[0] as never) ?? null
    },
    async markSent(id, folio, status) {
      ok(await admin.rpc('support_mark_sent', { p_id: id, p_folio: folio, p_status: status }), 'support_mark_sent')
    },
    async markFailed(id) {
      ok(await admin.rpc('support_mark_failed', { p_id: id }), 'support_mark_failed')
    },
    async toSync(userId) {
      const rows = ok(await admin.rpc('support_requests_to_sync', { p_user: userId }), 'support_requests_to_sync') as { id: string }[]
      return (rows ?? []).map((r) => r.id)
    },
    async applySync(id, status, replies) {
      ok(await admin.rpc('support_apply_sync', { p_id: id, p_status: status, p_replies: replies }), 'support_apply_sync')
    },
    post: bridgePoster(process.env.QSS_SUPPORT_URL, process.env.COMMUNICATION_BRIDGE_SECRET),
  }
  try {
    const out =
      action === 'send'
        ? await sendSupportRequest(deps, req.headers.authorization, (req.body as { id?: unknown } | null)?.id)
        : await syncSupportRequests(deps, req.headers.authorization)
    res.status(out.status).json(out.body)
  } catch (err) {
    console.error('support failed', action, err instanceof Error ? err.message : 'unknown')
    res.status(502).json({ error: 'No se pudo completar la operación' })
  }
}
