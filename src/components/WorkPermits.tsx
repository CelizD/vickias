import { useState } from 'react'
import { ErrorNote } from './Shell'
import { closeWorkPermit, listWorkPermits, requestWorkPermit, reviewWorkPermit, setWorkPermitKinds } from '../lib/api'
import { PERMIT_KIND_LABEL, PERMIT_STATUS_LABEL, type PermitKind, type PermitStatus, type WorkRequest } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const TONE: Record<PermitStatus, string> = { requested: 'warn', approved: 'ok', rejected: 'bad', closed: '', canceled: '' }
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—')
const KINDS = Object.keys(PERMIT_KIND_LABEL) as PermitKind[]

interface Props {
  work: WorkRequest
  /** El personal puede definir, revisar y cerrar; quien tiene el trabajo asignado puede pedir y cerrar. */
  canManage: boolean
  canRequest: boolean
  onChanged: () => void
}

/** Permisos de trabajo de una solicitud (altura, espacio confinado, etc.). */
export function WorkPermits({ work, canManage, canRequest, onChanged }: Props) {
  const permits = useAsync(() => listWorkPermits(work.id), [work.id, work.status])
  const [error, setError] = useState<string | null>(null)
  const [requesting, setRequesting] = useState(false)
  const kinds = work.permit_kinds ?? []
  const list = permits.data ?? []
  const editableKinds = canManage && (work.status === 'open' || work.status === 'assigned' || work.status === 'rework')
  const active = work.status === 'assigned' || work.status === 'in_progress' || work.status === 'rework'
  const hasAny = kinds.length > 0 || list.length > 0 || editableKinds || (canRequest && active)
  if (!hasAny) return null

  const run = async (fn: () => Promise<unknown>) => {
    setError(null)
    try {
      await fn()
      permits.reload()
      onChanged()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error')
    }
  }
  const toggle = (k: PermitKind) => run(() => setWorkPermitKinds(work.id, kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k]))

  return (
    <>
      <h3>Permisos de trabajo</h3>
      <ErrorNote message={error ?? permits.error} />
      {editableKinds ? (
        <fieldset className="card">
          <legend>Permisos que se exigen antes de la entrada</legend>
          {KINDS.map((k) => (
            <label key={k} className="inline">
              <input type="checkbox" checked={kinds.includes(k)} onChange={() => void toggle(k)} /> {PERMIT_KIND_LABEL[k]}
            </label>
          ))}
        </fieldset>
      ) : (
        kinds.length > 0 && <p>Se exige: {kinds.map((k) => PERMIT_KIND_LABEL[k]).join(', ')}. No se puede registrar la entrada sin ellos aprobados.</p>
      )}
      {list.length === 0 && kinds.length > 0 && <p className="muted">Aún no se ha pedido ningún permiso.</p>}
      <ul className="list">
        {list.map((p) => (
          <li key={p.id}>
            <span>
              <strong>{PERMIT_KIND_LABEL[p.kind]}</strong> <span className={`badge ${TONE[p.status]}`}>{PERMIT_STATUS_LABEL[p.status]}</span>
              <br />
              <span className="muted">
                {p.status === 'approved' ? `Vigente hasta ${fmt(p.valid_until)}` : fmt(p.requested_at)}
                {p.review_note ? ` · ${p.review_note}` : ''}
              </span>
            </span>
            <span>
              {canManage && p.status === 'requested' && (
                <>
                  <button className="btn" onClick={() => void run(() => reviewWorkPermit(p.id, true, '', 12))}>Aprobar 12 h</button>{' '}
                  <button className="btn ghost" onClick={() => {
                    const note = window.prompt('Motivo del rechazo')
                    if (note) void run(() => reviewWorkPermit(p.id, false, note, 12))
                  }}>Rechazar</button>{' '}
                </>
              )}
              {(canManage || canRequest) && (p.status === 'requested' || p.status === 'approved') && (
                <button className="btn ghost" onClick={() => void run(() => closeWorkPermit(p.id))}>{p.status === 'requested' ? 'Cancelar' : 'Cerrar'}</button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {canRequest && active && (
        requesting ? (
          <RequestForm work={work} onDone={() => { setRequesting(false); permits.reload(); onChanged() }} onCancel={() => setRequesting(false)} />
        ) : (
          <button className="btn" onClick={() => setRequesting(true)}>Pedir permiso</button>
        )
      )}
    </>
  )
}

function RequestForm({ work, onDone, onCancel }: { work: WorkRequest; onDone: () => void; onCancel: () => void }) {
  const [f, setF] = useState({ kind: (work.permit_kinds?.[0] ?? 'height') as PermitKind, hazards: '', measures: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await requestWorkPermit(work.id, f.kind, f.hazards, f.measures)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error')
      setBusy(false)
    }
  }
  return (
    <form className="card form" onSubmit={submit}>
      <ErrorNote message={error} />
      <label>Tipo <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as PermitKind })}>{KINDS.map((k) => <option key={k} value={k}>{PERMIT_KIND_LABEL[k]}</option>)}</select></label>
      <label>Riesgos del trabajo <textarea required minLength={5} maxLength={1000} value={f.hazards} onChange={(e) => setF({ ...f, hazards: e.target.value })} /></label>
      <label>Medidas de control <textarea required minLength={5} maxLength={1000} value={f.measures} onChange={(e) => setF({ ...f, measures: e.target.value })} /></label>
      <div className="row">
        <button className="btn" disabled={busy}>Enviar solicitud</button>
        <button type="button" className="btn ghost" onClick={onCancel}>Cancelar</button>
      </div>
    </form>
  )
}
