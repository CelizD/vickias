import { useState } from 'react'
import { ErrorNote } from './Shell'
import { listWorkRatings, ratingSummary, rateWork, unratedWork, type UnratedWork } from '../lib/api'
import { useAsync } from '../lib/useAsync'

const CRITERIA = [
  ['quality', 'Calidad del trabajo'],
  ['punctuality', 'Puntualidad'],
  ['safety', 'Seguridad'],
] as const

export const stars = (n: number) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n))

function RateForm({ work, onDone }: { work: UnratedWork; onDone: () => void }) {
  const [v, setV] = useState({ quality: 0, punctuality: 0, safety: 0 })
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save() {
    setBusy(true)
    setError(null)
    try {
      await rateWork(work.request_id, { ...v, comment })
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la evaluación.')
      setBusy(false)
    }
  }
  return (
    <li className="card">
      <strong>{work.title}</strong> <span className="muted">{work.company_name}</span>
      {CRITERIA.map(([key, label]) => (
        <label key={key}>
          {label}
          <select value={v[key]} onChange={(e) => setV({ ...v, [key]: Number(e.target.value) })}>
            <option value={0}>—</option>
            {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      ))}
      <label>
        Comentario (opcional)
        <input value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} />
      </label>
      <ErrorNote message={error} />
      <button className="btn" disabled={busy} onClick={() => void save()}>Guardar evaluación</button>
    </li>
  )
}

/** Resumen y historial de evaluaciones. Con `canManage`, también los trabajos pendientes de evaluar. */
export function RatingsPanel({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const pending = useAsync(() => (canManage ? unratedWork(tenantId) : Promise.resolve([])), [tenantId, canManage])
  const summary = useAsync(() => ratingSummary(tenantId), [tenantId])
  const history = useAsync(() => listWorkRatings(tenantId), [tenantId])
  const reload = () => { pending.reload(); summary.reload(); history.reload() }

  return (
    <section>
      <h2>Evaluaciones</h2>
      <ErrorNote message={pending.error ?? summary.error ?? history.error} />
      {canManage && (
        <>
          <h3>Pendientes de evaluar</h3>
          {(pending.data ?? []).length === 0 ? (
            <p className="muted">No hay trabajos completados sin evaluar.</p>
          ) : (
            <ul className="cards">
              {(pending.data ?? []).map((w) => <RateForm key={w.request_id} work={w} onDone={reload} />)}
            </ul>
          )}
        </>
      )}
      <h3>Resumen por proveedor</h3>
      {(summary.data ?? []).length === 0 ? (
        <p className="muted">Todavía no hay evaluaciones.</p>
      ) : (
        <ul className="list">
          {(summary.data ?? []).map((r) => (
            <li key={r.company_id} className="rating-item">
              <span>
                <strong>{r.company_name}</strong> <span className="muted">{r.ratings} evaluación(es)</span>
              </span>
              <span className="rating-score" title={`Calidad ${r.quality} · Puntualidad ${r.punctuality} · Seguridad ${r.safety}`}>
                <span aria-hidden="true" className="stars">{stars(r.overall)}</span> <strong className="overall">{r.overall.toFixed(2)}</strong>{' '}
                <span className="muted">Calidad {r.quality.toFixed(1)} · Puntualidad {r.punctuality.toFixed(1)} · Seguridad {r.safety.toFixed(1)}</span>
                <span className="criteria" aria-hidden="true">
                  {[r.quality, r.punctuality, r.safety].map((n, i) => <span key={i} className="meter"><span style={{ width: `${Math.round((n / 5) * 100)}%` }} /></span>)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <h3>Historial</h3>
      {(history.data ?? []).length === 0 ? (
        <p className="muted">Sin evaluaciones registradas.</p>
      ) : (
        <ul className="list">
          {(history.data ?? []).map((r) => (
            <li key={r.id} className="history-item">
              <span>
                <strong>{r.title}</strong> <span className="muted">{r.company_name} · {new Date(r.created_at).toLocaleDateString()}</span>
                {r.comment ? <div>{r.comment}</div> : null}
              </span>
              <span className="muted">Calidad {r.quality} · Puntualidad {r.punctuality} · Seguridad {r.safety}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
