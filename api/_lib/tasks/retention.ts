import { createClient } from '@supabase/supabase-js'
import type { VercelRequest, VercelResponse } from '../http-types.js'
import { isAuthorizedCron } from '../cron.js'
import { purgeOrphanFiles } from '../storageCleanup.js'

/** Cron semanal: borra datos operativos viejos (notificaciones, eventos y envíos de QSS, límites, invitaciones sin usar). No toca la bitácora ni los trabajos. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (!isAuthorizedCron(req.headers.authorization, process.env.CRON_SECRET)) {
    res.status(401).json({ error: 'No autorizado' })
    return
  }
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    res.status(500).json({ error: 'Supabase no está configurado en el servidor' })
    return
  }
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data, error } = await admin.rpc('retention_cleanup')
  if (error) {
    console.error('retention failed', error.message)
    res.status(500).json({ error: 'No se pudo limpiar' })
    return
  }
  let files: Awaited<ReturnType<typeof purgeOrphanFiles>> | null = null
  try {
    files = await purgeOrphanFiles(admin)
  } catch (err) {
    // Si falta la migración 22 o falla el almacenamiento, la limpieza de datos ya se hizo: se informa y se sigue.
    console.error('orphan files failed', err instanceof Error ? err.message : 'unknown')
  }
  res.status(200).json({ ok: true, removed: data, files })
}
