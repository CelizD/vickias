import { useState, type FormEvent } from 'react'
import { createInvitation, sendInvitationEmail } from '../lib/api'
import { buildInviteLink, buildInviteMailto, isValidEmail } from '../lib/invitations'
import { ErrorNote } from './Shell'

interface Props {
  tenantId: string
  tenantName: string
  kind: 'member' | 'external'
  companyId?: string
  roles: Array<{ value: string; label: string }>
  onCreated: () => void
}

/** Crea una invitación y muestra el enlace UNA vez (el servidor solo guarda su hash). */
export function InviteBox({ tenantId, tenantName, kind, companyId, roles, onCreated }: Props) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState(roles[0]?.value ?? '')
  const [link, setLink] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [emailed, setEmailed] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (!isValidEmail(email)) {
      setError('Escribe un correo válido.')
      return
    }
    setBusy(true)
    try {
      const token = await createInvitation({ tenantId, kind, role, email, companyId })
      setLink(buildInviteLink(window.location.origin, token))
      setSentTo(email.trim().toLowerCase())
      setCopied(false)
      setEmailed(await sendInvitationEmail(token))
      setEmail('')
      onCreated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la invitación.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="invite">
      <form className="row" onSubmit={submit}>
        <input type="email" placeholder="correo@ejemplo.com" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <select value={role} onChange={(e) => setRole(e.target.value)}>
          {roles.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </select>
        <button className="btn" disabled={busy}>
          Invitar
        </button>
      </form>
      <ErrorNote message={error} />
      {link && (
        <div className="notice">
          <p>
            {emailed ? (
              <>
                Enviamos la invitación por correo a <strong>{sentTo}</strong>.
              </>
            ) : (
              <>
                Invitación para <strong>{sentTo}</strong> (no se pudo enviar el correo automáticamente).
              </>
            )}{' '}
            Este enlace se muestra una sola vez y vence en 7 días:
          </p>
          <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
          <div className="row">
            <button
              className="btn ghost"
              onClick={() => {
                void navigator.clipboard.writeText(link).then(() => setCopied(true)).catch(() => undefined)
              }}
            >
              {copied ? 'Copiado' : 'Copiar enlace'}
            </button>
            {!emailed && (
              <a className="btn ghost" href={buildInviteMailto(sentTo, link, tenantName)}>
                Enviar desde mi correo
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
