import { InviteBox } from './InviteBox'
import { ErrorNote } from './Shell'
import { listInvitations, listTeam, revokeInvitation } from '../lib/api'
import { TENANT_ROLE_LABEL, type TenantRole } from '../lib/types'
import { useAsync } from '../lib/useAsync'

export function TeamPanel({ tenant, isAdmin }: { tenant: { id: string; name: string }; isAdmin: boolean }) {
  const team = useAsync(() => listTeam(tenant.id), [tenant.id])
  const invites = useAsync(() => (isAdmin ? listInvitations(tenant.id) : Promise.resolve([])), [tenant.id, isAdmin])
  const pending = (invites.data ?? []).filter((i) => i.kind === 'member')

  return (
    <section>
      <h2>Equipo de {tenant.name}</h2>
      <ErrorNote message={team.error} />
      <ul className="list">
        {(team.data ?? []).map((p) => (
          <li key={p.id}>
            <span>
              <strong>{p.name}</strong> <span className="muted">{p.email}</span>
            </span>
            <span className="badge">{TENANT_ROLE_LABEL[p.role]}</span>
          </li>
        ))}
      </ul>
      {isAdmin ? (
        <>
          <h3>Invitar al equipo</h3>
          <InviteBox
            tenantId={tenant.id}
            tenantName={tenant.name}
            kind="member"
            roles={(Object.keys(TENANT_ROLE_LABEL) as TenantRole[]).map((r) => ({ value: r, label: TENANT_ROLE_LABEL[r] }))}
            onCreated={invites.reload}
          />
          {pending.length > 0 && (
            <>
              <h3>Invitaciones pendientes</h3>
              <ul className="list">
                {pending.map((i) => (
                  <li key={i.id}>
                    <span>
                      {i.email} <span className="muted">· vence {new Date(i.expires_at).toLocaleDateString('es-MX')}</span>
                    </span>
                    <button className="btn ghost" onClick={() => void revokeInvitation(i.id).then(invites.reload)}>
                      Revocar
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p className="muted">Solo un administrador puede invitar al equipo.</p>
      )}
    </section>
  )
}
