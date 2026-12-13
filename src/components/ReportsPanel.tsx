import { useState } from 'react'
import { ErrorNote } from './Shell'
import { downloadCsv, safeFilename, toCsv } from '../lib/csv'
import { buildReportPdf, downloadBlob } from '../lib/pdf'
import { REPORTS, filterByDate } from '../lib/reports'

/** Reportes descargables en CSV o PDF, con filtro opcional por rango de fechas. */
export function ReportsPanel({ tenantId, tenantName }: { tenantId: string; tenantName?: string }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState<string | null>(null) // `${clave}:${formato}`
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  async function run(key: string, format: 'csv' | 'pdf') {
    const def = REPORTS.find((r) => r.key === key)
    if (!def) return
    if (from && to && to < from) { setError('La fecha final no puede ser anterior a la inicial.'); return }
    setBusy(`${key}:${format}`)
    setError(null)
    setInfo(null)
    try {
      const data = await def.load(tenantId)
      const rows = filterByDate(data.rows, data.dateColumn, from, to)
      if (format === 'pdf') {
        const blob = await buildReportPdf({ title: def.label, organization: tenantName, headers: data.headers, rows, from, to })
        downloadBlob(safeFilename(def.label, undefined, 'pdf'), blob)
      } else {
        downloadCsv(safeFilename(def.label), toCsv(data.headers, rows))
      }
      setInfo(`${def.label}: ${rows.length} fila(s) descargadas.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo generar el reporte.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section>
      <h2>Reportes</h2>
      <p className="muted lead">Descarga la información en CSV (para Excel o Google Sheets) o en PDF (para imprimir o enviar). El rango de fechas aplica a los reportes que tienen fecha.</p>
      <div className="card range">
        <label>Desde <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label>Hasta <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      <ErrorNote message={error} />
      {info && <p role="status">{info}</p>}
      <ul className="list">
        {REPORTS.map((r) => (
          <li key={r.key} className="report-item">
            <span><strong>{r.label}</strong><div className="muted">{r.description}</div></span>
            <span className="actions">
              <button className="btn" disabled={busy !== null} onClick={() => void run(r.key, 'csv')}>
                {busy === `${r.key}:csv` ? 'Generando…' : 'Descargar CSV'}
              </button>{' '}
              <button className="btn" disabled={busy !== null} onClick={() => void run(r.key, 'pdf')}>
                {busy === `${r.key}:pdf` ? 'Generando…' : 'Descargar PDF'}
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}
