import type { VercelRequest, VercelResponse } from '@vercel/node'
import { isAuthorizedCron } from '../_lib/cron'
import { pollConnections, processOutbox } from '../_lib/qss'
import { encryptionKey, syncDeps } from '../_lib/qssRuntime'
import { adminClient } from '../_lib/stripe'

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
    res.status(200).json({ ok: true, ...out, ...poll })
  } catch (err) {
    console.error('cron qss-sync failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'Error al sincronizar' })
  }
}
