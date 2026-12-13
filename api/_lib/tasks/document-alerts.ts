import { createClient } from '@supabase/supabase-js'
import type { VercelRequest, VercelResponse } from '../http-types.js'
import { isAuthorizedCron } from '../cron.js'

/** Cron diario: avisos de vencimiento de documentos (30, 15 y 7 días, y vencidos) de cursos y de contratos (30 y 7 días, y vencidos). Idempotente. */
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
  const docs = await admin.rpc('generate_document_alerts')
  // Los cursos se intentan siempre: si falta la migración de cursos, los documentos igual se avisan.
  const courses = await admin.rpc('generate_course_alerts')
  const contracts = await admin.rpc('generate_contract_alerts')
  if (docs.error) console.error('document-alerts failed', docs.error.message)
  if (courses.error) console.error('course-alerts failed', courses.error.message)
  if (contracts.error) console.error('contract-alerts failed', contracts.error.message)
  if (docs.error || courses.error || contracts.error) {
    res.status(500).json({ error: 'No se pudieron generar los avisos' })
    return
  }
  res.status(200).json({ ok: true, created: docs.data, courses: courses.data, contracts: contracts.data })
}
