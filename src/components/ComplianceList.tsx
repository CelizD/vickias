import { useState } from 'react'
import { UploadForm } from './UploadForm'
import { describeExpiry, STATE_LABEL, STATE_TONE } from '../lib/documents'
import type { ComplianceItem, DocumentType } from '../lib/types'

interface Props {
  tenantId: string
  items: ComplianceItem[]
  types: DocumentType[]
  /** member_id → nombre */
  people: Map<string, string>
  /** ¿Puede subir este elemento quien mira? */
  canUpload: (item: ComplianceItem) => boolean
  autoApproved: boolean
  onChanged: () => void
}

/** Lista de documentos obligatorios con su estado y, si corresponde, el botón para subirlos. */
export function ComplianceList({ tenantId, items, types, people, canUpload, autoApproved, onChanged }: Props) {
  const [openKey, setOpenKey] = useState<string | null>(null)
  if (items.length === 0) return <p className="muted">No hay documentos obligatorios para mostrar.</p>

  return (
    <ul className="list">
      {items.map((it) => {
        const key = `${it.company_id}:${it.member_id ?? '-'}:${it.type_id}`
        const type = types.find((t) => t.id === it.type_id)
        const open = openKey === key
        return (
          <li key={key} className="stack">
            <div className="row between">
              <span>
                <strong>{it.type_name}</strong>
                {it.member_id && <span className="muted"> · {people.get(it.member_id) ?? 'Persona'}</span>}
                {it.expires_on && <span className="muted"> · {describeExpiry(it.expires_on)}</span>}
                {it.state === 'rejected' && it.review_note && <div className="error">Motivo: {it.review_note}</div>}
              </span>
              <span>
                <span className={`badge ${STATE_TONE[it.state]}`}>{STATE_LABEL[it.state]}</span>{' '}
                {canUpload(it) && type && (
                  <button className="btn ghost" onClick={() => setOpenKey(open ? null : key)}>
                    {open ? 'Cerrar' : it.state === 'valid' ? 'Renovar' : 'Subir'}
                  </button>
                )}
              </span>
            </div>
            {open && type && (
              <UploadForm
                tenantId={tenantId}
                companyId={it.company_id}
                memberId={it.member_id}
                typeId={it.type_id}
                typeName={it.type_name}
                requiresExpiry={type.requires_expiry}
                autoApproved={autoApproved}
                onCancel={() => setOpenKey(null)}
                onDone={() => {
                  setOpenKey(null)
                  onChanged()
                }}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}
