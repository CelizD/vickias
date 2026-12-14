import { useState } from 'react'
import { consumeBillingParam, consumeOpenParam, consumeVerifyParam } from '../lib/pwa'
import { AnnouncementsPanel } from '../components/AnnouncementsPanel'
import { BillingPanel, PlanBanner } from '../components/BillingPanel'
import { DocumentsPanel } from '../components/DocumentsPanel'
import { ExternalsPanel } from '../components/ExternalsPanel'
import { MessagesPanel } from '../components/MessagesPanel'
import { NotificationsBell, type NavTarget } from '../components/NotificationsBell'
import { NavIcon } from '../components/Icons'
import { Shell } from '../components/Shell'
import { QssPanel } from '../components/QssPanel'
import { RatingsPanel } from '../components/RatingsPanel'
import { IncidentsPanel } from '../components/IncidentsPanel'
import { ContractsPanel } from '../components/ContractsPanel'
import { BillingDocsPanel } from '../components/BillingDocsPanel'
import { ReportsPanel } from '../components/ReportsPanel'
import { ScheduleTab } from '../components/SchedulePanel'
import { SupportPanel } from '../components/SupportPanel'
import { SafetyPanel } from '../components/SafetyPanel'
import { WorkPanel } from '../components/WorkPanel'
import { TeamPanel } from '../components/TeamPanel'
import { listCompanies } from '../lib/api'
import type { TenantMembership } from '../lib/types'
import { useAsync } from '../lib/useAsync'

type Tab = 'externos' | 'seguridad' | 'documentos' | 'trabajos' | 'mensajes' | 'comunicados' | 'equipo' | 'evaluaciones' | 'incidentes' | 'contratos' | 'facturas' | 'turnos' | 'reportes' | 'soporte' | 'plan' | 'qss'
const TABS: Array<[Tab, string]> = [
  ['externos', 'Externos'],
  ['trabajos', 'Trabajos'],
  ['turnos', 'Turnos'],
  ['documentos', 'Documentos'],
  ['seguridad', 'Seguridad'],
  ['mensajes', 'Mensajes'],
  ['comunicados', 'Comunicados'],
  ['incidentes', 'Incidentes'],
  ['contratos', 'Contratos'],
  ['facturas', 'Cotizaciones y facturas'],
  ['reportes', 'Reportes'],
  ['evaluaciones', 'Evaluaciones'],
  ['equipo', 'Equipo'],
  ['qss', 'QSS'],
  ['soporte', 'Soporte'],
  ['plan', 'Plan y facturación'],
]
const GROUPS: Array<[string, Tab[]]> = [
  ['Operación', ['externos', 'trabajos', 'turnos', 'seguridad', 'incidentes']],
  ['Documentos y pagos', ['documentos', 'contratos', 'facturas', 'reportes']],
  ['Comunicación', ['mensajes', 'comunicados']],
  ['Administración', ['evaluaciones', 'equipo', 'qss', 'soporte', 'plan']],
]
const FROM_TARGET: Record<NavTarget, Tab> = { messages: 'mensajes', announcements: 'comunicados', documents: 'documentos', work: 'trabajos' }

/** Panel de la empresa cliente. */
export function PanelPage({ memberships }: { memberships: TenantMembership[] }) {
  const [index, setIndex] = useState(0)
  const [verifyCode] = useState(() => consumeVerifyParam())
  const [justPaid] = useState(() => consumeBillingParam() === 'success')
  const [tab, setTab] = useState<Tab>(() => {
    if (justPaid) return 'plan'
    if (verifyCode) return 'seguridad'
    const t = consumeOpenParam(['messages', 'announcements', 'documents', 'work'] as const)
    return t ? FROM_TARGET[t] : 'externos'
  })
  const current = memberships[Math.min(index, memberships.length - 1)]
  const canManage = current.role === 'admin' || current.role === 'coordinator'
  const companies = useAsync(() => listCompanies(current.tenant.id), [current.tenant.id])
  const list = (companies.data ?? []).filter((c) => c.status === 'active').map((c) => ({ id: c.id, name: c.name }))
  const activeLabel = TABS.find(([k]) => k === tab)?.[1]

  const nav = (
    <nav className="tabs main" aria-label="Secciones">
      {GROUPS.map(([group, keys]) => [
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
            <span>{TABS.find(([k]) => k === key)?.[1]}</span>
          </button>
        )),
      ])}
    </nav>
  )

  const quickNav = (['externos','trabajos','mensajes','comunicados'] as Tab[]).map((key) => ({ key, label: TABS.find(([k]) => k === key)?.[1] ?? key, active: tab === key, onSelect: () => setTab(key) }))

  return (
    <Shell
      title={current.tenant.name}
      subtitle="Panel de la empresa"
      section={activeLabel}
      guide="staff"
      nav={nav}
      quickNav={quickNav}
      right={<NotificationsBell onNavigate={(t) => setTab(FROM_TARGET[t])} />}
    >
      {memberships.length > 1 && (
        <label className="inline">
          Empresa:{' '}
          <select value={index} onChange={(e) => setIndex(Number(e.target.value))}>
            {memberships.map((m, i) => (
              <option key={m.tenant.id} value={i}>
                {m.tenant.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <PlanBanner key={current.tenant.id} tenantId={current.tenant.id} />
      <section className="side-main">
      {tab === 'externos' && <ExternalsPanel key={current.tenant.id} tenant={current.tenant} canManage={canManage} />}
      {tab === 'trabajos' && <WorkPanel key={current.tenant.id} tenantId={current.tenant.id} role={canManage ? 'staff_manage' : 'staff_view'} companies={list} />}
      {tab === 'turnos' && <ScheduleTab key={current.tenant.id} tenantId={current.tenant.id} mode="staff" canManage={canManage} companies={list} />}
      {tab === 'soporte' && <SupportPanel key={current.tenant.id} tenantId={current.tenant.id} />}
      {tab === 'seguridad' && <SafetyPanel key={current.tenant.id} tenantId={current.tenant.id} canManage={canManage} initialCode={verifyCode} />}
      {tab === 'reportes' && <ReportsPanel key={current.tenant.id} tenantId={current.tenant.id} tenantName={current.tenant.name} />}
      {tab === 'facturas' && <BillingDocsPanel key={current.tenant.id} tenantId={current.tenant.id} canManage={canManage} canSubmit={false} />}
      {tab === 'contratos' && <ContractsPanel key={current.tenant.id} tenantId={current.tenant.id} canManage={canManage} companies={list} />}
      {tab === 'incidentes' && <IncidentsPanel key={current.tenant.id} tenantId={current.tenant.id} canManage={canManage} canReport={canManage} companies={list} />}
      {tab === 'evaluaciones' && <RatingsPanel key={current.tenant.id} tenantId={current.tenant.id} canManage={canManage} />}
      {tab === 'documentos' && <DocumentsPanel key={current.tenant.id} tenant={current.tenant} canManage={canManage} />}
      {tab === 'mensajes' && (
        <MessagesPanel
          key={current.tenant.id}
          tenantId={current.tenant.id}
          companies={list}
          mode="staff"
          canWrite={canManage}
          canChooseAudience
          canClose={canManage}
        />
      )}
      {tab === 'comunicados' && (
        <AnnouncementsPanel key={current.tenant.id} tenantId={current.tenant.id} mode="staff" canPublish={canManage} canAck={false} companies={list} />
      )}
      {tab === 'equipo' && <TeamPanel key={current.tenant.id} tenant={current.tenant} isAdmin={current.role === 'admin'} />}
      {tab === 'qss' && <QssPanel key={current.tenant.id} tenantId={current.tenant.id} isAdmin={current.role === 'admin'} canOffer={canManage} companies={list} />}
      {tab === 'plan' && <BillingPanel key={current.tenant.id} tenantId={current.tenant.id} justPaid={justPaid} />}
      </section>
    </Shell>
  )
}
