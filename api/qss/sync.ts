import type { VercelRequest, VercelResponse } from '../_lib/http-types.js'
import { pollConnections, processOutbox } from '../_lib/qss.js'
import { encryptionKey, requireTenantAdmin, syncDeps } from '../_lib/qssRuntime.js'
import { allow, clientIp, LIMITS } from '../_lib/rateLimit.js'
import { adminClient } from '../_lib/stripe.js'

/** "Sincronizar ahora": barrido de respaldo y envío de pendientes de esa empresa. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).json({ error: 'Método no permitido' })
    return
  }
  const admin = adminClient()
  const key = encryptionKey()
  if (!admin || !key) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  if (!(await allow(admin, LIMITS.sync, clientIp(req.headers)))) {
    res.setHeader('Retry-After', '600')
    res.status(429).json({ error: 'Demasiadas sincronizaciones. Espera unos minutos.' })
    return
  }
  const auth = await requireTenantAdmin(admin, req.headers.authorization, (req.body as { tenantId?: unknown } | null)?.tenantId)
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error })
    return
  }
  try {
    const deps = syncDeps(admin, key)
    const poll = await pollConnections(deps, auth.tenantId, 20_000)
    const out = await processOutbox(deps, 20, auth.tenantId)
    res.status(200).json({ ok: true, polled: poll.polled, applied: poll.applied, sent: out.sent, failed: poll.failed + out.failed })
  } catch (err) {
    console.error('qss/sync failed', err instanceof Error ? err.message : 'unknown')
    res.status(502).json({ error: 'No se pudo sincronizar' })
  }
}
