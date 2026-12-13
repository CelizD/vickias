import { useState } from 'react'
import { ErrorNote } from './Shell'
import { attachmentUrl, listAttachments, removeAttachment, uploadAttachment, type AttachmentEntity, type AttachmentRow } from '../lib/api'
import { formatBytes } from '../lib/documents'
import { useAsync } from '../lib/useAsync'

/** Archivos adjuntos de un registro, con descarga, carga y baja. Se abre a demanda para no pedir todo de golpe. */
export function Attachments({ tenantId, type, entityId, canAdd }: { tenantId: string; type: AttachmentEntity; entityId: string; canAdd: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button className="btn link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Ocultar archivos' : 'Archivos'}</button>
      {open && <AttachmentList tenantId={tenantId} type={type} entityId={entityId} canAdd={canAdd} />}
    </div>
  )
}

function AttachmentList({ tenantId, type, entityId, canAdd }: { tenantId: string; type: AttachmentEntity; entityId: string; canAdd: boolean }) {
  const files = useAsync(() => listAttachments(type, entityId), [type, entityId])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try { await fn(); files.reload() } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo completar la acción.') } finally { setBusy(false) }
  }
  const download = async (row: AttachmentRow) => {
    setBusy(true)
    setError(null)
    const tab = window.open('about:blank', '_blank')
    if (tab) tab.opener = null
    try {
      const url = await attachmentUrl(row)
      if (tab) tab.location.href = url
      else window.location.assign(url)
    } catch (e) {
      tab?.close()
      setError(e instanceof Error ? e.message : 'No se pudo abrir el archivo.')
    } finally {
      setBusy(false)
    }
  }
  const rows: AttachmentRow[] = files.data ?? []
  return (
    <div className="card">
      <ErrorNote message={files.error ?? error} />
      {files.loading && !files.data ? <p className="muted">Cargando…</p> : rows.length === 0 ? <p className="muted">Sin archivos.</p> : (
        <ul className="list">
          {rows.map((r) => (
            <li key={r.id}>
              <span>
                <button className="link" disabled={busy} onClick={() => download(r)}>{r.file_name}</button>{' '}
                <span className="muted">{formatBytes(r.size_bytes)} · {r.uploader || '—'} · {new Date(r.created_at).toLocaleDateString()}</span>
              </span>
              {r.can_remove && <button className="btn" disabled={busy} aria-label={`Quitar ${r.file_name}`} onClick={() => void run(() => removeAttachment(r))}>Quitar</button>}
            </li>
          ))}
        </ul>
      )}
      {canAdd && (
        <label>
          Agregar archivo (PDF, JPG, PNG o XML, hasta 10 MB)
          <input
            type="file"
            accept="application/pdf,image/jpeg,image/png,application/xml,text/xml,.xml"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void run(() => uploadAttachment(tenantId, type, entityId, f))
            }}
          />
        </label>
      )}
    </div>
  )
}
