import { createClient } from '@supabase/supabase-js'
import type { VercelRequest, VercelResponse } from '../http-types.js'
import { isAuthorizedCron } from '../cron.js'
import { createMailer, resolveAppUrl } from '../mail.js'
import { sendDigests, type PendingRow } from '../notifications.js'

/** Cron: envía por correo las notificaciones pendientes, agrupadas por persona. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (!isAuthorizedCron(req.headers.authorization, process.env.CRON_SECRET)) {
    res.status(401).json({ error: 'No autorizado' })
    return
  }
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  const mailer = createMailer(process.env)
  const appUrl = resolveAppUrl(process.env.APP_URL)
  if (!url || !key) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  if (!mailer || !appUrl) {
    res.status(200).json({ ok: true, sent: 0, note: 'Correo no configurado' })
    return
  }
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })

  try {
    const result = await sendDigests({
      appUrl,
      async fetchPending() {
        const { data, error } = await admin.rpc('email_notifications_claim', { p_limit: 500 })
        if (error) throw new Error(error.message)
        return (data ?? []) as PendingRow[]
      },
      async recipients(userIds) {
        const out = new Map<string, { email: string; name: string }>()
        for (let i = 0; i < userIds.length; i += 100) {
          const { data, error } = await admin.from('profiles').select('id, email, full_name').in('id', userIds.slice(i, i + 100))
          if (error) throw new Error(error.message)
          for (const p of data ?? []) out.set(p.id as string, { email: p.email as string, name: (p.full_name as string) ?? '' })
        }
        return out
      },
      send: (to, email) => mailer.send({ to, ...email }),
      async markSent(ids) {
        for (let i = 0; i < ids.length; i += 100) {
          const { error } = await admin
            .from('notifications')
            .update({ email_state: 'sent', emailed_at: new Date().toISOString(), email_claimed_at: null })
            .in('id', ids.slice(i, i + 100))
          if (error) throw new Error(error.message)
        }
      },
      async markSkipped(ids) {
        for (let i = 0; i < ids.length; i += 100) {
          const { error } = await admin
            .from('notifications')
            .update({ email_state: 'skipped', email_claimed_at: null })
            .in('id', ids.slice(i, i + 100))
          if (error) throw new Error(error.message)
        }
      },
      async markFailed(rows) {
        for (const r of rows) {
          const { error } = await admin
            .from('notifications')
            .update({ email_attempts: r.attempts, email_state: r.final ? 'failed' : 'pending', email_claimed_at: null })
            .eq('id', r.id)
          if (error) throw new Error(error.message)
        }
      },
    })
    res.status(200).json({ ok: true, ...result })
  } catch (err) {
    console.error('send-notifications failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'No se pudieron enviar las notificaciones' })
  }
}
