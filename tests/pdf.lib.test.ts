import { describe, expect, it } from 'vitest'
import { buildReportPdf, pdfSafe, rangeLabel } from '../src/lib/pdf'
import { safeFilename } from '../src/lib/csv'

const text = async (b: Blob) => Buffer.from(await b.arrayBuffer()).toString('latin1')
const pageCount = (s: string) => (s.match(/\/Type\s*\/Page\b(?!s)/g) ?? []).length
const base = { title: 'Incidentes y accidentes', headers: ['Fecha', 'Título'], rows: [['2026-12-01', 'Caída de escalera']] as Array<Array<string | number>>, generatedAt: new Date('2026-12-13T15:30:00Z') }

describe('pdfSafe', () => {
  it('conserva español y Latin-1', () => { expect(pdfSafe('Año Ñandú ¿Qué? café ü')).toBe('Año Ñandú ¿Qué? café ü') })
  it('el límite de Latin-1 es ÿ (U+00FF)', () => { expect(pdfSafe('ÿ')).toBe('ÿ'); expect(pdfSafe('Ā')).toBe('?') })
  it('convierte vacíos, números y booleanos', () => {
    expect(pdfSafe(null)).toBe(''); expect(pdfSafe(undefined)).toBe(''); expect(pdfSafe(0)).toBe('0'); expect(pdfSafe(12.5)).toBe('12.5')
    expect(pdfSafe(true)).toBe('Sí'); expect(pdfSafe(false)).toBe('No')
  })
  it('sustituye lo que la fuente no cubre', () => {
    expect(pdfSafe('a → b “x” – y… ‘z’')).toBe('a -> b "x" - y... \'z\'')
    expect(pdfSafe('日本 😀')).toBe('?? ?')
    expect(pdfSafe('a\tb\nc\rd')).toBe('a b c d')
    expect(pdfSafe('a​b')).toBe('ab')
  })
})
describe('rangeLabel', () => {
  it('describe el rango', () => {
    expect(rangeLabel('2026-01-01', '2026-02-01')).toBe('Del 2026-01-01 al 2026-02-01')
    expect(rangeLabel('2026-01-01', '')).toBe('Desde 2026-01-01')
    expect(rangeLabel('', '2026-02-01')).toBe('Hasta 2026-02-01')
    expect(rangeLabel()).toBe('Todas las fechas')
  })
})
describe('buildReportPdf', () => {
  it('genera un PDF válido con título, empresa, rango, fecha, encabezados y filas', async () => {
    const blob = await buildReportPdf({ ...base, organization: 'Empresa Demo', from: '2026-12-01', to: '2026-12-31' })
    expect(blob.type).toBe('application/pdf')
    const s = await text(blob)
    expect(s.startsWith('%PDF-')).toBe(true)
    expect(s).toContain('Incidentes y accidentes')
    expect(s).toContain('Empresa Demo')
    expect(s).toContain('Del 2026-12-01 al 2026-12-31')
    expect(s).toContain('Generado: 2026-12-13 15:30 UTC')
    expect(s).toContain('1 fila\\(s\\)')
    expect(s).toContain('Caída de escalera')
    expect(s).toContain('Fecha')
    expect(s).toContain('Página 1 de 1')
    expect(s).toContain('QSS Communication')
  })
  it('sin filas dice que no hay datos', async () => {
    const s = await text(await buildReportPdf({ ...base, rows: [] }))
    expect(s).toContain('Sin datos para este reporte.')
    expect(s).toContain('0 fila\\(s\\)')
  })
  it('usa hoja vertical hasta 6 columnas y horizontal con más', async () => {
    const six = await text(await buildReportPdf({ ...base, headers: ['a', 'b', 'c', 'd', 'e', 'f'], rows: [[1, 2, 3, 4, 5, 6]] }))
    const seven = await text(await buildReportPdf({ ...base, headers: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], rows: [[1, 2, 3, 4, 5, 6, 7]] }))
    expect(six).toMatch(/\/MediaBox \[0 0 595\.27\d* 841\.88\d*\]/)
    expect(seven).toMatch(/\/MediaBox \[0 0 841\.88\d* 595\.27\d*\]/)
  })
  it('reparte en varias páginas y numera todas', async () => {
    const rows = Array.from({ length: 120 }, (_, i) => [`2026-12-${String((i % 28) + 1).padStart(2, '0')}`, `Fila ${i}`])
    const s = await text(await buildReportPdf({ ...base, rows }))
    const n = pageCount(s)
    expect(n).toBeGreaterThan(1)
    expect(s).toContain(`Página 1 de ${n}`)
    expect(s).toContain(`Página ${n} de ${n}`)
    expect(s).toContain('Fila 119')
    expect((s.match(/\(Fecha\) Tj/g) ?? []).length).toBe(n) // el encabezado se repite en cada página
  })
  it('no rompe con caracteres fuera de Latin-1 ni valores nulos', async () => {
    const s = await text(await buildReportPdf({ ...base, rows: [['x', '日本 → ok'], [null as unknown as string, true as unknown as string]] }))
    expect(s).toContain('?? -> ok')
    expect(s).toContain('Sí')
  })
  it('sin empresa no imprime un hueco en el encabezado', async () => {
    const s = await text(await buildReportPdf(base))
    expect(s).toContain('(Todas las fechas')
    expect(s).not.toContain('  ·    ·')
  })
})
describe('safeFilename con extensión', () => {
  it('usa pdf cuando se pide y csv por omisión', () => {
    expect(safeFilename('Cumplimiento documental', '2026-12-13', 'pdf')).toBe('cumplimiento-documental-2026-12-13.pdf')
    expect(safeFilename('Cumplimiento documental', '2026-12-13')).toBe('cumplimiento-documental-2026-12-13.csv')
  })
})
