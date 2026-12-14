import { useEffect, useState, type FormEvent } from 'react'
import { ErrorNote } from './Shell'
import { daysLeft } from './BillingPanel'
import {
  contractorBillingOverview,
  createContractor,
  linkContractorCompany,
  listContractorLinks,
  listContractorPlans,
  openContractorPortal,
  startContractorCheckout,
} from '../lib/api'
import { slugify } from '../lib/invitations'
import { consumeBillingParam } from '../lib/pwa'
import type { ContractorBillingOverview, ContractorMembership, ExternalMembership } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const STATUS_LABEL: Record<ContractorBillingOverview['status'], string> = {
  trialing: 'En prueba',
  active: 'Activo',
  past_due: 'Pago pendiente',
  canceled: 'Cancelado',
  suspended: 'Suspendido',
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('es-MX', { dateStyle: 'long' }) : '—')

export function ContractorBillingPanel({
  contractor,
  memberships,
  onCreated,
}: {
  contractor: ContractorMembership | null
  memberships: ExternalMembership[]
  onCreated?: () => void
}) {
  if (!contractor) {
    return <CreateContractorBox defaultName={memberships[0]?.company.name ?? ''} onCreated={onCreated} />
  }
  return <ActiveContractorBilling contractor={contractor} memberships={memberships} />
}

function CreateContractorBox({ defaultName, onCreated }: { defaultName: string; onCreated?: () => void }) {
  const [name, setName] = useState(defaultName)
  const [taxId, setTaxId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const base = slugify(name)
      try {
        await createContractor(name.trim(), base, taxId.trim())
      } catch (err) {
        if (err instanceof Error && /duplicate|unique|already/i.test(err.message)) {
          await createContractor(name.trim(), `${base}-${Math.random().toString(36).slice(2, 6)}`, taxId.trim())
        } else {
          throw err
        }
      }
      onCreated?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo activar la cuenta contratista.')
      setBusy(false)
    }
  }

  return (
    <section>
      <h2>Cuenta y plan de contratista</h2>
      <p className="muted">
        Activa tu cuenta propia de contratista para atender a varias empresas cliente con un solo inicio de sesión y un plan más económico diseñado para equipos externos de mantenimiento.
      </p>
      <form className="card form" onSubmit={submit}>
        <ErrorNote message={error} />
        <label>
          Nombre de tu empresa o técnico independiente
          <input required minLength={2} maxLength={160} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          RFC / identificación fiscal (opcional)
          <input maxLength={60} value={taxId} onChange={(e) => setTaxId(e.target.value)} />
        </label>
        <button className="btn" disabled={busy}>
          {busy ? 'Activando…' : 'Activar cuenta contratista (14 días de prueba)'}
        </button>
      </form>
    </section>
  )
}

function ActiveContractorBilling({
  contractor,
  memberships,
}: {
  contractor: ContractorMembership
  memberships: ExternalMembership[]
}) {
  const cid = contractor.contractor.id
  const overview = useAsync(() => contractorBillingOverview(cid), [cid])
  const plans = useAsync(listContractorPlans, [])
  const links = useAsync(() => listContractorLinks(cid), [cid])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(() => consumeBillingParam() === 'success')
  const b = overview.data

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

  const linkClient = async (companyId: string) => {
    setBusy(`link-${companyId}`)
    setError(null)
    try {
      await linkContractorCompany(cid, companyId)
      links.reload()
      overview.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo vincular el cliente.')
    } finally {
      setBusy(null)
    }
  }

  if (!b) return <section>{overview.error ? <ErrorNote message={overview.error} /> : <p className="muted">Cargando…</p>}</section>

  const linkedTenants = new Set((links.data ?? []).filter((l) => l.status === 'active').map((l) => l.tenant_id))
  const unlinked = memberships.filter((m) => m.role === 'ext_admin' && !linkedTenants.has(m.tenant.id))
  const pctClients = b.max_clients > 0 ? Math.min(100, Math.round((b.used_clients / b.max_clients) * 100)) : 0
  const pctTechs = b.max_technicians > 0 ? Math.min(100, Math.round((b.used_technicians / b.max_technicians) * 100)) : 0

  return (
    <section>
      <h2>Plan contratista · {contractor.contractor.name}</h2>
      <ErrorNote message={error ?? overview.error} />
      {confirming && <p className="banner warn" role="status">Confirmando tu pago… esto tarda unos segundos.</p>}
      {b.access === 'restricted' && (
        <p className="banner bad" role="status">
          Tu plan contratista no está activo. Renueva para vincular más empresas cliente.
        </p>
      )}
      <div className="card plan-card">
        <p className="plan-head">
          <strong>{b.plan_name}</strong> <span className="badge">{STATUS_LABEL[b.status]}</span>
        </p>
        {b.status === 'trialing' && <p className="muted">La prueba termina el {fmt(b.trial_ends_at)} ({daysLeft(b.trial_ends_at)} días restantes).</p>}
        {b.status === 'active' && b.current_period_end && (
          <p className="muted">{b.cancel_at_period_end ? 'Termina' : 'Se renueva'} el {fmt(b.current_period_end)}.</p>
        )}
        <p className="plan-usage">
          Empresas cliente vinculadas: <strong>{b.used_clients}</strong> de {b.max_clients}
        </p>
        <progress value={pctClients} max={100} aria-label="Clientes vinculados" className={pctClients >= 90 ? 'near-limit' : ''} />
        <p className="plan-usage">
          Técnicos en tu cuenta: <strong>{b.used_technicians}</strong> de {b.max_technicians}
        </p>
        <progress value={pctTechs} max={100} aria-label="Técnicos en tu cuenta" className={pctTechs >= 90 ? 'near-limit' : ''} />
      </div>

      {b.can_manage ? (
        <>
          {b.has_billing && b.status !== 'canceled' && (
            <p className="actions">
              <button className="btn" disabled={busy !== null} onClick={() => go('portal', () => openContractorPortal(cid))}>
                Administrar suscripción y método de pago
              </button>
            </p>
          )}
          {(!b.has_billing || b.status === 'canceled' || b.status === 'trialing') && b.status !== 'suspended' && (
            <>
              <h3>Planes para contratistas</h3>
              <ul className="cards">
                {(plans.data ?? [])
                  .filter((p) => p.purchasable)
                  .map((p) => (
                    <li key={p.code} className="card plan-option">
                      <strong>{p.name}</strong>
                      <p className="muted">
                        Hasta {p.max_clients ?? 5} clientes · {p.max_externals} técnicos
                      </p>
                      <button
                        className="btn"
                        disabled={busy !== null || (b.has_billing && b.status !== 'canceled')}
                        onClick={() => go(p.code, () => startContractorCheckout(cid, p.code))}
                      >
                        {busy === p.code ? 'Abriendo…' : `Contratar ${p.name}`}
                      </button>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <p className="muted">Solo el responsable de tu cuenta contratista puede cambiar el plan.</p>
      )}

      <h3>Empresas cliente vinculadas</h3>
      {(links.data ?? []).length === 0 ? (
        <p className="muted">Aún no has vinculado empresas cliente a tu cuenta contratista.</p>
      ) : (
        <ul className="list">
          {(links.data ?? []).map((l) => (
            <li key={l.id}>
              <span>
                <strong>{l.tenant_name || 'Cliente'}</strong>
                {l.company_name ? <span className="muted"> · {l.company_name}</span> : null}
              </span>
              <span className={`badge ${l.status === 'active' ? 'ok' : 'warn'}`}>
                {l.status === 'active' ? 'Activo' : l.status === 'paused' ? 'Pausado' : l.status}
              </span>
            </li>
          ))}
        </ul>
      )}

      {unlinked.length > 0 && b.can_manage && (
        <div className="card">
          <h3>Vincular clientes donde ya participas</h3>
          <ul className="list">
            {unlinked.map((m) => (
              <li key={m.id}>
                <span>
                  <strong>{m.tenant.name}</strong> <span className="muted">· {m.company.name}</span>
                </span>
                <button
                  className="btn ghost"
                  disabled={busy !== null}
                  onClick={() => void linkClient(m.company.id)}
                >
                  {busy === `link-${m.company.id}` ? 'Vinculando…' : 'Vincular'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
