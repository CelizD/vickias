import { useState } from 'react'
import { ErrorNote } from './Shell'
import { downloadCsv, safeFilename, toCsv } from '../lib/csv'
import { REPORTS, filterByDate } from '../lib/reports'

/** Reportes descargables en CSV, con filtro opcional por rango de fechas. */
export function ReportsPanel({ tenantId }: { tenantId: string }) {
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)

  async function run(key: string) {
    const def = REPORTS.find((r) => r.key === key)
    if (!def) return
    if (from && to && to < from) { setError('La fecha final no puede ser anterior a la inicial.'); return }
    setBusy(key)
    setError(null)
    setInfo(null)
    try {
      const data = await def.load(tenantId)
      const rows = filterByDate(data.rows, data.dateColumn, from, to)
      downloadCsv(safeFilename(def.label), toCsv(data.headers, rows))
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
      <p className="muted">Descarga la información en CSV para abrirla en Excel o Google Sheets. El rango de fechas aplica a los reportes que tienen fecha.</p>
      <label>Desde <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>{' '}
      <label>Hasta <input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      <ErrorNote message={error} />
      {info && <p role="status">{info}</p>}
      <ul className="list">
        {REPORTS.map((r) => (
          <li key={r.key}>
            <span><strong>{r.label}</strong><div className="muted">{r.description}</div></span>
            <button className="btn" disabled={busy !== null} onClick={() => void run(r.key)}>
              {busy === r.key ? 'Generando…' : 'Descargar CSV'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
