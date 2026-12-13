import { useState, type FormEvent } from 'react'
import { ComplianceList } from './ComplianceList'
import { ErrorNote } from './Shell'
import {
  complianceItems,
  complianceSummary,
  createDocumentType,
  documentUrl,
  listAlerts,
  listCompanies,
  listDocumentTypes,
  listExternalPeople,
  listPendingDocuments,
  reviewDocument,
  updateDocumentType,
} from '../lib/api'
import { ALERT_LABEL } from '../lib/documents'
import { KIND_LABEL, type CompanyKind, type DocumentType } from '../lib/types'
import { useAsync } from '../lib/useAsync'

type Tab = 'cumplimiento' | 'revision' | 'requisitos'

export function DocumentsPanel({ tenant, canManage }: { tenant: { id: string; name: string }; canManage: boolean }) {
  const [tab, setTab] = useState<Tab>('cumplimiento')
  const types = useAsync(() => listDocumentTypes(tenant.id), [tenant.id])
  const pending = useAsync(() => listPendingDocuments(tenant.id), [tenant.id])
  const companies = useAsync(() => listCompanies(tenant.id), [tenant.id])
  const people = useAsync(() => listExternalPeople(tenant.id), [tenant.id])
  const items = useAsync(() => complianceItems(tenant.id), [tenant.id])
  const summary = useAsync(() => complianceSummary(tenant.id), [tenant.id])
  const alerts = useAsync(() => listAlerts(tenant.id), [tenant.id])
  const reloadAll = () => {
    pending.reload()
    items.reload()
    summary.reload()
    alerts.reload()
  }
  const pendingCount = pending.data?.length ?? 0

  return (
    <section>
      <nav className="tabs sub">
        <button className={tab === 'cumplimiento' ? 'active' : ''} onClick={() => setTab('cumplimiento')}>
          Cumplimiento
        </button>
        <button className={tab === 'revision' ? 'active' : ''} onClick={() => setTab('revision')}>
          Por revisar{pendingCount > 0 ? ` (${pendingCount})` : ''}
        </button>
        <button className={tab === 'requisitos' ? 'active' : ''} onClick={() => setTab('requisitos')}>
          Requisitos
        </button>
      </nav>

      {tab === 'cumplimiento' && (
        <Compliance
          tenantId={tenant.id}
          companies={companies.data ?? []}
          people={new Map((people.data ?? []).map((p) => [p.id, p.name]))}
          types={types.data ?? []}
          items={items.data ?? []}
          summary={summary.data ?? []}
          alerts={alerts.data ?? []}
          canManage={canManage}
          error={items.error ?? summary.error}
          onChanged={reloadAll}
        />
      )}
      {tab === 'revision' && (
        <Review
          docs={pending.data ?? []}
          companies={new Map((companies.data ?? []).map((c) => [c.id, c.name]))}
          people={new Map((people.data ?? []).map((p) => [p.id, p.name]))}
          canManage={canManage}
          onChanged={reloadAll}
        />
      )}
      {tab === 'requisitos' && (
        <Requirements types={types.data ?? []} canManage={canManage} tenantId={tenant.id} onChanged={() => { types.reload(); items.reload(); summary.reload() }} />
      )}
    </section>
  )
}

function Compliance(props: {
  tenantId: string
  companies: Array<{ id: string; name: string; kind: CompanyKind }>
  people: Map<string, string>
  types: DocumentType[]
  items: import('../lib/types').ComplianceItem[]
  summary: import('../lib/types').ComplianceSummary[]
  alerts: import('../lib/types').DocumentAlert[]
  canManage: boolean
  error: string | null
  onChanged: () => void
}) {
  const [openId, setOpenId] = useState<string | null>(null)
  const names = new Map(props.companies.map((c) => [c.id, c.name]))
  return (
    <div>
      <ErrorNote message={props.error} />
      {props.alerts.length > 0 && (
        <div className="notice">
          <strong>Avisos de vencimiento recientes</strong>
          <ul className="plain">
            {props.alerts.slice(0, 5).map((a) => (
              <li key={a.id}>
                {names.get(a.external_company_id) ?? 'Empresa externa'}: un documento {ALERT_LABEL[a.kind]}.
              </li>
            ))}
          </ul>
        </div>
      )}
      {props.types.filter((t) => t.required && t.active).length === 0 && (
        <p className="muted">Define primero qué documentos son obligatorios en la pestaña «Requisitos».</p>
      )}
      <ul className="cards">
        {props.companies.map((c) => {
          const s = props.summary.find((x) => x.company_id === c.id)
          const open = openId === c.id
          return (
            <li key={c.id} className="card">
              <div className="row between">
                <div>
                  <strong>{c.name}</strong>{' '}
                  <span className={`badge ${s?.compliant ? 'ok' : 'bad'}`}>{s?.compliant ? 'Apto' : 'No apto'}</span>
                  {s && s.total > 0 && (
                    <div className="meter" aria-hidden="true"><span className={s.compliant ? 'ok' : 'bad'} style={{ width: `${Math.round((s.ok / s.total) * 100)}%` }} /></div>
                  )}
                  {s && s.total > 0 && (
                    <div className="muted">
                      {s.ok}/{s.total} vigentes
                      {s.expiring > 0 && ` · ${s.expiring} por vencer`}
                      {s.expired > 0 && ` · ${s.expired} vencido(s)`}
                      {s.missing > 0 && ` · ${s.missing} faltante(s)`}
                      {s.pending > 0 && ` · ${s.pending} en revisión`}
                      {s.rejected > 0 && ` · ${s.rejected} rechazado(s)`}
                    </div>
                  )}
                </div>
                {s && s.total > 0 && (
                  <button className="btn ghost" onClick={() => setOpenId(open ? null : c.id)}>
                    {open ? 'Cerrar' : 'Ver detalle'}
                  </button>
                )}
              </div>
              {open && (
                <div className="detail">
                  <ComplianceList
                    tenantId={props.tenantId}
                    items={props.items.filter((i) => i.company_id === c.id)}
                    types={props.types}
                    people={props.people}
                    canUpload={() => props.canManage}
                    autoApproved
                    onChanged={props.onChanged}
                  />
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {props.companies.length === 0 && <p className="muted">Aún no hay empresas externas.</p>}
    </div>
  )
}

function Review(props: {
  docs: import('../lib/types').PendingDocument[]
  companies: Map<string, string>
  people: Map<string, string>
  canManage: boolean
  onChanged: () => void
}) {
  const [rejecting, setRejecting] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const run = (fn: () => Promise<void>) =>
    fn()
      .then(() => {
        setError(null)
        setRejecting(null)
        setNote('')
        props.onChanged()
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error'))

  if (props.docs.length === 0) return <p className="muted">No hay documentos esperando revisión.</p>
  return (
    <div>
      <ErrorNote message={error} />
      <ul className="list">
        {props.docs.map((d) => (
          <li key={d.id} className="stack">
            <div className="row between">
              <span>
                <strong>{d.document_types?.name ?? 'Documento'}</strong>{' '}
                <span className="muted">
                  · {props.companies.get(d.external_company_id) ?? 'Empresa externa'}
                  {d.member_id ? ` · ${props.people.get(d.member_id) ?? 'Persona'}` : ''}
                  {d.expires_on ? ` · vence ${d.expires_on}` : ''}
                </span>
                <div className="muted">{d.file_name}</div>
              </span>
              <span className="row">
                <button
                  className="btn ghost"
                  onClick={() => {
                    // Se abre la pestaña de inmediato (gesto del usuario) para que no la bloquee el navegador.
                    const tab = window.open('about:blank', '_blank')
                    if (tab) tab.opener = null
                    documentUrl(d.file_path)
                      .then((url) => {
                        if (tab) tab.location.href = url
                        else window.location.assign(url)
                      })
                      .catch((e: unknown) => {
                        tab?.close()
                        setError(e instanceof Error ? e.message : 'Error')
                      })
                  }}
                >
                  Ver archivo
                </button>
                {props.canManage && (
                  <>
                    <button className="btn" onClick={() => void run(() => reviewDocument(d.id, 'approved', ''))}>
                      Aprobar
                    </button>
                    <button className="btn ghost danger-text" onClick={() => setRejecting(rejecting === d.id ? null : d.id)}>
                      Rechazar
                    </button>
                  </>
                )}
              </span>
            </div>
            {rejecting === d.id && (
              <form
                className="row"
                onSubmit={(e: FormEvent) => {
                  e.preventDefault()
                  void run(() => reviewDocument(d.id, 'rejected', note))
                }}
              >
                <input placeholder="Motivo del rechazo (se le muestra al externo)" value={note} onChange={(e) => setNote(e.target.value)} required minLength={3} maxLength={500} />
                <button className="btn">Confirmar rechazo</button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Requirements(props: { types: DocumentType[]; canManage: boolean; tenantId: string; onChanged: () => void }) {
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const act = (fn: () => Promise<void>) =>
    fn()
      .then(() => {
        setError(null)
        props.onChanged()
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error'))

  return (
    <div>
      <div className="row between">
        <h2>Documentos que pides</h2>
        {props.canManage && (
          <button className="btn" onClick={() => setAdding(!adding)}>
            {adding ? 'Cancelar' : 'Nuevo requisito'}
          </button>
        )}
      </div>
      <ErrorNote message={error} />
      {adding && (
        <NewTypeForm
          onSave={async (input) => {
            await createDocumentType(props.tenantId, input)
            setAdding(false)
            props.onChanged()
          }}
        />
      )}
      {props.types.length === 0 && <p className="muted">Aún no pides ningún documento. Ejemplos: seguro de responsabilidad civil, constancia IMSS, certificado de trabajo en altura.</p>}
      <ul className="list">
        {props.types.map((t) => (
          <li key={t.id}>
            <span>
              <strong>{t.name}</strong>{' '}
              <span className="muted">
                · {t.scope === 'company' ? 'De la empresa' : 'De cada persona'}
                {t.requires_expiry ? ' · con vencimiento' : ''}
                {t.applies_to.length > 0 ? ` · solo ${t.applies_to.map((k) => KIND_LABEL[k]).join(', ')}` : ''}
              </span>
              {!t.active && <span className="badge warn">Desactivado</span>}
            </span>
            {props.canManage && (
              <span className="row">
                <button className="btn ghost" onClick={() => void act(() => updateDocumentType(t.id, { required: !t.required }))}>
                  {t.required ? 'Obligatorio' : 'Opcional'}
                </button>
                <button className="btn ghost" onClick={() => void act(() => updateDocumentType(t.id, { active: !t.active }))}>
                  {t.active ? 'Desactivar' : 'Activar'}
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function NewTypeForm({ onSave }: { onSave: (i: Pick<DocumentType, 'name' | 'description' | 'scope' | 'requires_expiry' | 'required' | 'applies_to'>) => Promise<void> }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [scope, setScope] = useState<'company' | 'person'>('company')
  const [requiresExpiry, setRequiresExpiry] = useState(true)
  const [required, setRequired] = useState(true)
  const [applies, setApplies] = useState<CompanyKind[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSave({ name: name.trim(), description: description.trim(), scope, requires_expiry: requiresExpiry, required, applies_to: applies })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'No se pudo guardar.'
      setError(/duplicate|unique/i.test(msg) ? 'Ya pides un documento con ese nombre.' : msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card form" onSubmit={submit}>
      <label>
        Nombre del documento
        <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
      </label>
      <label>
        Descripción (opcional)
        <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
      </label>
      <label>
        ¿De quién es?
        <select value={scope} onChange={(e) => setScope(e.target.value as 'company' | 'person')}>
          <option value="company">De la empresa externa (una vez)</option>
          <option value="person">De cada persona (técnico o responsable)</option>
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={requiresExpiry} onChange={(e) => setRequiresExpiry(e.target.checked)} /> Tiene fecha de vencimiento
      </label>
      <label className="check">
        <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} /> Es obligatorio (cuenta para ser «Apto»)
      </label>
      <fieldset>
        <legend className="muted">Aplica a (sin marcar = todos)</legend>
        {(Object.keys(KIND_LABEL) as CompanyKind[]).map((k) => (
          <label key={k} className="check">
            <input type="checkbox" checked={applies.includes(k)} onChange={(e) => setApplies(e.target.checked ? [...applies, k] : applies.filter((x) => x !== k))} /> {KIND_LABEL[k]}
          </label>
        ))}
      </fieldset>
      <ErrorNote message={error} />
      <button className="btn" disabled={busy}>
        Guardar
      </button>
    </form>
  )
}
