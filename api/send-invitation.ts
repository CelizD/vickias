import { createClient } from '@supabase/supabase-js'
import { verifyUserWithMfa } from './_lib/auth.js'
import type { VercelRequest, VercelResponse } from './_lib/http-types.js'
import { sendInvitationEmail, type InvitationRecord } from './_lib/invitation.js'
import { createMailer, resolveAppUrl } from './_lib/mail.js'
import { allow, clientIp, LIMITS } from './_lib/rateLimit.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).json({ error: 'Método no permitido' })
    return
  }
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  if (!(await allow(admin, LIMITS.invitation, clientIp(req.headers)))) {
    res.setHeader('Retry-After', '3600')
    res.status(429).json({ error: 'Demasiados envíos. Intenta más tarde.' })
    return
  }
  const auth = await verifyUserWithMfa(admin, req.headers.authorization)
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error })
    return
  }
  const mailer = createMailer(process.env)
  try {
    const result = await sendInvitationEmail(
      {
        async getUserId() {
          return auth.userId
        },
        async findByHash(hash) {
          const { data } = await admin
            .from('invitations')
            .select('id, email, kind, role, created_by, email_sent_at, expires_at, accepted_at, revoked_at, tenants(name), external_companies(name)')
            .eq('token_hash', hash)
            .maybeSingle()
          if (!data) return null
          const row = data as unknown as Omit<InvitationRecord, 'tenant_name' | 'company_name'> & {
            tenants: { name: string } | null
            external_companies: { name: string } | null
          }
          return { ...row, tenant_name: row.tenants?.name ?? '', company_name: row.external_companies?.name ?? null }
        },
        async markSent(id) {
          await admin.from('invitations').update({ email_sent_at: new Date().toISOString() }).eq('id', id)
        },
        send: mailer ? (to, email) => mailer.send({ to, ...email }) : null,
        appUrl: resolveAppUrl(process.env.APP_URL),
      },
      req.headers.authorization,
      (req.body as { token?: unknown } | null)?.token,
    )
    res.status(result.status).json(result.body)
  } catch (err) {
    console.error('send-invitation failed', err instanceof Error ? err.message : 'unknown')
    res.status(502).json({ error: 'No se pudo enviar el correo' })
  }
}
