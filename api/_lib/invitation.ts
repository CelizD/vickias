import { createHash } from 'node:crypto'
import { invitationEmail, type EmailContent } from './templates.js'

export const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex')

export interface InvitationRecord {
  id: string
  email: string
  kind: 'member' | 'external'
  role: string
  created_by: string | null
  tenant_name: string
  company_name: string | null
  email_sent_at: string | null
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
}

export interface InvitationDeps {
  getUserId(jwt: string): Promise<string | null>
  findByHash(hash: string): Promise<InvitationRecord | null>
  markSent(id: string): Promise<void>
  /** null = correo no configurado. */
  send: ((to: string, email: EmailContent) => Promise<void>) | null
  appUrl: string | null
  now?: Date
}

const ROLE_LABEL: Record<string, string> = {
  admin: 'Administrador',
  coordinator: 'Coordinador',
  viewer: 'Solo lectura',
  ext_admin: 'Responsable',
  ext_technician: 'Técnico',
  ext_viewer: 'Solo lectura',
}

export interface HandlerResult {
  status: number
  body: Record<string, unknown>
}

/**
 * Envía el correo de una invitación recién creada. Solo lo puede pedir quien la creó, una sola vez,
 * y el destinatario y el contenido salen de la base de datos (nunca del cliente): no sirve como relé de correo.
 */
export async function sendInvitationEmail(deps: InvitationDeps, authHeader: string | undefined, token: unknown): Promise<HandlerResult> {
  const jwt = /^Bearer (.+)$/.exec(authHeader ?? '')?.[1]
  if (!jwt) return { status: 401, body: { error: 'No autorizado' } }
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return { status: 400, body: { error: 'Token inválido' } }

  const userId = await deps.getUserId(jwt)
  if (!userId) return { status: 401, body: { error: 'No autorizado' } }

  const inv = await deps.findByHash(hashToken(token))
  // Misma respuesta para "no existe" y "no es tuya": no revela qué invitaciones existen.
  if (!inv || inv.created_by !== userId) return { status: 404, body: { error: 'Invitación no encontrada' } }
  const now = deps.now ?? new Date()
  if (inv.accepted_at || inv.revoked_at || new Date(inv.expires_at) <= now) {
    return { status: 410, body: { error: 'La invitación ya no está vigente' } }
  }
  if (inv.email_sent_at) return { status: 409, body: { error: 'El correo de esta invitación ya se envió' } }
  if (!deps.send || !deps.appUrl) return { status: 200, body: { sent: false, reason: 'mail_not_configured' } }

  const link = `${deps.appUrl}/invitar/${encodeURIComponent(token)}`
  await deps.send(
    inv.email,
    invitationEmail({ tenantName: inv.tenant_name, roleLabel: ROLE_LABEL[inv.role] ?? inv.role, companyName: inv.company_name, link }),
  )
  await deps.markSent(inv.id)
  return { status: 200, body: { sent: true } }
}
