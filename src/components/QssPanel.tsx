import { useState } from 'react'
import { ErrorNote } from './Shell'
import { listQssOrders, offerQssOrder, qssConnect, qssConnection, qssDisconnect, qssOutbox, qssRetryFailed, qssSyncNow } from '../lib/api'
import { useAsync } from '../lib/useAsync'

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : 'nunca')
const STATE: Record<string, [string, string]> = { open: ['Abierta', ''], completed: ['Completada en QSS', 'ok'], closed: ['Cerrada en QSS', 'bad'] }

interface Props {
  tenantId: string
  isAdmin: boolean
  canOffer: boolean
  companies: Array<{ id: string; name: string }>
}

const ACTION_LABEL: Record<string, string> = {
  offered: 'Orden ofrecida', accepted: 'Orden aceptada', declined: 'Orden rechazada', start: 'Inicio del trabajo', complete: 'Trabajo completado',
}
const actionLabel = (a: string) => ACTION_LABEL[a] ?? (a.startsWith('comment:') ? 'Comentario' : a.startsWith('evidence:') ? 'Evidencia' : a)

export function QssPanel({ tenantId, isAdmin, canOffer, companies }: Props) {
  const conn = useAsync(() => qssConnection(tenantId), [tenantId])
  const orders = useAsync(() => listQssOrders(tenantId), [tenantId])
  const outbox = useAsync(() => (isAdmin ? qssOutbox(tenantId) : Promise.resolve([])), [tenantId, isAdmin])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [webhookUrl, setWebhookUrl] = useState<string | null>(null)
  const [company, setCompany] = useState<Record<string, string>>({})

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      conn.reload()
      orders.reload()
      outbox.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error')
    } finally {
      setBusy(false)
    }
  }
  const c = conn.data
  const items = orders.data ?? []
  const pending = (outbox.data ?? []).filter((o) => o.state !== 'failed').length
  const failed = (outbox.data ?? []).filter((o) => o.state === 'failed')

  return (
    <section>
      <h2>Integración con QSS</h2>
      <ErrorNote message={error ?? conn.error ?? orders.error} />

      {webhookUrl && (
        <div className="card">
          <p><strong>Último paso:</strong> en QSS, en Integraciones → Webhooks, crea un webhook con esta dirección y los eventos «OT creada», «OT completada», «Comentario en OT con contratista externo» y «Cierre de OT con contratista externo». Copia su secreto (<code>whsec_…</code>) y pégalo aquí si aún no lo hiciste.</p>
          <input readOnly aria-label="Dirección del webhook" value={webhookUrl} onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}

      {!c && isAdmin && <ConnectForm busy={busy} onConnect={(v) => run(async () => setWebhookUrl(await qssConnect({ tenantId, ...v })))} />}
      {!c && !isAdmin && <p className="muted">Tu administrador aún no ha conectado QSS.</p>}

      {c && (
        <div className="card">
          <p>
            <strong>{c.base_url}</strong>{' '}
            <span className={`badge ${c.status === 'active' ? 'ok' : 'bad'}`}>{c.status === 'active' ? 'Conectado' : c.status === 'error' ? 'Con error' : 'En pausa'}</span>
          </p>
          <p className="muted">Último aviso de QSS: {fmt(c.last_event_at)} · Última revisión: {fmt(c.last_poll_at)} · Escritura de vuelta: {c.writeback ? 'activada' : 'desactivada'}</p>
          {c.last_error && <p className="error">{c.last_error}</p>}
          {isAdmin && (
            <>
              {pending > 0 && <p className="muted">{pending} cambio(s) por enviar a QSS.</p>}
              {failed.length > 0 && (
                <div className="card" role="alert">
                  <p className="error">{failed.length} cambio(s) no se pudieron enviar a QSS tras varios intentos{failed[0].last_error ? `: ${failed[0].last_error}` : '.'}</p>
                  <ul className="list">
                    {failed.slice(0, 5).map((f) => <li key={f.id}>{actionLabel(f.action)}{f.last_error ? ` — ${f.last_error}` : ''}</li>)}
                  </ul>
                  <button className="btn" disabled={busy} onClick={() => run(() => qssRetryFailed(tenantId))}>Reintentar envíos fallidos</button>
                </div>
              )}
              <button className="btn" disabled={busy} onClick={() => run(() => qssSyncNow(tenantId))}>Sincronizar ahora</button>{' '}
              <button className="btn ghost" disabled={busy} onClick={() => { if (window.confirm('¿Desconectar QSS? Dejarán de llegar órdenes y cambios.')) void run(() => qssDisconnect(tenantId)) }}>Desconectar</button>
            </>
          )}
        </div>
      )}

      {c && (
        <>
          <h3>Órdenes de trabajo de QSS</h3>
          {items.length === 0 && <p className="muted">Todavía no ha llegado ninguna orden.</p>}
          <ul className="list">
            {items.map((o) => {
              const [label, tone] = STATE[o.state]
              return (
                <li key={o.id}>
                  <span>
                    <strong>{o.folio || o.qss_order_id}</strong> {o.title} <span className="muted">{o.equipment_code} {o.equipment_name}</span>
                  </span>
                  <span>
                    <span className={`badge ${tone}`}>{label}</span>{' '}
                    {o.work_request_id && <span className="badge">Ofrecida a un externo</span>}
                    {canOffer && o.state === 'open' && !o.work_request_id && (
                      <>
                        {' '}
                        <select aria-label={`Empresa para ${o.folio || o.qss_order_id}`} value={company[o.id] ?? ''} onChange={(e) => setCompany({ ...company, [o.id]: e.target.value })}>
                          <option value="">Empresa externa…</option>
                          {companies.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        </select>{' '}
                        <button className="btn" disabled={busy || !company[o.id]} onClick={() => run(() => offerQssOrder(o.id, company[o.id]))}>Ofrecer</button>
                      </>
                    )}
                  </span>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </section>
  )
}

function ConnectForm({ busy, onConnect }: { busy: boolean; onConnect: (v: { baseUrl: string; apiKey: string; webhookSecret: string; writeback: boolean }) => void }) {
  const [f, setF] = useState({ baseUrl: '', apiKey: '', webhookSecret: '', writeback: false })
  return (
    <form className="card form" onSubmit={(e) => { e.preventDefault(); onConnect(f) }}>
      <p className="muted">
        En QSS (Integraciones) crea una <strong>clave API</strong> y un <strong>webhook</strong>. Usa una clave de <em>solo lectura</em> si no quieres que QSS Communication escriba de vuelta; para avisar el avance necesitas una de <em>escritura</em>.
      </p>
      <label>Dirección de QSS <input required placeholder="https://qss.miempresa.com" value={f.baseUrl} onChange={(e) => setF({ ...f, baseUrl: e.target.value })} /></label>
      <label>Clave API <input required type="password" autoComplete="off" placeholder="qss_live_…" value={f.apiKey} onChange={(e) => setF({ ...f, apiKey: e.target.value })} /></label>
      <label>Secreto del webhook <input required type="password" autoComplete="off" placeholder="whsec_…" value={f.webhookSecret} onChange={(e) => setF({ ...f, webhookSecret: e.target.value })} /></label>
      <label className="inline"><input type="checkbox" checked={f.writeback} onChange={(e) => setF({ ...f, writeback: e.target.checked })} /> Avisar a QSS cuando el contratista externo acepte, rechace, inicie o complete la orden (requiere clave de escritura)</label>
      <button className="btn" disabled={busy}>{busy ? 'Probando conexión…' : 'Conectar'}</button>
    </form>
  )
}
