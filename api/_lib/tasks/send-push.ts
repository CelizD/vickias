import type { VercelRequest, VercelResponse } from '../http-types.js'
import webpush from 'web-push'
import { isAuthorizedCron } from '../cron.js'
import { processPush, type PushRow } from '../push.js'
import { adminClient } from '../stripe.js'

/** Cada minuto (o por un Database Webhook de Supabase al insertar en `notifications`): envía los avisos push pendientes. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (!isAuthorizedCron(req.headers.authorization, process.env.CRON_SECRET)) {
    res.status(401).json({ error: 'No autorizado' })
    return
  }
  const admin = adminClient()
  if (!admin) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  const { VAPID_PUBLIC_KEY: pub, VAPID_PRIVATE_KEY: priv, VAPID_SUBJECT: subject } = process.env
  if (!pub || !priv || !subject) {
    res.status(200).json({ ok: true, skipped: 'push sin configurar' })
    return
  }
  try {
    webpush.setVapidDetails(subject, pub, priv)
    const out = await processPush({
      async claim(limit) {
        const { data, error } = await admin.rpc('push_claim', { p_limit: limit })
        if (error) throw new Error('push_claim')
        return data as PushRow[]
      },
      async send(sub, payload) {
        await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 3600, urgency: 'high', timeout: 8000 })
      },
      async result(id, n) {
        const { error } = await admin.rpc('push_result', { p_notification: id, p_delivered: n })
        if (error) throw new Error('push_result')
      },
      async drop(id) {
        await admin.rpc('push_drop', { p_sub: id })
      },
    })
    res.status(200).json({ ok: true, ...out })
  } catch (err) {
    console.error('send-push failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'Error al enviar' })
  }
}
