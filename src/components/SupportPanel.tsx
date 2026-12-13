import { useEffect, useState } from 'react'
import { ErrorNote } from './Shell'
import {
  SUPPORT_MODULES, SUPPORT_STATUS_LABEL, createSupportRequest, listSupportRequests, resendSupportRequest, syncSupportRequests, type SupportRequest,
} from '../lib/api'
import { useAsync } from '../lib/useAsync'

const fmt = (iso: string) => new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })

/** "Soporte": un solo soporte para QSS y QSS Communication. Cada quien ve solo sus reportes. */
export function SupportPanel({ tenantId }: { tenantId: string }) {
  const { data, error, loading, reload } = useAsync(() => listSupportRequests(tenantId), [tenantId])
  const [subject, setSubject] = useState('')
  const [module, setModule] = useState('otro')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  // Al abrir la pestaña se traen las respuestas nuevas del staff.
  useEffect(() => {
    let alive = true
    void syncSupportRequests().then(() => { if (alive) reload() })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setFormError(null); setInfo(null)
    try {
      const r = await createSupportRequest({ tenantId, subject: subject.trim(), module, description: description.trim() })
      setInfo(r.sent ? 'Listo: tu reporte llegó al soporte.' : `Tu reporte quedó guardado, pero aún no llegó al soporte. ${r.message ?? ''} Puedes reintentar abajo.`)
      setSubject(''); setDescription(''); setModule('otro')
      reload()
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'No se pudo guardar el reporte.')
    } finally {
      setBusy(false)
    }
  }
  const retry = async (id: string) => {
    setInfo(null); setFormError(null)
    const r = await resendSupportRequest(id)
    if (r.ok) setInfo('Listo: tu reporte llegó al soporte.')
    else setFormError(r.message ?? 'No se pudo enviar. Intenta más tarde.')
    reload()
  }

  return (
    <section aria-label="Soporte">
      <h2>Soporte</h2>
      <p className="muted lead">Cuéntanos qué pasó. Tu reporte llega al equipo de soporte de QSS, el mismo de QSS y QSS Communication.</p>
      <form onSubmit={submit} className="card stack support-form">
        <label>Asunto
          <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={160} required minLength={3} />
        </label>
        <label>Tema
          <select value={module} onChange={(e) => setModule(e.target.value)}>
            {SUPPORT_MODULES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <label className="wide">¿Qué pasó?
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={4000} required minLength={5} rows={4} />
        </label>
        <p className="muted">No escribas contraseñas ni claves: si las pones, el soporte las oculta.</p>
        <ErrorNote message={formError} />
        {info && <p role="status">{info}</p>}
        <button type="submit" className="btn" disabled={busy || subject.trim().length < 3 || description.trim().length < 5}>{busy ? 'Enviando…' : 'Enviar a soporte'}</button>
      </form>

      <h3>Mis reportes</h3>
      <ErrorNote message={error} />
      {loading && !data && <p className="muted">Cargando…</p>}
      {data && data.length === 0 && <p className="muted">Aún no has enviado reportes.</p>}
      <ul className="cards">
        {(data ?? []).map((r: SupportRequest) => (
          <li key={r.id} className={`card support-item ${r.qss_status === 'resolved' || r.qss_status === 'closed' ? 'is-done' : ''}`}>
            <strong>{r.subject}</strong>{' '}
            {r.qss_folio ? <span className="badge">{r.qss_folio}</span> : <span className="badge warn">Sin enviar</span>}{' '}
            {r.qss_status && <span className="badge muted">{SUPPORT_STATUS_LABEL[r.qss_status] ?? r.qss_status}</span>}
            <p className="muted">{fmt(r.created_at)}</p>
            <p>{r.description}</p>
            {r.state === 'queued' && <button type="button" className="btn" onClick={() => void retry(r.id)}>Reintentar envío</button>}
            {r.replies.filter((x) => x.author === 'staff').map((x, i) => (
              <blockquote key={i} className="reply"><strong>Soporte</strong> · {fmt(x.at)}<br />{x.body}</blockquote>
            ))}
          </li>
        ))}
      </ul>
    </section>
  )
}
