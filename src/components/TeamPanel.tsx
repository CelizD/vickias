import { initialOf } from '../lib/initial'
import { InviteBox } from './InviteBox'
import { ErrorNote } from './Shell'
import { listInvitations, listTeam, revokeInvitation, setTenant2faRequired, tenant2faStatus } from '../lib/api'
import { useState } from 'react'
import { TENANT_ROLE_LABEL, type TenantRole } from '../lib/types'
import { useAsync } from '../lib/useAsync'

export function TeamPanel({ tenant, isAdmin }: { tenant: { id: string; name: string }; isAdmin: boolean }) {
  const team = useAsync(() => listTeam(tenant.id), [tenant.id])
  const invites = useAsync(() => (isAdmin ? listInvitations(tenant.id) : Promise.resolve([])), [tenant.id, isAdmin])
  const pending = (invites.data ?? []).filter((i) => i.kind === 'member')
  const sec = useAsync(() => (isAdmin ? tenant2faStatus(tenant.id) : Promise.resolve(null)), [tenant.id, isAdmin])
  const [secError, setSecError] = useState<string | null>(null)
  const [secBusy, setSecBusy] = useState(false)
  async function toggle2fa(next: boolean) {
    setSecBusy(true)
    setSecError(null)
    try { await setTenant2faRequired(tenant.id, next); sec.reload() } catch (e) { setSecError(e instanceof Error ? e.message : 'No se pudo cambiar.') } finally { setSecBusy(false) }
  }

  return (
    <section>
      <h2>Equipo de {tenant.name}</h2>
      <ErrorNote message={team.error} />
      <ul className="list">
        {(team.data ?? []).map((p) => (
          <li key={p.id} className="person">
            <span className="who-block" data-initial={initialOf(p.name)}>
              <strong>{p.name}</strong> <span className="muted">{p.email}</span>
            </span>
            <span className="badge">{TENANT_ROLE_LABEL[p.role]}</span>
          </li>
        ))}
      </ul>
      {isAdmin && sec.data ? (
        <div className="card twofa">
          <h3>Verificación en dos pasos</h3>
          <p>
            {sec.data.required ? 'Exigida: todas las personas de tu empresa deben verificar un código al entrar.' : 'Opcional: cada persona decide si la activa.'}
          </p>
          <p className="muted">
            Equipo: {sec.data.staff_enrolled} de {sec.data.staff_total} la tienen activa · Proveedores: {sec.data.externals_enrolled} de {sec.data.externals_total}
          </p>
          <ErrorNote message={secError ?? sec.error} />
          <button className="btn" disabled={secBusy} onClick={() => void toggle2fa(!sec.data!.required)}>
            {sec.data.required ? 'Dejar de exigirla' : 'Exigirla a todos'}
          </button>
          {!sec.data.required && <p className="muted">Antes de exigirla, activa la tuya en «Mi perfil» → Seguridad. Quien no la tenga deberá registrarla al entrar.</p>}
        </div>
      ) : null}
      {isAdmin ? (
        <>
          <div className="invite-block">
          <h3>Invitar al equipo</h3>
          <InviteBox
            tenantId={tenant.id}
            tenantName={tenant.name}
            kind="member"
            roles={(Object.keys(TENANT_ROLE_LABEL) as TenantRole[]).map((r) => ({ value: r, label: TENANT_ROLE_LABEL[r] }))}
            onCreated={invites.reload}
          />
          </div>
          {pending.length > 0 && (
            <>
              <h3>Invitaciones pendientes</h3>
              <ul className="list">
                {pending.map((i) => (
                  <li key={i.id}>
                    <span>
                      {i.email} <span className="muted">· vence {new Date(i.expires_at).toLocaleDateString('es-MX')}</span>
                    </span>
                    <button className="btn ghost" onClick={() => void revokeInvitation(i.id).then(invites.reload).catch(() => undefined)}>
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
