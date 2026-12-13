import { ComplianceList } from './ComplianceList'
import { ErrorNote } from './Shell'
import { complianceItems, listDocumentTypes, listExternalPeople } from '../lib/api'
import type { ExternalMembership } from '../lib/types'
import { useAsync } from '../lib/useAsync'

/** Documentos que debe tener al día la persona externa (y su empresa, si es responsable). */
export function PortalDocuments({ membership: m }: { membership: ExternalMembership }) {
  const items = useAsync(() => complianceItems(m.tenant.id), [m.tenant.id])
  const types = useAsync(() => listDocumentTypes(m.tenant.id), [m.tenant.id])
  const people = useAsync(() => listExternalPeople(m.tenant.id), [m.tenant.id])
  const mine = (items.data ?? []).filter((i) => i.company_id === m.company.id)
  const peopleNames = new Map((people.data ?? []).map((p) => [p.id, p.name]))

  const canUpload = (item: { scope: 'company' | 'person'; member_id: string | null }) => {
    if (m.role === 'ext_admin') return true
    if (m.role === 'ext_technician') return item.scope === 'person' && item.member_id === m.id
    return false
  }

  return (
    <section>
      <h2>Mis documentos</h2>
      <p className="muted">
        {m.tenant.name} necesita que estos documentos estén vigentes. Tendrás aviso antes de que venzan.
      </p>
      <ErrorNote message={items.error ?? types.error} />
      <ComplianceList
        tenantId={m.tenant.id}
        items={mine}
        types={types.data ?? []}
        people={peopleNames}
        canUpload={canUpload}
        autoApproved={false}
        onChanged={items.reload}
      />
    </section>
  )
}
