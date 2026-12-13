import { useState } from 'react'
import { DocumentsPanel } from '../components/DocumentsPanel'
import { ExternalsPanel } from '../components/ExternalsPanel'
import { Shell } from '../components/Shell'
import { TeamPanel } from '../components/TeamPanel'
import type { TenantMembership } from '../lib/types'

/** Panel de la empresa cliente: externos y equipo. */
export function PanelPage({ memberships }: { memberships: TenantMembership[] }) {
  const [index, setIndex] = useState(0)
  const [tab, setTab] = useState<'externos' | 'documentos' | 'equipo'>('externos')
  const current = memberships[Math.min(index, memberships.length - 1)]
  const canManage = current.role === 'admin' || current.role === 'coordinator'

  return (
    <Shell title={current.tenant.name} subtitle="Panel de la empresa">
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
      <nav className="tabs">
        <button className={tab === 'externos' ? 'active' : ''} onClick={() => setTab('externos')}>
          Externos
        </button>
        <button className={tab === 'documentos' ? 'active' : ''} onClick={() => setTab('documentos')}>
          Documentos
        </button>
        <button className={tab === 'equipo' ? 'active' : ''} onClick={() => setTab('equipo')}>
          Equipo
        </button>
      </nav>
      {tab === 'externos' ? (
        <ExternalsPanel key={current.tenant.id} tenant={current.tenant} canManage={canManage} />
      ) : tab === 'documentos' ? (
        <DocumentsPanel key={current.tenant.id} tenant={current.tenant} canManage={canManage} />
      ) : (
        <TeamPanel key={current.tenant.id} tenant={current.tenant} isAdmin={current.role === 'admin'} />
      )}
    </Shell>
  )
}
