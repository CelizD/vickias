import { useState } from 'react'
import { Attachments } from './Attachments'
import { ErrorNote } from './Shell'
import { money } from './ContractsPanel'
import {
  INVOICE_STATUS_LABEL, QUOTE_STATUS_LABEL, decideInvoice, decideQuote, listInvoices, listPurchaseOrders, listQuotes, markInvoicePaid,
  submitInvoice, submitQuote, withdrawQuote,
} from '../lib/api'
import { useAsync } from '../lib/useAsync'

/** Una factura aprobada y pasada de su vencimiento. */
export const isOverdue = (i: { status: string; due_on: string | null }, today = new Date().toISOString().slice(0, 10)) =>
  i.status === 'approved' && i.due_on !== null && i.due_on < today

function useAction(after: () => void) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try { await fn(); after() } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.') } finally { setBusy(false) }
  }
  return { error, busy, run }
}

/** Botones aprobar/rechazar con un motivo compartido (el motivo es obligatorio al rechazar). */
function Decision({ onDecide, busy }: { onDecide: (d: 'approved' | 'rejected', note: string) => void; busy: boolean }) {
  const [note, setNote] = useState('')
  return (
    <span className="decision">
      <input aria-label="Nota o motivo" placeholder="Nota (obligatoria al rechazar)" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />{' '}
      <button className="btn" disabled={busy} onClick={() => onDecide('approved', note)}>Aprobar</button>{' '}
      <button className="btn" disabled={busy} onClick={() => onDecide('rejected', note)}>Rechazar</button>
    </span>
  )
}

/**
 * Cotizaciones y facturas. `companyId` + `canSubmit`: el responsable del proveedor envía.
 * `canManage`: el personal aprueba, rechaza y marca pagos.
 */
export function BillingDocsPanel({ tenantId, canManage, canSubmit, companyId }: { tenantId: string; canManage: boolean; canSubmit: boolean; companyId?: string }) {
  const quotes = useAsync(() => listQuotes(tenantId), [tenantId])
  const invoices = useAsync(() => listInvoices(tenantId), [tenantId])
  const orders = useAsync(() => (canSubmit ? listPurchaseOrders(tenantId) : Promise.resolve([])), [tenantId, canSubmit])
  const [form, setForm] = useState<'quote' | 'invoice' | null>(null)
  const reload = () => { setForm(null); quotes.reload(); invoices.reload() }
  const act = useAction(reload)
  const [q, setQ] = useState({ title: '', description: '', amount: '', currency: 'MXN', validUntil: '' })
  const [i, setI] = useState({ number: '', amount: '', currency: 'MXN', issuedOn: new Date().toISOString().slice(0, 10), dueOn: '', notes: '', poId: '', quoteId: '' })
  const approved = (quotes.data ?? []).filter((x) => x.status === 'approved' && x.company_id === companyId)
  const openOrders = (orders.data ?? []).filter((o) => o.status !== 'cancelled' && o.company_id === companyId)

  return (
    <section>
      <h2>Cotizaciones y facturas</h2>
      <ErrorNote message={quotes.error ?? invoices.error ?? orders.error} />
      {canSubmit && companyId && !form && (
        <p className="actions">
          <button className="btn" onClick={() => setForm('quote')}>Nueva cotización</button>{' '}
          <button className="btn" onClick={() => setForm('invoice')}>Nueva factura</button>
        </p>
      )}
      {form === 'quote' && companyId && (
        <div className="card">
          <h3>Nueva cotización</h3>
          <label>Título <input value={q.title} maxLength={160} onChange={(e) => setQ({ ...q, title: e.target.value })} /></label>
          <label>Descripción <input value={q.description} maxLength={4000} onChange={(e) => setQ({ ...q, description: e.target.value })} /></label>
          <label>Monto <input inputMode="decimal" value={q.amount} onChange={(e) => setQ({ ...q, amount: e.target.value })} /></label>
          <label>Moneda <input value={q.currency} maxLength={3} onChange={(e) => setQ({ ...q, currency: e.target.value.toUpperCase() })} /></label>
          <label>Válida hasta (opcional) <input type="date" value={q.validUntil} onChange={(e) => setQ({ ...q, validUntil: e.target.value })} /></label>
          <ErrorNote message={act.error} />
          <button className="btn" disabled={act.busy} onClick={() => void act.run(() => submitQuote(tenantId, companyId, q))}>Enviar cotización</button>
        </div>
      )}
      {form === 'invoice' && companyId && (
        <div className="card">
          <h3>Nueva factura</h3>
          <label>Número de factura <input value={i.number} maxLength={60} onChange={(e) => setI({ ...i, number: e.target.value })} /></label>
          <label>Orden de compra (opcional)
            <select value={i.poId} onChange={(e) => { const o = openOrders.find((x) => x.id === e.target.value); setI({ ...i, poId: e.target.value, currency: o ? o.currency : i.currency }) }}>
              <option value="">Sin orden</option>
              {openOrders.map((o) => <option key={o.id} value={o.id}>{o.number}</option>)}
            </select>
          </label>
          <label>Cotización aprobada (opcional)
            <select value={i.quoteId} onChange={(e) => { const x = approved.find((c) => c.id === e.target.value); setI({ ...i, quoteId: e.target.value, currency: x ? x.currency : i.currency }) }}>
              <option value="">Sin cotización</option>
              {approved.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
            </select>
          </label>
          <label>Monto <input inputMode="decimal" value={i.amount} onChange={(e) => setI({ ...i, amount: e.target.value })} /></label>
          <label>Moneda <input value={i.currency} maxLength={3} onChange={(e) => setI({ ...i, currency: e.target.value.toUpperCase() })} /></label>
          <label>Emisión <input type="date" value={i.issuedOn} onChange={(e) => setI({ ...i, issuedOn: e.target.value })} /></label>
          <label>Vencimiento (opcional) <input type="date" value={i.dueOn} onChange={(e) => setI({ ...i, dueOn: e.target.value })} /></label>
          <label>Notas <input value={i.notes} maxLength={2000} onChange={(e) => setI({ ...i, notes: e.target.value })} /></label>
          <ErrorNote message={act.error} />
          <button className="btn" disabled={act.busy} onClick={() => void act.run(() => submitInvoice(tenantId, companyId, i))}>Enviar factura</button>
        </div>
      )}

      <div className="stat-row">
        <div className="stat"><b>{(quotes.data ?? []).filter((q) => q.status === 'submitted').length}</b><span>Cotizaciones por revisar</span></div>
        <div className="stat"><b>{(invoices.data ?? []).filter((i) => i.status === 'submitted').length}</b><span>Facturas por aprobar</span></div>
        <div className="stat"><b>{(invoices.data ?? []).filter((i) => i.status === 'approved').length}</b><span>Facturas por pagar</span></div>
        <div className={`stat ${(invoices.data ?? []).some((i) => isOverdue(i)) ? 'stat-bad' : ''}`}><b>{(invoices.data ?? []).filter((i) => isOverdue(i)).length}</b><span>Facturas vencidas</span></div>
      </div>

      <h3>Cotizaciones</h3>
      {!form && <ErrorNote message={act.error} />}
      {(quotes.data ?? []).length === 0 ? <p className="muted">No hay cotizaciones.</p> : (
        <ul className="list">
          {(quotes.data ?? []).map((x) => (
            <li key={x.id} className={`doc-item q-${x.status}`}>
              <span className="doc-main">
                <strong>{x.title}</strong> <span className="muted">{x.company_name}{x.valid_until ? ` · válida hasta ${x.valid_until}` : ''}</span>
                {x.description ? <div>{x.description}</div> : null}
                {x.decision_note ? <div className="muted">Nota: {x.decision_note}</div> : null}
                <Attachments tenantId={tenantId} type="quote" entityId={x.id} canAdd={canManage || (canSubmit && x.company_id === companyId && x.status === 'submitted')} />
              </span>
              <span className="doc-side">
                <b className="amount">{money(x.amount, x.currency)}</b> <span className="badge">{QUOTE_STATUS_LABEL[x.status]}</span>
                {x.status === 'submitted' && canManage && <Decision busy={act.busy} onDecide={(d, n) => void act.run(() => decideQuote(x.id, d, n))} />}
                {x.status === 'submitted' && canSubmit && x.company_id === companyId && (
                  <button className="btn" disabled={act.busy} onClick={() => void act.run(() => withdrawQuote(x.id))}>Retirar</button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      <h3>Facturas</h3>
      {(invoices.data ?? []).length === 0 ? <p className="muted">No hay facturas.</p> : (
        <ul className="list">
          {(invoices.data ?? []).map((x) => (
            <li key={x.id} className={`doc-item i-${x.status}${isOverdue(x) ? ' i-overdue' : ''}`}>
              <span className="doc-main">
                <strong>{x.number}</strong>{' '}
                <span className="muted">{x.company_name} · emitida {x.issued_on}{x.due_on ? ` · vence ${x.due_on}` : ''}{x.po_number ? ` · orden ${x.po_number}` : ''}{x.quote_title ? ` · ${x.quote_title}` : ''}</span>
                {x.notes ? <div>{x.notes}</div> : null}
                {x.decision_note ? <div className="muted">Nota: {x.decision_note}</div> : null}
                <Attachments tenantId={tenantId} type="invoice" entityId={x.id} canAdd={canManage || (canSubmit && x.company_id === companyId && x.status === 'submitted')} />
              </span>
              <span className="doc-side">
                <b className="amount">{money(x.amount, x.currency)}</b> <span className="badge">{INVOICE_STATUS_LABEL[x.status]}</span>
                {isOverdue(x) && <span className="badge warn">Vencida</span>}
                {x.status === 'submitted' && canManage && <Decision busy={act.busy} onDecide={(d, n) => void act.run(() => decideInvoice(x.id, d, n))} />}
                {x.status === 'approved' && canManage && <button className="btn" disabled={act.busy} onClick={() => void act.run(() => markInvoicePaid(x.id))}>Marcar pagada</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
