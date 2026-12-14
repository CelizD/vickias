import type { VercelRequest, VercelResponse } from '../http-types.js'
import { isAuthorizedCron } from '../cron.js'
import { pollConnections, processOutbox, syncProviders } from '../qss.js'
import { encryptionKey, syncDeps } from '../qssRuntime.js'
import { adminClient } from '../stripe.js'

/** Cada 15 min: envía a QSS lo pendiente y hace el barrido de respaldo de OT. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (!isAuthorizedCron(req.headers.authorization, process.env.CRON_SECRET)) {
    res.status(401).json({ error: 'No autorizado' })
    return
  }
  const admin = adminClient()
  const key = encryptionKey()
  if (!admin || !key) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  try {
    const deps = syncDeps(admin, key)
    const out = await processOutbox(deps, 50)
    const poll = await pollConnections(deps, undefined, 40_000)
    const providers = await syncProviders(deps)
    res.status(200).json({ ok: true, sent: out.sent, polled: poll.polled, applied: poll.applied, providers: providers.synced, failed: out.failed + poll.failed })
  } catch (err) {
    console.error('cron qss-sync failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'Error al sincronizar' })
  }
}
