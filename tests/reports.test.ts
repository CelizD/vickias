import { beforeEach, describe, expect, it, vi } from 'vitest'

const a = vi.hoisted(() => ({
  complianceSummary: vi.fn(), listCompanies: vi.fn(), listWorkRequests: vi.fn(), listIncidents: vi.fn(), listWorkRatings: vi.fn(),
  listContracts: vi.fn(), listPurchaseOrders: vi.fn(), listQuotes: vi.fn(), listInvoices: vi.fn(),
}))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))
import { REPORTS, filterByDate, hoursOnSite } from '../src/lib/reports'

const rep = (k: string) => REPORTS.find((r) => r.key === k)!
beforeEach(() => { Object.values(a).forEach((f) => f.mockReset()) })

describe('horas en sitio', () => {
  it('calcula con 2 decimales', () => {
    expect(hoursOnSite('2026-12-01T08:00:00Z', '2026-12-01T10:30:00Z')).toBe(2.5)
    expect(hoursOnSite('2026-12-01T08:00:00Z', '2026-12-01T08:20:00Z')).toBe(0.33)
    expect(hoursOnSite('2026-12-01T08:00:00Z', '2026-12-01T08:00:00Z')).toBe(0)
  })
  it('vacío si falta una marca o la salida es anterior', () => {
    expect(hoursOnSite(null, '2026-12-01T10:00:00Z')).toBeNull()
    expect(hoursOnSite('2026-12-01T10:00:00Z', null)).toBeNull()
    expect(hoursOnSite('2026-12-01T10:00:00Z', '2026-12-01T09:00:00Z')).toBeNull()
    expect(hoursOnSite('basura', '2026-12-01T09:00:00Z')).toBeNull()
  })
})
describe('filtro por fechas', () => {
  const rows = [['2026-11-30', 'a'], ['2026-12-01', 'b'], ['2026-12-15T10:00:00Z', 'c'], ['', 'd'], [null, 'e']]
  it('rango inclusivo en ambos extremos', () => {
    expect(filterByDate(rows, 0, '2026-12-01', '2026-12-15').map((r) => r[1])).toEqual(['b', 'c'])
  })
  it('solo desde o solo hasta', () => {
    expect(filterByDate(rows, 0, '2026-12-01', '').map((r) => r[1])).toEqual(['b', 'c'])
    expect(filterByDate(rows, 0, '', '2026-11-30').map((r) => r[1])).toEqual(['a'])
  })
  it('sin filtro o sin columna de fecha devuelve todo (incluidas filas sin fecha)', () => {
    expect(filterByDate(rows, 0, '', '')).toHaveLength(5)
    expect(filterByDate(rows, null, '2026-12-01', '2026-12-31')).toHaveLength(5)
  })
})
describe('definiciones de reportes', () => {
  it('claves únicas y cada fila tiene tantas columnas como encabezados', async () => {
    expect(new Set(REPORTS.map((r) => r.key)).size).toBe(REPORTS.length)
    a.complianceSummary.mockResolvedValue([{ company_id: 'c1', total: 5, ok: 3, expiring: 1, expired: 0, missing: 1, pending: 0, rejected: 0, compliant: false }])
    a.listCompanies.mockResolvedValue([{ id: 'c1', name: 'Acme' }])
    a.listWorkRequests.mockResolvedValue([{ created_at: '2026-12-01T00:00:00Z', title: 'Bomba', company_name: 'Acme', priority: 'high', status: 'completed', assignee_name: null, due_on: null, check_in_at: '2026-12-02T08:00:00Z', check_out_at: '2026-12-02T10:00:00Z' }])
    a.listIncidents.mockResolvedValue([{ occurred_at: '2026-12-03T10:00:00Z', title: '=cmd', kind: 'injury', severity: 'high', status: 'open', company_name: null, location: 'Nave', reporter: 'Ana' }])
    a.listWorkRatings.mockResolvedValue([{ created_at: '2026-12-04T00:00:00Z', title: 'Bomba', company_name: 'Acme', quality: 4, punctuality: 5, safety: 3, comment: 'ok' }])
    a.listContracts.mockResolvedValue([{ start_date: '2026-01-01', end_date: '2026-12-31', title: 'Mant', number: 'C1', company_name: 'Acme', status: 'terminated', amount: null, currency: 'MXN', orders: 1, ordered_total: 5 }])
    a.listPurchaseOrders.mockResolvedValue([{ issued_on: '2026-12-01', number: 'OC1', company_name: 'Acme', contract_title: null, description: '', amount: 5, currency: 'MXN', status: 'open' }])
    a.listQuotes.mockResolvedValue([{ created_at: '2026-12-01T00:00:00Z', title: 'Q', company_name: 'Acme', amount: 9, currency: 'MXN', valid_until: null, status: 'approved', decision_note: '' }])
    a.listInvoices.mockResolvedValue([{ issued_on: '2026-12-01', number: 'F1', company_name: 'Acme', po_number: null, amount: 9, currency: 'MXN', due_on: '2020-01-01', status: 'approved', paid_at: null }])
    for (const r of REPORTS) {
      const d = await r.load('t1')
      expect(d.rows.length, r.key).toBe(1)
      expect(d.rows[0].length, r.key).toBe(d.headers.length)
    }
  })
  it('trabajos: horas, etiquetas en español y asignado vacío', async () => {
    a.listWorkRequests.mockResolvedValue([{ created_at: '2026-12-01T00:00:00Z', title: 'Bomba', company_name: 'Acme', priority: 'high', status: 'completed', assignee_name: null, due_on: null, check_in_at: '2026-12-02T08:00:00Z', check_out_at: '2026-12-02T10:30:00Z' }])
    const d = await rep('trabajos').load('t1')
    expect(d.rows[0]).toEqual(['2026-12-01', 'Bomba', 'Acme', 'Alta', 'Completado', '', '', '2026-12-02T08:00:00Z', '2026-12-02T10:30:00Z', 2.5])
  })
  it('cumplimiento: nombre del proveedor y booleano', async () => {
    a.complianceSummary.mockResolvedValue([{ company_id: 'c1', total: 5, ok: 3, expiring: 1, expired: 0, missing: 1, pending: 0, rejected: 0, compliant: false }, { company_id: 'zz', total: 1, ok: 1, expiring: 0, expired: 0, missing: 0, pending: 0, rejected: 0, compliant: true }])
    a.listCompanies.mockResolvedValue([{ id: 'c1', name: 'Acme' }])
    const d = await rep('cumplimiento').load('t1')
    expect(d.rows).toEqual([['Acme', 5, 3, 1, 0, 1, 0, 0, false], ['', 1, 1, 0, 0, 0, 0, 0, true]])
    expect(d.dateColumn).toBeNull()
  })
  it('facturas: marca vencida solo si está aprobada y su fecha pasó', async () => {
    const base = { issued_on: '2026-12-01', number: 'F', company_name: 'A', po_number: null, amount: 1, currency: 'MXN', paid_at: null }
    a.listInvoices.mockResolvedValue([
      { ...base, number: 'F1', status: 'approved', due_on: '2020-01-01' },
      { ...base, number: 'F2', status: 'approved', due_on: '2999-01-01' },
      { ...base, number: 'F3', status: 'paid', due_on: '2020-01-01', paid_at: '2026-12-05T00:00:00Z' },
      { ...base, number: 'F4', status: 'approved', due_on: null },
    ])
    const d = await rep('facturas').load('t1')
    expect(d.rows.map((r) => [r[1], r[8]])).toEqual([['F1', true], ['F2', false], ['F3', false], ['F4', false]])
    expect(d.rows[2][9]).toBe('2026-12-05')
  })
  it('contratos: monto vacío queda vacío y el estado va en español', async () => {
    a.listContracts.mockResolvedValue([{ start_date: '2026-01-01', end_date: '2026-12-31', title: 'M', number: '', company_name: 'A', status: 'active', amount: null, currency: 'MXN', orders: 0, ordered_total: 0 }])
    const d = await rep('contratos').load('t1')
    expect(d.rows[0][5]).toBe('Activo')
    a.listContracts.mockResolvedValue([{ start_date: '2026-01-01', end_date: '2026-12-31', title: 'M', number: '', company_name: 'A', status: 'terminated', amount: 5, currency: 'MXN', orders: 0, ordered_total: 0 }])
    expect((await rep('contratos').load('t1')).rows[0][5]).toBe('Terminado')
    expect(d.rows[0][6]).toBeNull()
  })
})
