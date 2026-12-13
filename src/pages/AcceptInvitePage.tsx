import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { BrandLogo } from '../components/BrandLogo'
import { AuthForm } from '../components/AuthForm'
import { ErrorNote } from '../components/Shell'
import { acceptInvitation, previewInvitation, type InvitationPreview } from '../lib/api'
import { useAuth } from '../lib/auth'
import { EXT_ROLE_LABEL, TENANT_ROLE_LABEL, type ExtRole, type TenantRole } from '../lib/types'

export function AcceptInvitePage() {
  const { token = '' } = useParams()
  const { session, loading, signOut } = useAuth()
  const navigate = useNavigate()
  const [preview, setPreview] = useState<InvitationPreview | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    previewInvitation(token)
      .then(setPreview)
      .catch(() => setPreview(null))
  }, [token])

  if (loading || preview === undefined) return <main className="center">Cargando…</main>
  if (!preview) {
    return (
      <main className="auth-page">
        <section className="auth-card">
          <BrandLogo height={64} className="auth-logo" />
          <h1>Invitación no válida</h1>
          <p>El enlace venció, fue revocado o ya se usó. Pide a quien te invitó que genere uno nuevo.</p>
        </section>
      </main>
    )
  }

  const roleLabel =
    preview.kind === 'external'
      ? EXT_ROLE_LABEL[preview.role as ExtRole]
      : TENANT_ROLE_LABEL[preview.role as TenantRole]
  const wrongAccount = session && session.user.email?.toLowerCase() !== preview.email

  async function accept() {
    setBusy(true)
    setError(null)
    try {
      await acceptInvitation(token)
      navigate('/', { replace: true })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo aceptar la invitación.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
      <BrandLogo height={64} className="auth-logo" />
      <h1>Te invitaron a QSS Communication</h1>
      <div className="invite-box">
        <p>
          <strong>{preview.tenant_name}</strong> te invita como <strong>{roleLabel}</strong>
          {preview.company_name ? (
            <>
              {' '}
              de <strong>{preview.company_name}</strong>
            </>
          ) : null}
          .
        </p>
        <p className="muted">La invitación es para {preview.email}.</p>
      </div>
      {!session ? (
        <AuthForm fixedEmail={preview.email} defaultMode="register" />
      ) : wrongAccount ? (
        <div className="invite-box wrong">
          <p className="error">Iniciaste sesión con {session.user.email}, pero la invitación es para {preview.email}.</p>
          <button className="btn" onClick={() => void signOut()}>
            Cambiar de cuenta
          </button>
        </div>
      ) : (
        <>
          <ErrorNote message={error} />
          <button className="btn" onClick={() => void accept()} disabled={busy}>
            {busy ? 'Aceptando…' : 'Aceptar invitación'}
          </button>
        </>
      )}
      </section>
    </main>
  )
}
