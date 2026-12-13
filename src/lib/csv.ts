export type CsvValue = string | number | boolean | null | undefined

/**
 * Una celda CSV. Texto que empieza con = + - @ (o tabulador/retorno) se prefija con «'» para que
 * Excel/Sheets no lo ejecute como fórmula (inyección de fórmulas). Los números no se tocan.
 */
export function csvCell(v: CsvValue): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : ''
  if (typeof v === 'boolean') return v ? 'Sí' : 'No'
  let s = v
  if (/^[\t\r\n ]*[=+\-@]|^[\t\r\n]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** CSV con BOM UTF-8 (para que Excel respete los acentos) y saltos CRLF. */
export function toCsv(headers: string[], rows: CsvValue[][]): string {
  const lines = [headers, ...rows].map((r) => r.map(csvCell).join(','))
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

/** Descarga el CSV en el navegador. */
export function downloadCsv(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Nombre de archivo seguro: sin acentos ni caracteres raros. */
export function safeFilename(base: string, date = new Date().toISOString().slice(0, 10), ext = 'csv'): string {
  const clean = base.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'reporte'
  return `${clean}-${date}.${ext}`
}
