import { useEffect, useState } from 'react'
import { ErrorNote } from './Shell'
import { billingOverview, listPlans, openPortal, startCheckout } from '../lib/api'
import { consumeBillingParam } from '../lib/pwa'
import type { BillingOverview } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const STATUS_LABEL: Record<BillingOverview['status'], string> = {
  trialing: 'En prueba',
  active: 'Activo',
  past_due: 'Pago pendiente',
  canceled: 'Cancelado',
  suspended: 'Suspendido',
}

export const daysLeft = (iso: string | null, now = new Date()) => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - now.getTime()) / 86400000)) : 0)
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('es-MX', { dateStyle: 'long' }) : '—')

/** Aviso corto según el estado de la cuenta; null si todo está en orden. */
export function planNotice(b: BillingOverview, now = new Date()): { tone: 'warn' | 'bad'; text: string } | null {
  if (b.access === 'restricted') {
    const why =
      b.status === 'suspended' ? 'La cuenta está suspendida.' : b.status === 'trialing' ? 'La prueba gratuita terminó.' : 'La suscripción no está al corriente.'
    return { tone: 'bad', text: `${why} Puedes consultar todo, pero no crear ni enviar nada nuevo hasta regularizar el plan.` }
  }
  if (b.status === 'past_due') return { tone: 'warn', text: `No pudimos cobrar tu suscripción. Actualiza tu método de pago antes del ${fmt(b.grace_ends_at)}.` }
  if (b.status === 'trialing') {
    const d = daysLeft(b.trial_ends_at, now)
    if (d <= 5) return { tone: 'warn', text: `Tu prueba gratuita termina en ${d} ${d === 1 ? 'día' : 'días'}.` }
  }
  if (b.status === 'canceled') return { tone: 'warn', text: `Tu suscripción termina el ${fmt(b.current_period_end)}.` }
  return null
}

export function PlanBanner({ tenantId }: { tenantId: string }) {
  const overview = useAsync(() => billingOverview(tenantId), [tenantId])
  const notice = overview.data ? planNotice(overview.data) : null
  if (!notice) return null
  return (
    <p className={`banner ${notice.tone}`} role="status">
      {notice.text}
    </p>
  )
}

export function BillingPanel({ tenantId, justPaid }: { tenantId: string; justPaid?: boolean }) {
  const overview = useAsync(() => billingOverview(tenantId), [tenantId])
  const plans = useAsync(listPlans, [])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(() => Boolean(justPaid || consumeBillingParam() === 'success'))
  const b = overview.data

  // Tras pagar, Stripe avisa por webhook: se consulta unos segundos hasta que el plan cambie.
  useEffect(() => {
    if (!confirming) return
    let tries = 0
    const timer = setInterval(() => {
      tries += 1
      overview.reload()
      if (tries >= 10) setConfirming(false)
    }, 3000)
    return () => clearInterval(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirming])
  useEffect(() => {
    if (confirming && b?.has_billing && b.status === 'active') setConfirming(false)
  }, [confirming, b])

  const go = async (key: string, action: () => Promise<string>) => {
    setBusy(key)
    setError(null)
    try {
      const target = await action()
      if (new URL(target).protocol !== 'https:') throw new Error('Dirección de pago inválida.')
      window.location.assign(target)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error.')
      setBusy(null)
    }
  }

  if (!b) return <section>{overview.error ? <ErrorNote message={overview.error} /> : <p className="muted">Cargando…</p>}</section>
  const pct = b.max_externals > 0 ? Math.min(100, Math.round((b.used_externals / b.max_externals) * 100)) : 0
  const notice = planNotice(b)
  return (
    <section>
      <h2>Plan y facturación</h2>
      <ErrorNote message={error ?? overview.error} />
      {confirming && <p className="banner warn" role="status">Confirmando tu pago… esto tarda unos segundos.</p>}
      {notice && <p className={`banner ${notice.tone}`}>{notice.text}</p>}
      <div className="card plan-card">
        <p className="plan-head">
          <strong>{b.plan_name}</strong> <span className="badge">{STATUS_LABEL[b.status]}</span>
        </p>
        {b.status === 'trialing' && <p className="muted">La prueba termina el {fmt(b.trial_ends_at)} ({daysLeft(b.trial_ends_at)} días restantes).</p>}
        {b.status === 'active' && b.current_period_end && (
          <p className="muted">{b.cancel_at_period_end ? 'Termina' : 'Se renueva'} el {fmt(b.current_period_end)}.</p>
        )}
        <p className="plan-usage">
          Externos activos: <strong>{b.used_externals}</strong> de {b.max_externals}
        </p>
        <progress value={pct} max={100} aria-label="Uso del plan" className={pct >= 90 ? 'near-limit' : ''} />
      </div>

      {b.can_manage ? (
        <>
          {b.has_billing && b.status !== 'canceled' && (
            <p className="actions">
              <button className="btn" disabled={busy !== null} onClick={() => go('portal', () => openPortal(tenantId))}>
                Administrar suscripción y método de pago
              </button>
            </p>
          )}
          {(!b.has_billing || b.status === 'canceled' || b.status === 'trialing') && b.status !== 'suspended' && (
            <>
              <h3>Elige un plan</h3>
              <ul className="cards">
                {(plans.data ?? [])
                  .filter((p) => p.purchasable)
                  .map((p) => (
                    <li key={p.code} className="card plan-option">
                      <strong>{p.name}</strong>
                      <p className="muted">Hasta {p.max_externals} externos activos</p>
                      <button className="btn" disabled={busy !== null || (b.has_billing && b.status !== 'canceled')} onClick={() => go(p.code, () => startCheckout(tenantId, p.code))}>
                        {busy === p.code ? 'Abriendo…' : `Contratar ${p.name}`}
                      </button>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p className="muted">Solo un administrador de la empresa puede cambiar el plan.</p>
      )}
    </section>
  )
}
