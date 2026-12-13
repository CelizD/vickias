import { useState } from 'react'
import { Attachments } from './Attachments'
import { ErrorNote } from './Shell'
import {
  PO_STATUS_LABEL, createContract, createPurchaseOrder, listContracts, listPurchaseOrders, renewContract, setContractStatus, setPurchaseOrderStatus,
  type ContractRow,
} from '../lib/api'
import { useAsync } from '../lib/useAsync'

export const money = (n: number, currency: string) => `${n.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`

/** Texto de vigencia: «Vence en 12 días», «Vence hoy», «Venció hace 3 días». */
export function validityLabel(c: Pick<ContractRow, 'days_left' | 'status'>): string {
  if (c.status === 'terminated') return 'Terminado'
  const d = c.days_left
  if (d === 0) return 'Vence hoy'
  if (d > 0) return `Vence en ${d} día${d === 1 ? '' : 's'}`
  return `Venció hace ${-d} día${d === -1 ? '' : 's'}`
}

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

function ContractForm({ tenantId, companies, onDone }: { tenantId: string; companies: Array<{ id: string; name: string }>; onDone: () => void }) {
  const [f, setF] = useState({ companyId: '', number: '', title: '', start: '', end: '', amount: '', currency: 'MXN', notes: '' })
  const act = useAction(onDone)
  return (
    <div className="card">
      <h3>Nuevo contrato</h3>
      <label>Proveedor
        <select value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value })}>
          <option value="">—</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label>Título <input value={f.title} maxLength={160} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label>Número (opcional) <input value={f.number} maxLength={60} onChange={(e) => setF({ ...f, number: e.target.value })} /></label>
      <label>Inicio <input type="date" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></label>
      <label>Fin <input type="date" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></label>
      <label>Monto (opcional) <input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
      <label>Moneda <input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></label>
      <label>Notas <input value={f.notes} maxLength={2000} onChange={(e) => setF({ ...f, notes: e.target.value })} /></label>
      <ErrorNote message={act.error} />
      <button className="btn" disabled={act.busy} onClick={() => void act.run(() => createContract(tenantId, f))}>Guardar contrato</button>
    </div>
  )
}

function OrderForm({ tenantId, companies, contracts, onDone }: { tenantId: string; companies: Array<{ id: string; name: string }>; contracts: ContractRow[]; onDone: () => void }) {
  const [f, setF] = useState({ companyId: '', contractId: '', number: '', description: '', amount: '', currency: 'MXN' })
  const act = useAction(onDone)
  const options = contracts.filter((c) => c.status === 'active' && c.company_id === f.companyId)
  return (
    <div className="card">
      <h3>Nueva orden de compra</h3>
      <label>Proveedor
        <select value={f.companyId} onChange={(e) => setF({ ...f, companyId: e.target.value, contractId: '' })}>
          <option value="">—</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </label>
      <label>Contrato (opcional)
        <select
          value={f.contractId}
          onChange={(e) => { const c = options.find((x) => x.id === e.target.value); setF({ ...f, contractId: e.target.value, currency: c ? c.currency : f.currency }) }}
        >
          <option value="">Sin contrato</option>
          {options.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
        </select>
      </label>
      <label>Número de orden <input value={f.number} maxLength={60} onChange={(e) => setF({ ...f, number: e.target.value })} /></label>
      <label>Descripción <input value={f.description} maxLength={2000} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label>Monto <input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></label>
      <label>Moneda <input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></label>
      <ErrorNote message={act.error} />
      <button className="btn" disabled={act.busy} onClick={() => void act.run(() => createPurchaseOrder(tenantId, f))}>Guardar orden</button>
    </div>
  )
}

function ContractRowView({ tenantId, c, canManage, onChange }: { tenantId: string; c: ContractRow; canManage: boolean; onChange: () => void }) {
  const [renewing, setRenewing] = useState(false)
  const [end, setEnd] = useState(c.end_date)
  const act = useAction(() => { setRenewing(false); onChange() })
  const soon = c.status === 'active' && c.days_left <= 30
  const tone = c.status !== 'active' ? 'ended' : c.days_left < 0 ? 'expired' : soon ? 'soon' : 'ok'
  return (
    <li className={`contract-item ct-${tone}`}>
      <span>
        <strong>{c.title}</strong> <span className="muted">{c.company_name}{c.number ? ` · ${c.number}` : ''}</span>
        <div className="muted">
          {c.start_date} → {c.end_date} · <span className={c.days_left < 0 && c.status === 'active' ? 'badge bad' : soon ? 'badge warn' : 'badge'}>{validityLabel(c)}</span>
          {c.amount !== null && ` · ${money(c.amount, c.currency)}`}
          {` · ${c.orders} orden(es) por ${money(c.ordered_total, c.currency)}`}
        </div>
        {renewing && (
          <div className="renew-box">
            <label>Nuevo fin <input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
            <button className="btn" disabled={act.busy} onClick={() => void act.run(() => renewContract(c, end))}>Guardar renovación</button>
          </div>
        )}
        <Attachments tenantId={tenantId} type="contract" entityId={c.id} canAdd={canManage} />
        <ErrorNote message={act.error} />
      </span>
      {canManage && (
        <span className="actions">
          {c.status === 'active' && !renewing && <button className="btn" onClick={() => setRenewing(true)}>Renovar</button>}
          {c.status === 'active'
            ? <button className="btn" disabled={act.busy} onClick={() => void act.run(() => setContractStatus(c.id, 'terminated'))}>Terminar</button>
            : <button className="btn" disabled={act.busy} onClick={() => void act.run(() => setContractStatus(c.id, 'active'))}>Reactivar</button>}
        </span>
      )}
    </li>
  )
}

/** Contratos con proveedores (vigencia y renovación) y órdenes de compra. Solo lectura si `canManage` es falso. */
export function ContractsPanel({ tenantId, canManage, companies }: { tenantId: string; canManage: boolean; companies: Array<{ id: string; name: string }> }) {
  const contracts = useAsync(() => listContracts(tenantId), [tenantId])
  const orders = useAsync(() => listPurchaseOrders(tenantId), [tenantId])
  const [form, setForm] = useState<'contract' | 'order' | null>(null)
  const reload = () => { setForm(null); contracts.reload(); orders.reload() }
  const orderAct = useAction(reload)
  return (
    <section>
      <h2>Contratos y órdenes de compra</h2>
      <ErrorNote message={contracts.error ?? orders.error} />
      {canManage && !form && (
        <p>
          <button className="btn" onClick={() => setForm('contract')}>Nuevo contrato</button>{' '}
          <button className="btn" onClick={() => setForm('order')}>Nueva orden de compra</button>
        </p>
      )}
      {form === 'contract' && <ContractForm tenantId={tenantId} companies={companies} onDone={reload} />}
      {form === 'order' && <OrderForm tenantId={tenantId} companies={companies} contracts={contracts.data ?? []} onDone={reload} />}
      <h3>Contratos</h3>
      {(contracts.data ?? []).length === 0 ? <p className="muted">No hay contratos registrados.</p> : (
        <ul className="list">{(contracts.data ?? []).map((c) => <ContractRowView key={c.id} tenantId={tenantId} c={c} canManage={canManage} onChange={reload} />)}</ul>
      )}
      <h3>Órdenes de compra</h3>
      <ErrorNote message={orderAct.error} />
      {(orders.data ?? []).length === 0 ? <p className="muted">No hay órdenes de compra.</p> : (
        <ul className="list">
          {(orders.data ?? []).map((o) => (
            <li key={o.id} className={`po-item po-${o.status}`}>
              <span>
                <strong>{o.number}</strong> <span className="muted">{o.company_name}{o.contract_title ? ` · ${o.contract_title}` : ''} · {o.issued_on}</span>
                {o.description ? <div>{o.description}</div> : null}
                <Attachments tenantId={tenantId} type="purchase_order" entityId={o.id} canAdd={canManage} />
              </span>
              <span className="actions po-side">
                <b className="amount">{money(o.amount, o.currency)}</b> <span className={`badge ${o.status === 'fulfilled' ? 'ok' : o.status === 'cancelled' ? 'bad' : ''}`}>{PO_STATUS_LABEL[o.status]}</span>
                {canManage && o.status === 'open' && (
                  <>
                    {' '}<button className="btn" disabled={orderAct.busy} onClick={() => void orderAct.run(() => setPurchaseOrderStatus(o.id, 'fulfilled'))}>Marcar cumplida</button>
                    {' '}<button className="btn" disabled={orderAct.busy} onClick={() => void orderAct.run(() => setPurchaseOrderStatus(o.id, 'cancelled'))}>Cancelar</button>
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
