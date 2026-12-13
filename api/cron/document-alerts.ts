import { createClient } from '@supabase/supabase-js'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { isAuthorizedCron } from '../_lib/cron'

/** Cron diario: genera avisos de vencimiento de documentos (30, 15 y 7 días, y vencidos). Es idempotente. */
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
  const { data, error } = await admin.rpc('generate_document_alerts')
  if (error) {
    console.error('document-alerts failed', error.message)
    res.status(500).json({ error: 'No se pudieron generar los avisos' })
    return
  }
  res.status(200).json({ ok: true, created: data })
}
