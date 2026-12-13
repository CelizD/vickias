import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ErrorNote, Shell } from '../components/Shell'
import { isPlatformOperator, operatorDeletionRequests, operatorOverview, operatorPlans, operatorUpdatePlan, operatorUpdateSubscription } from '../lib/api'
import type { OperatorPlan, OperatorTenant } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const STATUSES = ['trialing', 'active', 'past_due', 'canceled', 'suspended']

function TenantRow({ t, plans, onSaved }: { t: OperatorTenant; plans: OperatorPlan[]; onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const [plan, setPlan] = useState(t.plan_code)
  const [status, setStatus] = useState(t.status)
  const [extend, setExtend] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)

  const save = async () => {
    setError(null)
    try {
      const days = extend ? Number(extend) : 0
      await operatorUpdateSubscription({
        tenantId: t.tenant_id,
        plan: plan !== t.plan_code ? plan : null,
        status: status !== t.status ? status : null,
        trialEnds: days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null,
        note,
      })
      setOpen(false)
      setNote('')
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error.')
    }
  }
  return (
    <li className="card">
      <div className="row between">
        <span>
          <strong>{t.name}</strong> <span className="badge">{t.plan_code}</span>{' '}
          <span className={`badge ${t.status === 'active' || t.status === 'trialing' ? 'ok' : t.status === 'past_due' ? 'warn' : 'bad'}`}>{t.status}</span>{' '}
          {t.access === 'restricted' && <span className="badge bad">Restringida</span>}
          <div className="muted">
            {t.externals_active} externos activos · {t.companies} empresas externas · {t.staff} del personal
          </div>
        </span>
        <button className="btn ghost" onClick={() => setOpen(!open)}>{open ? 'Cerrar' : 'Editar'}</button>
      </div>
      {open && (
        <div className="detail">
          <ErrorNote message={error} />
          <label>Plan <select value={plan} onChange={(e) => setPlan(e.target.value)}>{plans.map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</select></label>
          <label>Estado <select value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s}>{s}</option>)}</select></label>
          <label>Extender prueba (días desde hoy) <input type="number" min={0} value={extend} onChange={(e) => setExtend(e.target.value)} /></label>
          <label>Motivo (queda en la bitácora) <input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <button className="btn" disabled={note.trim().length < 3} onClick={save}>Guardar cambios</button>
        </div>
      )}
    </li>
  )
}

function PlanRow({ p, onSaved }: { p: OperatorPlan; onSaved: () => void }) {
  const [max, setMax] = useState(String(p.max_externals))
  const [price, setPrice] = useState(p.stripe_price_id ?? '')
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setError(null)
    try {
      await operatorUpdatePlan(p.code, Number(max), price.trim() || null)
      onSaved()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error.')
    }
  }
  return (
    <li className="card">
      <strong>{p.name}</strong> {!p.purchasable && <span className="badge">No se vende</span>}
      <ErrorNote message={error} />
      <label>Máx. externos <input type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} /></label>
      {p.purchasable && <label>Precio en Stripe (price_…) <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="price_123" /></label>}
      <button className="btn" onClick={save}>Guardar {p.name}</button>
    </li>
  )
}

/** Consola interna del operador de QSS Communication (solo `platform_operators`). */
export function OperatorPage() {
  const op = useAsync(isPlatformOperator, [])
  const tenants = useAsync(() => (op.data ? operatorOverview() : Promise.resolve([])), [op.data])
  const plans = useAsync(() => (op.data ? operatorPlans() : Promise.resolve([])), [op.data])
  const deletions = useAsync(() => (op.data ? operatorDeletionRequests() : Promise.resolve([])), [op.data])

  const [q, setQ] = useState('')
  const [only, setOnly] = useState('')
  const all = tenants.data ?? []
  const shown = all.filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase()) && (!only || t.status === only))
  if (op.loading) return <main className="center">Cargando…</main>
  if (!op.data) {
    return (
      <main className="center">
        <p>No tienes acceso a esta página.</p>
        <Link to="/">Volver</Link>
      </main>
    )
  }
  return (
    <Shell title="Consola del operador" subtitle="Empresas, planes y precios">
      <ErrorNote message={tenants.error ?? plans.error ?? deletions.error} />
      <div className="stat-row">
        <div className="stat"><b>{all.length}</b><span>Empresas</span></div>
        <div className="stat"><b>{all.filter((t) => t.status === 'active').length}</b><span>Activas</span></div>
        <div className="stat"><b>{all.filter((t) => t.status === 'trialing').length}</b><span>En prueba</span></div>
        <div className="stat"><b>{all.filter((t) => t.access === 'restricted' || t.status === 'past_due').length}</b><span>Con problema</span></div>
        <div className="stat"><b>{all.reduce((n, t) => n + t.externals_active, 0)}</b><span>Externos activos</span></div>
      </div>
      <h2>Empresas</h2>
      <div className="filter">
        <input type="search" aria-label="Buscar empresa" placeholder="Buscar empresa…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Filtrar por estado" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="">Todos los estados</option>
          {STATUSES.map((st) => <option key={st}>{st}</option>)}
        </select>
      </div>
      {all.length > 0 && shown.length === 0 && <p className="muted">Ninguna empresa coincide.</p>}
      <ul className="cards">
        {shown.map((t) => <TenantRow key={t.tenant_id} t={t} plans={plans.data ?? []} onSaved={tenants.reload} />)}
      </ul>
      <h2>Solicitudes de baja de cuenta</h2>
      {(deletions.data ?? []).length === 0 ? (
        <p className="muted">No hay solicitudes pendientes.</p>
      ) : (
        <>
          <p className="muted">Para atenderlas: Supabase → Authentication → Users → elimina al usuario. Su perfil y sus datos personales se borran en cascada.</p>
          <ul className="list">
            {(deletions.data ?? []).map((d) => (
              <li key={d.id}>
                <span><strong>{d.email || '(sin correo)'}</strong> <span className="muted">{d.reason || 'Sin motivo'}</span></span>
                <span className="muted">{new Date(d.requested_at).toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>Planes</h2>
      <ul className="cards">{(plans.data ?? []).map((p) => <PlanRow key={p.code} p={p} onSaved={plans.reload} />)}</ul>
    </Shell>
  )
}
