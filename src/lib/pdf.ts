import type { CsvValue } from './csv'

export interface PdfReportInput {
  title: string
  /** Nombre de la empresa que genera el reporte (opcional). */
  organization?: string
  headers: string[]
  rows: CsvValue[][]
  from?: string
  to?: string
  generatedAt?: Date
}

const REPLACEMENTS: Record<string, string> = {
  '\u2018': "'", '\u2019': "'", '\u201c': '"', '\u201d': '"', '\u2013': '-', '\u2014': '-', '\u2026': '...', '\u2192': '->', '\u2190': '<-', '\u2022': '*', '\u20ac': 'EUR', '\u00a0': ' ', '\u200b': '',
}

/** Las fuentes estándar de PDF cubren el español (Latin-1); lo demás se sustituye para no corromper el documento. */
export function pdfSafe(v: CsvValue): string {
  const text = v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'Sí' : 'No') : typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v)
  let out = ''
  for (const ch of text.normalize('NFC')) {
    const code = ch.codePointAt(0) ?? 0
    if (REPLACEMENTS[ch] !== undefined) out += REPLACEMENTS[ch]
    else if (code === 9 || code === 10 || code === 13) out += ' '
    else if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out += ch
    else out += '?'
  }
  return out
}

export function rangeLabel(from?: string, to?: string): string {
  if (from && to) return `Del ${from} al ${to}`
  if (from) return `Desde ${from}`
  if (to) return `Hasta ${to}`
  return 'Todas las fechas'
}

/** Genera el PDF (A4; horizontal si hay más de 6 columnas). Carga la librería solo cuando se pide. */
export async function buildReportPdf(input: PdfReportInput): Promise<Blob> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const landscape = input.headers.length > 6
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' })
  const margin = 40
  const generated = (input.generatedAt ?? new Date()).toISOString().slice(0, 16).replace('T', ' ')
  doc.setProperties({ title: pdfSafe(input.title), creator: 'QSS Communication' })
  doc.setFont('helvetica', 'bold')
  doc.setFontSize(16)
  doc.text(pdfSafe(input.title), margin, 46)
  doc.setFont('helvetica', 'normal')
  doc.setFontSize(9)
  doc.setTextColor(90)
  const meta = [input.organization ? pdfSafe(input.organization) : null, rangeLabel(input.from, input.to), `Generado: ${generated} UTC`, `${input.rows.length} fila(s)`]
  doc.text(meta.filter(Boolean).join('  ·  '), margin, 62)
  autoTable(doc, {
    startY: 76,
    head: [input.headers.map(pdfSafe)],
    body: input.rows.length ? input.rows.map((r) => r.map(pdfSafe)) : [[{ content: 'Sin datos para este reporte.', colSpan: input.headers.length, styles: { halign: 'center', textColor: 120 } }]],
    margin: { left: margin, right: margin, bottom: 40 },
    styles: { fontSize: 8, cellPadding: 4, overflow: 'linebreak' },
    headStyles: { fillColor: [30, 58, 138], textColor: 255 },
    alternateRowStyles: { fillColor: [244, 246, 250] },
    showHead: 'everyPage',
  })
  const pages = doc.getNumberOfPages()
  const w = doc.internal.pageSize.getWidth()
  const h = doc.internal.pageSize.getHeight()
  doc.setFontSize(8)
  doc.setTextColor(120)
  for (let i = 1; i <= pages; i++) {
    doc.setPage(i)
    doc.text(`Página ${i} de ${pages}`, w - margin, h - 20, { align: 'right' })
    doc.text('QSS Communication', margin, h - 20)
  }
  return doc.output('blob')
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
