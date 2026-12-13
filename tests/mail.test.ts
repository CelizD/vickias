import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { hashToken, sendInvitationEmail, type InvitationDeps, type InvitationRecord } from '../api/_lib/invitation'
import { createMailer, resolveAppUrl } from '../api/_lib/mail'
import { groupByUser, sendDigests, type DigestDeps, type PendingRow } from '../api/_lib/notifications'
import { digestEmail, escapeHtml, invitationEmail } from '../api/_lib/templates'

const TOKEN = 'a'.repeat(64)

describe('plantillas de correo', () => {
  it('escapan el contenido que viene de usuarios', () => {
    expect(escapeHtml(`<img src=x onerror="alert('1')">&`)).toBe('&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;')
    const e = invitationEmail({ tenantName: '<b>Evil</b>', roleLabel: 'Técnico', companyName: 'A"B', link: 'https://app.test/invitar/x"y' })
    expect(e.html).not.toContain('<b>Evil</b>')
    expect(e.html).toContain('&lt;b&gt;Evil&lt;/b&gt;')
    expect(e.html).not.toContain('x"y')
    expect(e.subject).toContain('<b>Evil</b>') // el asunto es texto plano, no HTML
  })
  it('el resumen limita la lista y usa el título si hay una sola novedad', () => {
    const many = Array.from({ length: 13 }, (_, i) => ({ title: `Aviso ${i}`, body: '' }))
    const e = digestEmail({ name: 'Ana', items: many, appUrl: 'https://app.test' })
    expect(e.subject).toBe('Tienes 13 novedades en QSS Communication')
    expect(e.html).toContain('…y 3 más.')
    expect(e.html).not.toContain('Aviso 12')
    expect(digestEmail({ name: '', items: [{ title: 'Solo uno', body: 'x' }], appUrl: 'https://a.test' }).subject).toBe('Solo uno')
  })
})

describe('configuración de correo', () => {
  it('sin clave o remitente no hay envío', () => {
    expect(createMailer({})).toBeNull()
    expect(createMailer({ RESEND_API_KEY: 'k' })).toBeNull()
  })
  it('envía a Resend con la clave en la cabecera, no en la URL', async () => {
    const f = vi.fn().mockResolvedValue({ ok: true, status: 200 })
    const mailer = createMailer({ RESEND_API_KEY: 'secret', MAIL_FROM: 'a@b.co' }, f as unknown as typeof fetch)!
    await mailer.send({ to: 'x@y.co', subject: 's', html: 'h', text: 't' })
    const [url, init] = f.mock.calls[0]
    expect(url).toBe('https://api.resend.com/emails')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret')
    expect(JSON.parse(init.body as string).to).toEqual(['x@y.co'])
  })
  it('un error de Resend no filtra el cuerpo de la respuesta', async () => {
    const f = vi.fn().mockResolvedValue({ ok: false, status: 422, text: async () => 'datos privados' })
    const mailer = createMailer({ RESEND_API_KEY: 'k', MAIL_FROM: 'a@b.co' }, f as unknown as typeof fetch)!
    await expect(mailer.send({ to: 'x@y.co', subject: 's', html: 'h', text: 't' })).rejects.toThrow('Resend respondió 422')
  })
  it('APP_URL solo acepta https (o localhost)', () => {
    expect(resolveAppUrl('https://app.test/ruta')).toBe('https://app.test')
    expect(resolveAppUrl('http://localhost:5173')).toBe('http://localhost:5173')
    expect(resolveAppUrl('http://evil.test')).toBeNull()
    expect(resolveAppUrl('javascript:alert(1)')).toBeNull()
    expect(resolveAppUrl(undefined)).toBeNull()
  })
})

const inv = (over: Partial<InvitationRecord> = {}): InvitationRecord => ({
  id: 'i1', email: 'nuevo@x.co', kind: 'external', role: 'ext_technician', created_by: 'u1', tenant_name: 'Empresa A',
  company_name: 'Acme', email_sent_at: null, expires_at: new Date(Date.now() + 86400000).toISOString(), accepted_at: null, revoked_at: null, ...over,
})

function invDeps(over: Partial<InvitationDeps> = {}, record: InvitationRecord | null = inv()) {
  const send = vi.fn().mockResolvedValue(undefined)
  const markSent = vi.fn().mockResolvedValue(undefined)
  const deps: InvitationDeps = {
    getUserId: async (jwt) => (jwt === 'good' ? 'u1' : null),
    findByHash: async () => record,
    markSent,
    send,
    appUrl: 'https://app.test',
    ...over,
  }
  return { deps, send, markSent }
}

describe('envío del correo de invitación', () => {
  it('el hash coincide con el de la base de datos (sha256 hex)', () => {
    expect(hashToken(TOKEN)).toBe(createHash('sha256').update(TOKEN).digest('hex'))
  })
  it('exige sesión y un token con el formato esperado', async () => {
    const { deps } = invDeps()
    expect((await sendInvitationEmail(deps, undefined, TOKEN)).status).toBe(401)
    expect((await sendInvitationEmail(deps, 'Bearer malo', TOKEN)).status).toBe(401)
    expect((await sendInvitationEmail(deps, 'Bearer good', 'corto')).status).toBe(400)
    expect((await sendInvitationEmail(deps, 'Bearer good', { $ne: 1 })).status).toBe(400)
  })
  it('solo quien creó la invitación puede pedir el correo (sin revelar si existe)', async () => {
    const { deps, send } = invDeps({}, inv({ created_by: 'otro' }))
    expect((await sendInvitationEmail(deps, 'Bearer good', TOKEN)).status).toBe(404)
    expect((await sendInvitationEmail(invDeps({}, null).deps, 'Bearer good', TOKEN)).status).toBe(404)
    expect(send).not.toHaveBeenCalled()
  })
  it('no envía invitaciones vencidas, revocadas, aceptadas o ya enviadas', async () => {
    for (const [over, status] of [
      [{ expires_at: new Date(Date.now() - 1000).toISOString() }, 410],
      [{ revoked_at: new Date().toISOString() }, 410],
      [{ accepted_at: new Date().toISOString() }, 410],
      [{ email_sent_at: new Date().toISOString() }, 409],
    ] as const) {
      const { deps, send } = invDeps({}, inv(over))
      expect((await sendInvitationEmail(deps, 'Bearer good', TOKEN)).status).toBe(status)
      expect(send).not.toHaveBeenCalled()
    }
  })
  it('envía al correo guardado en la base, con el enlace de APP_URL, y lo marca', async () => {
    const { deps, send, markSent } = invDeps()
    const r = await sendInvitationEmail(deps, 'Bearer good', TOKEN)
    expect(r).toEqual({ status: 200, body: { sent: true } })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toBe('nuevo@x.co')
    expect(send.mock.calls[0][1].html).toContain(`https://app.test/invitar/${TOKEN}`)
    expect(markSent).toHaveBeenCalledWith('i1')
  })
  it('sin correo configurado responde sent:false para que la app muestre el enlace', async () => {
    const { deps, markSent } = invDeps({ send: null })
    expect(await sendInvitationEmail(deps, 'Bearer good', TOKEN)).toEqual({ status: 200, body: { sent: false, reason: 'mail_not_configured' } })
    expect(markSent).not.toHaveBeenCalled()
  })
})

const row = (id: string, user: string, attempts = 0): PendingRow => ({ id, user_id: user, title: `T${id}`, body: '', email_attempts: attempts })

function digestDeps(rows: PendingRow[], over: Partial<DigestDeps> = {}) {
  const calls = { sent: [] as string[][], skipped: [] as string[][], failed: [] as Array<Array<{ id: string; attempts: number; final: boolean }>> }
  const deps: DigestDeps = {
    appUrl: 'https://app.test',
    fetchPending: async () => rows,
    recipients: async () => new Map([['u1', { email: 'u1@x.co', name: 'Uno' }], ['u2', { email: 'u2@x.co', name: 'Dos' }]]),
    send: vi.fn().mockResolvedValue(undefined),
    markSent: async (ids) => void calls.sent.push(ids),
    markSkipped: async (ids) => void calls.skipped.push(ids),
    markFailed: async (r) => void calls.failed.push(r),
    ...over,
  }
  return { deps, calls }
}

describe('resumen de notificaciones por correo', () => {
  it('agrupa por persona', () => {
    const g = groupByUser([row('1', 'u1'), row('2', 'u2'), row('3', 'u1')])
    expect([...g.keys()]).toEqual(['u1', 'u2'])
    expect(g.get('u1')!.map((r) => r.id)).toEqual(['1', '3'])
  })
  it('manda un solo correo por persona y marca todo como enviado', async () => {
    const { deps, calls } = digestDeps([row('1', 'u1'), row('2', 'u1'), row('3', 'u2')])
    expect(await sendDigests(deps)).toEqual({ sent: 3, failed: 0, skipped: 0 })
    expect(deps.send).toHaveBeenCalledTimes(2)
    expect(calls.sent).toEqual([['1', '2'], ['3']])
  })
  it('sin nada pendiente no hace nada', async () => {
    const { deps } = digestDeps([])
    expect(await sendDigests(deps)).toEqual({ sent: 0, failed: 0, skipped: 0 })
    expect(deps.send).not.toHaveBeenCalled()
  })
  it('una persona sin correo se omite y no bloquea a las demás', async () => {
    const { deps, calls } = digestDeps([row('1', 'fantasma'), row('2', 'u1')])
    expect(await sendDigests(deps)).toEqual({ sent: 1, failed: 0, skipped: 1 })
    expect(calls.skipped).toEqual([['1']])
  })
  it('un fallo reintenta después; al llegar al máximo queda como fallido; las demás siguen', async () => {
    const send = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined)
    const { deps, calls } = digestDeps([row('1', 'u1', 4), row('2', 'u2')], { send })
    expect(await sendDigests(deps)).toEqual({ sent: 1, failed: 1, skipped: 0 })
    expect(calls.failed).toEqual([[{ id: '1', attempts: 5, final: true }]])
    expect(calls.sent).toEqual([['2']])
  })
  it('un fallo con intentos disponibles no es definitivo', async () => {
    const { deps, calls } = digestDeps([row('1', 'u1', 0)], { send: vi.fn().mockRejectedValue(new Error('x')) })
    await sendDigests(deps)
    expect(calls.failed[0][0]).toEqual({ id: '1', attempts: 1, final: false })
  })
})
