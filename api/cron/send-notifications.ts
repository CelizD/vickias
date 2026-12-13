import { createClient } from '@supabase/supabase-js'
import type { VercelRequest, VercelResponse } from '@vercel/node'
import { isAuthorizedCron } from '../_lib/cron'
import { createMailer, resolveAppUrl } from '../_lib/mail'
import { MAX_ATTEMPTS, sendDigests, type PendingRow } from '../_lib/notifications'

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

  // Lo que la persona ya leyó dentro de la app no necesita correo.
  await admin.from('notifications').update({ email_state: 'skipped' }).eq('email_state', 'pending').not('read_at', 'is', null)

  try {
    const result = await sendDigests({
      appUrl,
      async fetchPending() {
        // Se espera 1 minuto para agrupar ráfagas en un solo correo.
        const cutoff = new Date(Date.now() - 60_000).toISOString()
        const { data, error } = await admin
          .from('notifications')
          .select('id, user_id, title, body, email_attempts')
          .eq('email_state', 'pending')
          .is('read_at', null)
          .lt('email_attempts', MAX_ATTEMPTS)
          .lt('created_at', cutoff)
          .order('created_at')
          .limit(500)
        if (error) throw new Error(error.message)
        return (data ?? []) as PendingRow[]
      },
      async recipients(userIds) {
        const { data } = await admin.from('profiles').select('id, email, full_name').in('id', userIds)
        return new Map((data ?? []).map((p) => [p.id as string, { email: p.email as string, name: (p.full_name as string) ?? '' }]))
      },
      send: (to, email) => mailer.send({ to, ...email }),
      async markSent(ids) {
        await admin.from('notifications').update({ email_state: 'sent', emailed_at: new Date().toISOString() }).in('id', ids)
      },
      async markSkipped(ids) {
        await admin.from('notifications').update({ email_state: 'skipped' }).in('id', ids)
      },
      async markFailed(rows) {
        for (const r of rows) {
          await admin.from('notifications').update({ email_attempts: r.attempts, email_state: r.final ? 'failed' : 'pending' }).eq('id', r.id)
        }
      },
    })
    res.status(200).json({ ok: true, ...result })
  } catch (err) {
    console.error('send-notifications failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'No se pudieron enviar las notificaciones' })
  }
}
