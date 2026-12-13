import { useState } from 'react'
import { ErrorNote } from './Shell'
import { acceptMyInvitation, listMyInvitations, type PendingInvitation } from '../lib/api'
import { EXT_ROLE_LABEL, TENANT_ROLE_LABEL, type ExtRole, type TenantRole } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const roleLabel = (i: PendingInvitation) =>
  i.kind === 'member' ? (TENANT_ROLE_LABEL[i.role as TenantRole] ?? i.role) : (EXT_ROLE_LABEL[i.role as ExtRole] ?? i.role)

/** Aviso arriba de la pantalla: invitaciones pendientes a mi correo, con botón para aceptarlas. */
export function InvitationNotice({ onAccepted }: { onAccepted: () => void }) {
  // Si la consulta falla (p. ej. migración pendiente) no se muestra nada: es un aviso, no un requisito.
  const { data, reload } = useAsync(() => listMyInvitations().catch(() => [] as PendingInvitation[]), [])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!data || data.length === 0) return null

  const accept = async (i: PendingInvitation) => {
    setBusy(i.id); setError(null)
    try {
      await acceptMyInvitation(i.id)
      reload()
      onAccepted()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo aceptar la invitación.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="card" role="region" aria-label="Invitaciones pendientes" style={{ margin: '12px auto', maxWidth: 960 }}>
      <strong>{data.length === 1 ? 'Tienes una invitación pendiente' : `Tienes ${data.length} invitaciones pendientes`}</strong>
      <ul className="list">
        {data.map((i) => (
          <li key={i.id}>
            <span>
              {i.tenant_name}{i.company_name ? ` · ${i.company_name}` : ''} <span className="badge">{roleLabel(i)}</span>
            </span>{' '}
            <button type="button" disabled={busy !== null} onClick={() => void accept(i)}>
              {busy === i.id ? 'Aceptando…' : 'Aceptar invitación'}
            </button>
          </li>
        ))}
      </ul>
      <ErrorNote message={error} />
    </section>
  )
}
