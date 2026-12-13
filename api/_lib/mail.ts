export interface MailMessage {
  to: string
  subject: string
  html: string
  text: string
}

export interface Mailer {
  send(message: MailMessage): Promise<void>
}

/** Resend por HTTPS. Devuelve null si el correo no está configurado (la app sigue funcionando sin correo). */
export function createMailer(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Mailer | null {
  const apiKey = env.RESEND_API_KEY
  const from = env.MAIL_FROM
  if (!apiKey || !from) return null
  return {
    async send(m) {
      const res = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to: [m.to], subject: m.subject, html: m.html, text: m.text }),
        signal: AbortSignal.timeout(10000),
      })
      // No se registra el cuerpo de la respuesta: puede incluir datos del destinatario.
      if (!res.ok) throw new Error(`Resend respondió ${res.status}`)
    },
  }
}

/** Base pública de la app, sin barra final. Solo https (o http en localhost). */
export function resolveAppUrl(value: string | undefined): string | null {
  if (!value) return null
  try {
    const u = new URL(value)
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1'
    if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) return null
    return `${u.origin}`
  } catch {
    return null
  }
}
