import { useState } from 'react'
import { Attachments } from './Attachments'
import { ErrorNote } from './Shell'
import {
  INCIDENT_KINDS, INCIDENT_SEVERITIES, INCIDENT_STATUSES, addIncidentUpdate, incidentDetail, listIncidents, reportIncident, setIncidentStatus,
  type IncidentKind, type IncidentRow, type IncidentSeverity, type IncidentStatus,
} from '../lib/api'
import { useAsync } from '../lib/useAsync'

const localNow = () => {
  const d = new Date()
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 16)
}

function ReportForm({ tenantId, companies, onDone }: { tenantId: string; companies?: Array<{ id: string; name: string }>; onDone: () => void }) {
  const [f, setF] = useState({ kind: 'near_miss' as IncidentKind, severity: 'low' as IncidentSeverity, title: '', description: '', location: '', occurredAt: localNow(), companyId: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save() {
    setBusy(true)
    setError(null)
    try {
      await reportIncident(tenantId, { ...f, companyId: f.companyId || null })
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo reportar el incidente.')
      setBusy(false)
    }
  }
  return (
    <div className="card">
      <h3>Reportar incidente</h3>
      <label>Tipo
        <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as IncidentKind })}>
          {Object.entries(INCIDENT_KINDS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label>Gravedad
        <select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value as IncidentSeverity })}>
          {Object.entries(INCIDENT_SEVERITIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      {companies && (
        <label>Proveedor (opcional)
          <select value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value })}>
            <option value="">—</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </label>
      )}
      <label>Título <input value={f.title} maxLength={160} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label>Cuándo ocurrió <input type="datetime-local" value={f.occurredAt} onChange={(e) => setF({ ...f, occurredAt: e.target.value })} /></label>
      <label>Lugar <input value={f.location} maxLength={200} onChange={(e) => setF({ ...f, location: e.target.value })} /></label>
      <label>Qué pasó <textarea value={f.description} maxLength={4000} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <ErrorNote message={error} />
      <button className="btn" disabled={busy} onClick={() => void save()}>Enviar reporte</button>
    </div>
  )
}

function Detail({ tenantId, id, canManage, canWrite, onChange }: { tenantId: string; id: string; canManage: boolean; canWrite: boolean; onChange: () => void }) {
  const d = useAsync(() => incidentDetail(id), [id])
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setError(null)
    try {
      await fn()
      setNote('')
      d.reload()
      onChange()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.')
    } finally {
      setBusy(false)
    }
  }
  const x = d.data
  if (!x) return <ErrorNote message={d.error} />
  return (
    <div className="card incident-detail">
      <ErrorNote message={d.error} />
      <p>{x.description || <span className="muted">Sin descripción.</span>}</p>
      <p className="muted">
        {INCIDENT_KINDS[x.kind]} · {x.location || 'Sin lugar'} · Reportó {x.reporter ?? '—'}
        {x.company_name ? ` · ${x.company_name}` : ''}{x.work_title ? ` · Trabajo: ${x.work_title}` : ''}
      </p>
      <Attachments tenantId={tenantId} type="incident" entityId={id} canAdd={canWrite && x.status !== 'closed'} />
      <h4>Seguimiento</h4>
      <ul className="list">
        {x.updates.length === 0 && <li className="muted">Sin notas todavía.</li>}
        {x.updates.map((u, i) => (
          <li key={i}><span>{u.body}</span><span className="muted">{u.author ?? ''} · {new Date(u.created_at).toLocaleString()}</span></li>
        ))}
      </ul>
      {canWrite && x.status !== 'closed' && (
        <label>Nota o actualización <input value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} /></label>
      )}
      <ErrorNote message={error} />
      {canWrite && x.status !== 'closed' && (
        <button className="btn" disabled={busy || !note.trim()} onClick={() => void run(() => addIncidentUpdate(id, note))}>Agregar nota</button>
      )}
      {canManage && (
        <div className="actions">
          {x.status === 'open' && <button className="btn" disabled={busy} onClick={() => void run(() => setIncidentStatus(id, 'investigating', note))}>Pasar a investigación</button>}
          {x.status !== 'closed' && <button className="btn" disabled={busy} onClick={() => void run(() => setIncidentStatus(id, 'closed', note))}>Cerrar incidente</button>}
          {x.status === 'closed' && <button className="btn" disabled={busy} onClick={() => void run(() => setIncidentStatus(id, 'open', note))}>Reabrir</button>}
          {x.status !== 'closed' && <p className="muted">Para cerrar, escribe en la nota cómo se resolvió.</p>}
        </div>
      )}
    </div>
  )
}

/** Incidentes y accidentes: reporte, lista con filtro, seguimiento y cierre. */
export function IncidentsPanel({ tenantId, canManage, canReport, companies }: { tenantId: string; canManage: boolean; canReport: boolean; companies?: Array<{ id: string; name: string }> }) {
  const [filter, setFilter] = useState<IncidentStatus | ''>('')
  const [open, setOpen] = useState<string | null>(null)
  const [reporting, setReporting] = useState(false)
  const list = useAsync(() => listIncidents(tenantId, filter || undefined), [tenantId, filter])
  const rows: IncidentRow[] = list.data ?? []
  return (
    <section>
      <div className="row between">
        <h2>Incidentes</h2>
        {canReport && !reporting && <button className="btn" onClick={() => setReporting(true)}>Reportar incidente</button>}
      </div>
      <ErrorNote message={list.error} />
      <label className="inline filter">Estado:{' '}
        <select value={filter} onChange={(e) => setFilter(e.target.value as IncidentStatus | '')}>
          <option value="">Todos</option>
          {Object.entries(INCIDENT_STATUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      {reporting && <ReportForm tenantId={tenantId} companies={companies} onDone={() => { setReporting(false); list.reload() }} />}
      {rows.length === 0 ? (
        <p className="muted">No hay incidentes registrados.</p>
      ) : (
        <ul className="list">
          {rows.map((r) => (
            <li key={r.id} className={`incident-item sev-${r.severity}${r.status === 'closed' ? ' is-closed' : ''}`}>
              <span className="inc-main">
                <button className="btn link" onClick={() => setOpen(open === r.id ? null : r.id)}>{r.title}</button>{' '}
                <span className={`badge ${r.severity === 'high' || r.severity === 'critical' ? 'bad' : r.severity === 'medium' ? 'warn' : ''}`}>{INCIDENT_SEVERITIES[r.severity]}</span>{' '}
                <span className="muted">{INCIDENT_STATUSES[r.status]} · {new Date(r.occurred_at).toLocaleDateString()}{r.company_name ? ` · ${r.company_name}` : ''}</span>
                {open === r.id && <Detail tenantId={tenantId} id={r.id} canManage={canManage} canWrite={canManage || canReport} onChange={list.reload} />}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
