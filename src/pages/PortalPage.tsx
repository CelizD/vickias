import { useState } from 'react'
import { initialOf } from '../lib/initial'
import { consumeOpenParam } from '../lib/pwa'
import { AnnouncementsPanel } from '../components/AnnouncementsPanel'
import { MessagesPanel } from '../components/MessagesPanel'
import { NotificationsBell, type NavTarget } from '../components/NotificationsBell'
import { WorkPanel } from '../components/WorkPanel'
import { PortalDocuments } from '../components/PortalDocuments'
import { PortalSafety } from '../components/PortalSafety'
import { RatingsPanel } from '../components/RatingsPanel'
import { ScheduleTab } from '../components/SchedulePanel'
import { SupportPanel } from '../components/SupportPanel'
import { IncidentsPanel } from '../components/IncidentsPanel'
import { ContractsPanel } from '../components/ContractsPanel'
import { BillingDocsPanel } from '../components/BillingDocsPanel'
import { ContractorBillingPanel } from '../components/ContractorBillingPanel'
import { InviteBox } from '../components/InviteBox'
import { NavIcon } from '../components/Icons'
import { ErrorNote, Shell } from '../components/Shell'
import { TechnicianCard } from '../components/TechnicianCard'
import { listExternalPeople, listInvitations, revokeInvitation, setExternalMemberStatus } from '../lib/api'
import { EXT_ROLE_LABEL, type ContractorMembership, type ExternalMembership } from '../lib/types'
import { useAsync } from '../lib/useAsync'

type Tab = 'comunicados' | 'trabajos' | 'turnos' | 'mensajes' | 'documentos' | 'seguridad' | 'incidentes' | 'contratos' | 'facturas' | 'evaluaciones' | 'equipo' | 'plan' | 'soporte'
const FROM_TARGET: Record<NavTarget, Tab> = { messages: 'mensajes', announcements: 'comunicados', documents: 'documentos', work: 'trabajos' }

/** Portal de la persona externa: comunicados, mensajes, documentos, órdenes de mantenimiento y plan contratista. */
export function PortalPage({
  memberships,
  contractors = [],
  onReloadContext,
}: {
  memberships: ExternalMembership[]
  contractors?: ContractorMembership[]
  onReloadContext?: () => void
}) {
  const [index, setIndex] = useState(0)
  const [tab, setTab] = useState<Tab>(() => {
    const t = consumeOpenParam(['messages', 'announcements', 'documents', 'work'] as const)
    return t ? FROM_TARGET[t] : 'comunicados'
  })
  const contractor = contractors[0] ?? null

  if (memberships.length === 0 && contractor) {
    return (
      <Shell title={contractor.contractor.name} subtitle="Portal de contratista" section="Mi plan" guide="external">
        <p className="banner warn" role="status">
          Tu cuenta contratista está lista. Cuando una empresa cliente te invite por correo, aparecerá aquí y podrás gestionar sus órdenes de mantenimiento.
        </p>
        <ContractorBillingPanel contractor={contractor} memberships={[]} onCreated={onReloadContext} />
      </Shell>
    )
  }

  const m = memberships[Math.min(index, memberships.length - 1)]
  const isLead = m.role === 'ext_admin'
  const canWrite = m.role === 'ext_admin' || m.role === 'ext_technician'
  const showPlan = isLead || Boolean(contractor)
  const L: Record<Tab, string> = {
    comunicados: 'Comunicados', trabajos: 'Trabajos', turnos: 'Turnos', mensajes: 'Mensajes', documentos: 'Documentos', seguridad: 'Seguridad',
    incidentes: 'Incidentes', contratos: 'Contratos', facturas: 'Cotizaciones y facturas', evaluaciones: 'Evaluaciones', equipo: 'Mi equipo',
    plan: 'Mi plan', soporte: 'Soporte',
  }
  const groups: Array<[string, Tab[]]> = [
    ['Mi trabajo', ['trabajos', 'turnos', 'seguridad', 'incidentes']],
    ['Documentos y pagos', ['documentos', ...(isLead ? (['contratos', 'facturas'] as Tab[]) : [])]],
    ['Comunicación', ['comunicados', 'mensajes']],
    ['Mi empresa', [...(isLead ? (['evaluaciones', 'equipo'] as Tab[]) : []), ...(showPlan ? (['plan'] as Tab[]) : []), 'soporte']],
  ]

  const nav = (
    <nav className="tabs main" aria-label="Secciones">
      {groups.map(([group, keys]) => [
        <span key={`g-${group}`} className="tab-group" aria-hidden="true">{group}</span>,
        ...keys.map((key) => (
          <button
            key={key}
            type="button"
            className={tab === key ? 'active' : ''}
            aria-current={tab === key ? 'page' : undefined}
            onClick={() => setTab(key)}
          >
            <NavIcon name={key} />
            <span>{L[key]}</span>
          </button>
        )),
      ])}
    </nav>
  )

  const quickNav = (['comunicados','trabajos','mensajes','documentos'] as Tab[]).map((key) => ({ key, label: L[key], active: tab === key, onSelect: () => setTab(key) }))

  return (
    <Shell
      guide="external"
      nav={nav}
      quickNav={quickNav}
      title={contractor ? contractor.contractor.name : m.company.name}
      subtitle={`Trabajas con ${m.tenant.name}`}
      section={L[tab]}
      right={<NotificationsBell onNavigate={(t) => setTab(FROM_TARGET[t])} />}
    >
      <div className="portal-head">
        <span className="who-block" data-initial={initialOf(m.tenant.name)}>
          <strong>{m.tenant.name}</strong>
          <span className="muted">Tu cliente</span>
        </span>
        <span className="muted">Tu rol: <span className="badge">{EXT_ROLE_LABEL[m.role]}</span></span>
      </div>
      {memberships.length > 1 && (
        <label className="inline">
          Cliente:{' '}
          <select
            value={index}
            onChange={(e) => {
              const next = Number(e.target.value)
              setIndex(next)
              if (memberships[next]?.role !== 'ext_admin' && (tab === 'facturas' || tab === 'contratos' || tab === 'evaluaciones' || tab === 'equipo')) {
                setTab('comunicados')
              }
            }}
          >
            {memberships.map((x, i) => (
              <option key={x.id} value={i}>
                {x.tenant.name} · {x.company.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <section className="side-main">
      {tab === 'comunicados' && (
        <AnnouncementsPanel key={`a-${m.id}`} tenantId={m.tenant.id} mode="external" canPublish={false} canAck={canWrite} companies={[m.company]} />
      )}
      {tab === 'soporte' && <SupportPanel key={`s-${m.id}`} tenantId={m.tenant.id} />}
      {tab === 'trabajos' && (
        <WorkPanel key={`w-${m.id}`} tenantId={m.tenant.id} role={m.role} companies={[m.company]} myMemberId={m.id} allMemberships={memberships} />
      )}
      {tab === 'turnos' && (
        <ScheduleTab key={`h-${m.id}`} tenantId={m.tenant.id} mode={isLead ? 'lead' : m.role === 'ext_technician' ? 'self' : 'viewer'} companyId={m.company.id} companies={[m.company]} selfMemberId={m.id} />
      )}
      {tab === 'mensajes' && (
        <MessagesPanel
          key={`m-${m.id}`}
          tenantId={m.tenant.id}
          companies={[m.company]}
          mode="external"
          canWrite={canWrite}
          canChooseAudience={isLead}
          canClose={false}
        />
      )}
      {tab === 'seguridad' && <PortalSafety key={`s-${m.id}`} tenantId={m.tenant.id} canWork={canWrite} />}
      {tab === 'documentos' && <PortalDocuments key={`d-${m.id}`} membership={m} />}
      {tab === 'incidentes' && <IncidentsPanel key={`i-${m.id}`} tenantId={m.tenant.id} canManage={false} canReport={canWrite} />}
      {tab === 'facturas' && isLead && <BillingDocsPanel key={`f-${m.id}`} tenantId={m.tenant.id} canManage={false} canSubmit companyId={m.company.id} />}
      {tab === 'contratos' && isLead && <ContractsPanel key={`c-${m.id}`} tenantId={m.tenant.id} canManage={false} companies={[m.company]} />}
      {tab === 'evaluaciones' && isLead && <RatingsPanel key={`r-${m.id}`} tenantId={m.tenant.id} canManage={false} />}
      {tab === 'equipo' && isLead && <TeamSection key={`t-${m.id}`} membership={m} />}
      {tab === 'plan' && showPlan && <ContractorBillingPanel contractor={contractor} memberships={memberships} onCreated={onReloadContext} />}
      </section>
    </Shell>
  )
}

function TeamSection({ membership: m }: { membership: ExternalMembership }) {
  const people = useAsync(() => listExternalPeople(m.tenant.id), [m.tenant.id])
  const invites = useAsync(() => listInvitations(m.tenant.id), [m.tenant.id])
  const [error, setError] = useState<string | null>(null)
  const [cardId, setCardId] = useState<string | null>(null)
  const team = (people.data ?? []).filter((p) => p.external_company_id === m.company.id)
  const pending = (invites.data ?? []).filter((i) => i.external_company_id === m.company.id)
  const reload = () => {
    people.reload()
    invites.reload()
  }
  const act = (fn: () => Promise<void>) =>
    fn()
      .then(() => {
        setError(null)
        reload()
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error'))

  return (
    <section>
      <h2>Mi equipo</h2>
      <ErrorNote message={error ?? people.error} />
      <ul className="list">
        {team.map((p) => (
          <li key={p.id} className="person">
            <span className="who-block" data-initial={initialOf(p.name)}>
              <strong>{p.name}</strong> <span className="muted">{p.email}</span>
            </span>
            <span className="actions">
              <span className="badge">{EXT_ROLE_LABEL[p.role]}</span>{' '}
              {p.status === 'disabled' && <span className="badge bad">Deshabilitado</span>}{' '}
              <button className="btn ghost" onClick={() => setCardId(cardId === p.id ? null : p.id)}>
                {cardId === p.id ? 'Ocultar ficha' : 'Ver ficha'}
              </button>{' '}
              {p.role !== 'ext_admin' && (
                <button
                  className="btn ghost"
                  onClick={() => void act(() => setExternalMemberStatus(p.id, p.status === 'active' ? 'disabled' : 'active'))}
                >
                  {p.status === 'active' ? 'Deshabilitar' : 'Reactivar'}
                </button>
              )}
            </span>
          </li>
        ))}
        {cardId && team.some((p) => p.id === cardId) && (
          <li key="card">
            <TechnicianCard tenantId={m.tenant.id} memberId={cardId} onClose={() => setCardId(null)} />
          </li>
        )}
        {pending.map((i) => (
          <li key={i.id}>
            <span>
              {i.email} <span className="muted">· invitación pendiente</span>
            </span>
            <button className="btn ghost" onClick={() => void act(() => revokeInvitation(i.id))}>
              Revocar
            </button>
          </li>
        ))}
      </ul>
      <h3>Invitar a un técnico</h3>
      <InviteBox
        tenantId={m.tenant.id}
        tenantName={m.tenant.name}
        kind="external"
        companyId={m.company.id}
        roles={[
          { value: 'ext_technician', label: EXT_ROLE_LABEL.ext_technician },
          { value: 'ext_viewer', label: EXT_ROLE_LABEL.ext_viewer },
        ]}
        onCreated={reload}
      />
    </section>
  )
}
