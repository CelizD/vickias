import { initialOf } from '../lib/initial'
import { useState, type FormEvent } from 'react'
import { InviteBox } from './InviteBox'
import { TechnicianCard } from './TechnicianCard'
import { ErrorNote } from './Shell'
import {
  createCompany,
  listCompanies,
  listExternalPeople,
  listInvitations,
  revokeInvitation,
  setCompanyStatus,
  setExternalMemberStatus,
} from '../lib/api'
import { EXT_ROLE_LABEL, KIND_LABEL, type CompanyKind, type ExtRole } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const EXT_ROLES = (Object.keys(EXT_ROLE_LABEL) as ExtRole[]).map((r) => ({ value: r, label: EXT_ROLE_LABEL[r] }))

export function ExternalsPanel({ tenant, canManage }: { tenant: { id: string; name: string }; canManage: boolean }) {
  const companies = useAsync(() => listCompanies(tenant.id), [tenant.id])
  const people = useAsync(() => listExternalPeople(tenant.id), [tenant.id])
  const invites = useAsync(() => (canManage ? listInvitations(tenant.id) : Promise.resolve([])), [tenant.id, canManage])
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [cardId, setCardId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reloadAll = () => {
    companies.reload()
    people.reload()
    invites.reload()
  }
  const act = (fn: () => Promise<void>) =>
    fn()
      .then(() => {
        setError(null)
        reloadAll()
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error'))

  return (
    <section>
      <div className="row between">
        <h2>Empresas y técnicos externos</h2>
        {canManage && (
          <button className="btn" onClick={() => setAdding(!adding)}>
            {adding ? 'Cancelar' : 'Nueva empresa externa'}
          </button>
        )}
      </div>
      <ErrorNote message={error ?? companies.error ?? people.error} />
      {adding && (
        <NewCompanyForm
          onSave={async (input) => {
            await createCompany(tenant.id, input)
            setAdding(false)
            reloadAll()
          }}
        />
      )}
      {companies.data?.length === 0 && !companies.loading && (
        <p className="muted">Aún no hay empresas externas. Crea la primera para invitar a su responsable.</p>
      )}
      <ul className="cards">
        {(companies.data ?? []).map((c) => {
          const members = (people.data ?? []).filter((p) => p.external_company_id === c.id)
          const pending = (invites.data ?? []).filter((i) => i.external_company_id === c.id)
          const open = openId === c.id
          return (
            <li key={c.id} className="card company-card">
              <div className="row between">
                <div className="who-block" data-initial={initialOf(c.name)}>
                  <strong>{c.name}</strong> <span className="badge">{KIND_LABEL[c.kind]}</span>{' '}
                  {c.status === 'suspended' && <span className="badge bad">Suspendida</span>}
                  <div className="muted">
                    {members.length} persona(s) · {pending.length} invitación(es) pendiente(s)
                  </div>
                </div>
                <button className="btn ghost" onClick={() => setOpenId(open ? null : c.id)}>
                  {open ? 'Cerrar' : 'Gestionar'}
                </button>
              </div>
              {open && (
                <div className="detail">
                  {(c.contact_name || c.contact_email || c.contact_phone) && (
                    <p className="muted">
                      Contacto: {[c.contact_name, c.contact_email, c.contact_phone].filter(Boolean).join(' · ')}
                    </p>
                  )}
                  <ul className="list">
                    {members.map((p) => (
                      <li key={p.id} className="person">
                        <span className="who-block" data-initial={initialOf(p.name)}>
                          <strong>{p.name}</strong> <span className="muted">{p.email}</span>
                        </span>
                        <span className="actions">
                          <span className="badge">{EXT_ROLE_LABEL[p.role]}</span>{' '}
                          {p.status === 'disabled' && <span className="badge bad">Deshabilitado</span>}{' '}
                          <button className="btn ghost" onClick={() => setCardId(cardId === p.id ? null : p.id)}>
                            {cardId === p.id ? 'Ocultar ficha' : 'Ver ficha'}
                          </button>{' '}
                          {canManage && (
                            <button
                              className="btn ghost"
                              onClick={() => void act(() => setExternalMemberStatus(p.id, p.status === 'active' ? 'disabled' : 'active'))}
                            >
                              {p.status === 'active' ? 'Deshabilitar' : 'Reactivar'}
                            </button>
                          )}
                        </span>
                      </li>
                    ))}
                    {cardId && members.some((p) => p.id === cardId) && (
                      <li key="card">
                        <TechnicianCard tenantId={tenant.id} memberId={cardId} onClose={() => setCardId(null)} />
                      </li>
                    )}
                    {pending.map((i) => (
                      <li key={i.id}>
                        <span>
                          {i.email} <span className="muted">· invitación pendiente</span>
                        </span>
                        <button className="btn ghost" onClick={() => void act(() => revokeInvitation(i.id))}>
                          Revocar
                        </button>
                      </li>
                    ))}
                  </ul>
                  {canManage && (
                    <>
                      <div className="invite-block">
                      <h3>Invitar persona</h3>
                      <InviteBox
                        tenantId={tenant.id}
                        tenantName={tenant.name}
                        kind="external"
                        companyId={c.id}
                        roles={EXT_ROLES}
                        onCreated={reloadAll}
                      />
                      <button
                        className="btn ghost danger"
                        onClick={() => void act(() => setCompanyStatus(c.id, c.status === 'active' ? 'suspended' : 'active'))}
                      >
                        {c.status === 'active' ? 'Suspender empresa externa' : 'Reactivar empresa externa'}
                      </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function NewCompanyForm({
  onSave,
}: {
  onSave: (input: { name: string; kind: CompanyKind; tax_id: string; contact_name: string; contact_email: string; contact_phone: string }) => Promise<void>
}) {
  const [f, setF] = useState({ name: '', kind: 'supplier' as CompanyKind, tax_id: '', contact_name: '', contact_email: '', contact_phone: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSave({ ...f, name: f.name.trim() })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo guardar.'
      setError(/duplicate|unique/i.test(msg) ? 'Ya existe una empresa externa con ese nombre.' : msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card form" onSubmit={submit}>
      <label>
        Nombre
        <input value={f.name} onChange={set('name')} required minLength={2} maxLength={160} />
      </label>
      <label>
        Tipo
        <select value={f.kind} onChange={set('kind')}>
          {(Object.keys(KIND_LABEL) as CompanyKind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </label>
      <label>
        RFC / identificación fiscal
        <input value={f.tax_id} onChange={set('tax_id')} maxLength={40} />
      </label>
      <label>
        Contacto
        <input value={f.contact_name} onChange={set('contact_name')} maxLength={120} />
      </label>
      <label>
        Correo de contacto
        <input type="email" value={f.contact_email} onChange={set('contact_email')} maxLength={160} />
      </label>
      <label>
        Teléfono
        <input value={f.contact_phone} onChange={set('contact_phone')} maxLength={40} />
      </label>
      <ErrorNote message={error} />
      <button className="btn" disabled={busy}>
        Guardar
      </button>
    </form>
  )
}
