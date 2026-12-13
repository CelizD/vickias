import { useState, type FormEvent } from 'react'
import { uploadDocument } from '../lib/api'
import { ErrorNote } from './Shell'

interface Props {
  tenantId: string
  companyId: string
  memberId: string | null
  typeId: string
  typeName: string
  requiresExpiry: boolean
  autoApproved: boolean
  onDone: () => void
  onCancel: () => void
}

export function UploadForm({ tenantId, companyId, memberId, typeId, typeName, requiresExpiry, autoApproved, onDone, onCancel }: Props) {
  const [file, setFile] = useState<File | null>(null)
  const [issuedOn, setIssuedOn] = useState('')
  const [expiresOn, setExpiresOn] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const today = new Date().toISOString().slice(0, 10)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      await uploadDocument({
        tenantId,
        companyId,
        memberId,
        typeId,
        file,
        issuedOn: issuedOn || null,
        expiresOn: expiresOn || null,
      })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo subir el documento.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card form" onSubmit={submit}>
      <strong>{typeName}</strong>
      <label>
        Archivo (PDF, JPG o PNG, hasta 10 MB)
        <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
      </label>
      <label>
        Fecha de emisión (opcional)
        <input type="date" value={issuedOn} max={today} onChange={(e) => setIssuedOn(e.target.value)} />
      </label>
      <label>
        Fecha de vencimiento {requiresExpiry ? '' : '(opcional)'}
        <input type="date" value={expiresOn} min={today} onChange={(e) => setExpiresOn(e.target.value)} required={requiresExpiry} />
      </label>
      {autoApproved ? <p className="muted">Como lo subes tú, quedará aprobado de inmediato.</p> : <p className="muted">Quedará en revisión hasta que la empresa lo apruebe.</p>}
      <ErrorNote message={error} />
      <div className="row">
        <button className="btn" disabled={busy || !file}>
          {busy ? 'Subiendo…' : 'Subir documento'}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  )
}
