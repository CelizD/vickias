// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BillingDocsPanel } from '../src/components/BillingDocsPanel'
import { ContractsPanel } from '../src/components/ContractsPanel'
import { IncidentsPanel } from '../src/components/IncidentsPanel'

const a = vi.hoisted(() => ({
  listQuotes: vi.fn(), listInvoices: vi.fn(), listPurchaseOrders: vi.fn(), listContracts: vi.fn(), listIncidents: vi.fn(), incidentDetail: vi.fn(), listAttachments: vi.fn(),
}))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))

const quote = (o = {}) => ({ id: 'q1', company_id: 'c1', company_name: 'Acme', work_id: null, work_title: null, title: 'Cotización X', description: '', amount: 1000, currency: 'MXN', valid_until: null, status: 'submitted', decision_note: '', created_at: '2026-12-01T00:00:00Z', ...o })
const invoice = (o = {}) => ({ id: 'i1', company_id: 'c1', company_name: 'Acme', po_id: null, po_number: null, quote_id: null, quote_title: null, number: 'F-77', amount: 500, currency: 'MXN', issued_on: '2026-12-01', due_on: null, notes: '', status: 'submitted', decision_note: '', paid_at: null, created_at: '2026-12-01T00:00:00Z', ...o })
const contract = { id: 'k1', company_id: 'c1', company_name: 'Acme', number: 'CT-1', title: 'Contrato Y', start_date: '2026-01-01', end_date: '2027-01-01', amount: null, currency: 'MXN', status: 'active', days_left: 100, orders: 0, ordered_total: 0, notes: '' }
const order = { id: 'o1', company_id: 'c1', company_name: 'Acme', contract_id: null, contract_title: null, number: 'OC-3', description: '', amount: 500, currency: 'MXN', issued_on: '2026-12-01', status: 'open' }
const incident = { id: 'n1', title: 'Incidente Z', kind: 'injury', severity: 'high', status: 'open', location: '', occurred_at: '2026-12-01T10:00:00Z', company_id: 'c1', company_name: 'Acme', reporter: 'Ana', created_at: '2026-12-01T10:00:00Z' }

beforeEach(() => {
  a.listQuotes.mockResolvedValue([quote()]); a.listInvoices.mockResolvedValue([invoice()]); a.listPurchaseOrders.mockResolvedValue([order])
  a.listContracts.mockResolvedValue([contract]); a.listIncidents.mockResolvedValue([incident]); a.listAttachments.mockResolvedValue([])
  a.incidentDetail.mockResolvedValue({ ...incident, description: '', closed_at: null, work_title: null, updates: [] })
})
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

/** Abre "Archivos" dentro de la fila y dice si ofrece agregar. */
const canAddIn = async (li: HTMLElement) => {
  fireEvent.click(within(li).getByRole('button', { name: 'Archivos' }))
  await within(li).findByText('Sin archivos.')
  return within(li).queryByLabelText(/Agregar archivo/) !== null
}
const row = async (text: string) => (await screen.findByText(text)).closest('li') as HTMLElement

describe('adjuntos en los paneles', () => {
  it('contratos y órdenes: solo el personal que gestiona agrega', async () => {
    const { unmount } = render(<ContractsPanel tenantId="t1" canManage companies={[]} />)
    expect(await canAddIn(await row('Contrato Y'))).toBe(true)
    expect(await canAddIn(await row('OC-3'))).toBe(true)
    expect(a.listAttachments).toHaveBeenCalledWith('contract', 'k1')
    expect(a.listAttachments).toHaveBeenCalledWith('purchase_order', 'o1')
    unmount()
    render(<ContractsPanel tenantId="t1" canManage={false} companies={[]} />)
    expect(await canAddIn(await row('Contrato Y'))).toBe(false)
    expect(await canAddIn(await row('OC-3'))).toBe(false)
  })
  it('cotizaciones y facturas: el personal siempre; el responsable solo en lo suyo y en revisión', async () => {
    const { unmount } = render(<BillingDocsPanel tenantId="t1" canManage canSubmit={false} />)
    expect(await canAddIn(await row('Cotización X'))).toBe(true)
    expect(await canAddIn(await row('F-77'))).toBe(true)
    expect(a.listAttachments).toHaveBeenCalledWith('quote', 'q1')
    expect(a.listAttachments).toHaveBeenCalledWith('invoice', 'i1')
    unmount()
    const lead = render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit companyId="c1" />)
    expect(await canAddIn(await row('Cotización X'))).toBe(true)
    expect(await canAddIn(await row('F-77'))).toBe(true)
    lead.unmount()
    // ya decidida: no
    a.listQuotes.mockResolvedValue([quote({ status: 'approved' })]); a.listInvoices.mockResolvedValue([invoice({ status: 'paid' })])
    const decided = render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit companyId="c1" />)
    expect(await canAddIn(await row('Cotización X'))).toBe(false)
    expect(await canAddIn(await row('F-77'))).toBe(false)
    decided.unmount()
    // de otro proveedor: no
    a.listQuotes.mockResolvedValue([quote({ company_id: 'c2' })]); a.listInvoices.mockResolvedValue([invoice({ company_id: 'c2' })])
    render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit companyId="c1" />)
    expect(await canAddIn(await row('Cotización X'))).toBe(false)
    expect(await canAddIn(await row('F-77'))).toBe(false)
  })
  it('incidentes: agrega quien puede escribir, mientras no esté cerrado', async () => {
    const open = async (canWrite: boolean) => {
      render(<IncidentsPanel tenantId="t1" canManage={canWrite} canReport={canWrite} />)
      fireEvent.click(await screen.findByText('Incidente Z'))
      fireEvent.click(await screen.findByRole('button', { name: 'Archivos' }))
      await screen.findByText('Sin archivos.')
      const r = screen.queryByLabelText(/Agregar archivo/) !== null
      cleanup()
      return r
    }
    expect(await open(true)).toBe(true)
    expect(a.listAttachments).toHaveBeenCalledWith('incident', 'n1')
    expect(await open(false)).toBe(false)
    a.incidentDetail.mockResolvedValue({ ...incident, status: 'closed', description: '', closed_at: null, work_title: null, updates: [] })
    expect(await open(true)).toBe(false)
  })
})
