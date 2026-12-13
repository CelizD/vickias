// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BillingDocsPanel, isOverdue } from '../src/components/BillingDocsPanel'

const a = vi.hoisted(() => ({
  listQuotes: vi.fn(), listInvoices: vi.fn(), listPurchaseOrders: vi.fn(), submitQuote: vi.fn(), submitInvoice: vi.fn(),
  withdrawQuote: vi.fn(), decideQuote: vi.fn(), decideInvoice: vi.fn(), markInvoicePaid: vi.fn(),
}))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))

const quote = (o = {}) => ({ id: 'q1', company_id: 'c1', company_name: 'Acme', work_id: null, work_title: null, title: 'Cambio de bomba', description: '', amount: 1000, currency: 'MXN', valid_until: null, status: 'submitted', decision_note: '', created_at: '2026-12-01T00:00:00Z', ...o })
const invoice = (o = {}) => ({ id: 'i1', company_id: 'c1', company_name: 'Acme', po_id: null, po_number: null, quote_id: null, quote_title: null, number: 'F-77', amount: 500, currency: 'MXN', issued_on: '2026-12-01', due_on: null, notes: '', status: 'submitted', decision_note: '', paid_at: null, created_at: '2026-12-01T00:00:00Z', ...o })
const po = { id: 'o1', company_id: 'c1', company_name: 'Acme', contract_id: null, contract_title: null, number: 'OC-3', description: '', amount: 500, currency: 'USD', issued_on: '2026-12-01', status: 'open' }

beforeEach(() => { a.listQuotes.mockResolvedValue([quote()]); a.listInvoices.mockResolvedValue([invoice()]); a.listPurchaseOrders.mockResolvedValue([po]) })
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

describe('vencida', () => {
  it('solo una aprobada con vencimiento pasado', () => {
    expect(isOverdue({ status: 'approved', due_on: '2026-12-01' }, '2026-12-02')).toBe(true)
    expect(isOverdue({ status: 'approved', due_on: '2026-12-02' }, '2026-12-02')).toBe(false)
    expect(isOverdue({ status: 'paid', due_on: '2026-12-01' }, '2026-12-02')).toBe(false)
    expect(isOverdue({ status: 'approved', due_on: null }, '2026-12-02')).toBe(false)
  })
})
describe('personal que gestiona', () => {
  it('lista y aprueba una cotización con nota', async () => {
    a.decideQuote.mockResolvedValue(undefined)
    render(<BillingDocsPanel tenantId="t1" canManage canSubmit={false} />)
    const row = (await screen.findByText('Cambio de bomba')).closest('li') as HTMLElement
    fireEvent.change(within(row).getByLabelText('Nota o motivo'), { target: { value: 'Adelante' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Aprobar' }))
    await waitFor(() => expect(a.decideQuote).toHaveBeenCalledWith('q1', 'approved', 'Adelante'))
    await waitFor(() => expect(a.listQuotes).toHaveBeenCalledTimes(2))
  })
  it('rechazar sin motivo muestra el error del servidor y no recarga', async () => {
    a.decideInvoice.mockRejectedValue(new Error('Para rechazar escribe el motivo.'))
    render(<BillingDocsPanel tenantId="t1" canManage canSubmit={false} />)
    const row = (await screen.findByText('F-77')).closest('li') as HTMLElement
    fireEvent.click(within(row).getByRole('button', { name: 'Rechazar' }))
    expect(await screen.findByText('Para rechazar escribe el motivo.')).toBeTruthy()
    expect(a.listInvoices).toHaveBeenCalledTimes(1)
  })
  it('una factura aprobada se marca pagada y muestra «Vencida» si pasó su fecha', async () => {
    a.listInvoices.mockResolvedValue([invoice({ status: 'approved', due_on: '2020-01-01' })])
    a.markInvoicePaid.mockResolvedValue(undefined)
    render(<BillingDocsPanel tenantId="t1" canManage canSubmit={false} />)
    expect(await screen.findByText('Vencida')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Marcar pagada' }))
    await waitFor(() => expect(a.markInvoicePaid).toHaveBeenCalledWith('i1'))
  })
  it('lo ya resuelto no ofrece acciones; sin permisos tampoco', async () => {
    a.listQuotes.mockResolvedValue([quote({ status: 'approved' })])
    a.listInvoices.mockResolvedValue([invoice({ status: 'paid' })])
    render(<BillingDocsPanel tenantId="t1" canManage canSubmit={false} />)
    await screen.findByText('F-77')
    for (const n of ['Aprobar', 'Rechazar', 'Marcar pagada', 'Retirar']) expect(screen.queryByRole('button', { name: n })).toBeNull()
    cleanup()
    a.listQuotes.mockResolvedValue([quote()]); a.listInvoices.mockResolvedValue([invoice()])
    render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit={false} />)
    await screen.findByText('F-77')
    for (const n of ['Aprobar', 'Rechazar', 'Nueva cotización', 'Nueva factura']) expect(screen.queryByRole('button', { name: n })).toBeNull()
  })
})
describe('responsable del proveedor', () => {
  it('sin permiso de envío no hay botones aunque se conozca el proveedor', async () => {
    render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit={false} companyId="c1" />)
    await screen.findByText('F-77')
    expect(screen.queryByRole('button', { name: 'Nueva cotización' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Nueva factura' })).toBeNull()
  })
  it('envía una cotización', async () => {
    a.submitQuote.mockResolvedValue('q2')
    render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit companyId="c1" />)
    await screen.findByText('Cambio de bomba')
    fireEvent.click(screen.getByRole('button', { name: 'Nueva cotización' }))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Pintura' } })
    fireEvent.change(screen.getByLabelText('Monto'), { target: { value: '99' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar cotización' }))
    await waitFor(() => expect(a.submitQuote).toHaveBeenCalledWith('t1', 'c1', expect.objectContaining({ title: 'Pintura', amount: '99', currency: 'MXN' })))
    await waitFor(() => expect(a.listQuotes).toHaveBeenCalledTimes(2))
  })
  it('la factura ofrece solo órdenes no canceladas y cotizaciones aprobadas de su proveedor, y toma su moneda', async () => {
    a.listPurchaseOrders.mockResolvedValue([po, { ...po, id: 'o2', number: 'OC-X', status: 'cancelled' }, { ...po, id: 'o3', number: 'OC-Y', company_id: 'c2' }])
    a.listQuotes.mockResolvedValue([quote({ status: 'approved', currency: 'EUR', title: 'Cotiz buena' }), quote({ id: 'q9', title: 'Pendiente' }), quote({ id: 'q8', status: 'approved', company_id: 'c2', title: 'Ajena' })])
    a.submitInvoice.mockResolvedValue('i2')
    render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit companyId="c1" />)
    await screen.findByText('Cotiz buena')
    fireEvent.click(screen.getByRole('button', { name: 'Nueva factura' }))
    const poSel = screen.getByLabelText('Orden de compra (opcional)') as HTMLSelectElement
    expect(within(poSel).queryByText('OC-X')).toBeNull()
    expect(within(poSel).queryByText('OC-Y')).toBeNull()
    const qSel = screen.getByLabelText('Cotización aprobada (opcional)') as HTMLSelectElement
    expect(within(qSel).queryByText('Pendiente')).toBeNull()
    expect(within(qSel).queryByText('Ajena')).toBeNull()
    fireEvent.change(poSel, { target: { value: 'o1' } })
    expect((screen.getByLabelText('Moneda') as HTMLInputElement).value).toBe('USD')
    fireEvent.change(qSel, { target: { value: 'q1' } })
    expect((screen.getByLabelText('Moneda') as HTMLInputElement).value).toBe('EUR')
    fireEvent.change(screen.getByLabelText('Número de factura'), { target: { value: 'F-100' } })
    fireEvent.change(screen.getByLabelText('Monto'), { target: { value: '10' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar factura' }))
    await waitFor(() => expect(a.submitInvoice).toHaveBeenCalledWith('t1', 'c1', expect.objectContaining({ poId: 'o1', quoteId: 'q1', number: 'F-100', currency: 'EUR' })))
  })
  it('retira solo sus cotizaciones enviadas', async () => {
    a.listQuotes.mockResolvedValue([quote(), quote({ id: 'q2', company_id: 'c2', title: 'De otro' })])
    a.withdrawQuote.mockResolvedValue(undefined)
    render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit companyId="c1" />)
    await screen.findByText('De otro')
    expect(screen.getAllByRole('button', { name: 'Retirar' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Retirar' }))
    await waitFor(() => expect(a.withdrawQuote).toHaveBeenCalledWith('q1'))
  })
  it('muestra el error al enviar y mantiene el formulario', async () => {
    a.submitInvoice.mockRejectedValue(new Error('Ya enviaste una factura con ese número'))
    render(<BillingDocsPanel tenantId="t1" canManage={false} canSubmit companyId="c1" />)
    await screen.findByText('F-77')
    fireEvent.click(screen.getByRole('button', { name: 'Nueva factura' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar factura' }))
    expect(await screen.findByText('Ya enviaste una factura con ese número')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Enviar factura' })).toBeTruthy()
  })
})
