// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContractsPanel, validityLabel } from '../src/components/ContractsPanel'

const a = vi.hoisted(() => ({
  listContracts: vi.fn(), listPurchaseOrders: vi.fn(), createContract: vi.fn(), createPurchaseOrder: vi.fn(),
  renewContract: vi.fn(), setContractStatus: vi.fn(), setPurchaseOrderStatus: vi.fn(),
}))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))

const contract = { id: 'k1', company_id: 'c1', company_name: 'Acme', number: 'C-1', title: 'Mantenimiento anual', start_date: '2026-01-01', end_date: '2026-12-31', amount: 1000, currency: 'MXN', notes: '', status: 'active', days_left: 12, orders: 1, ordered_total: 300 }
const order = { id: 'o1', company_id: 'c1', company_name: 'Acme', contract_id: 'k1', contract_title: 'Mantenimiento anual', number: 'OC-7', description: 'Bomba', amount: 300, currency: 'MXN', issued_on: '2026-12-01', status: 'open' }
const companies = [{ id: 'c1', name: 'Acme' }]

beforeEach(() => { a.listContracts.mockResolvedValue([contract]); a.listPurchaseOrders.mockResolvedValue([order]) })
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

describe('vigencia', () => {
  it('textos', () => {
    expect(validityLabel({ days_left: 0, status: 'active' })).toBe('Vence hoy')
    expect(validityLabel({ days_left: 1, status: 'active' })).toBe('Vence en 1 día')
    expect(validityLabel({ days_left: 12, status: 'active' })).toBe('Vence en 12 días')
    expect(validityLabel({ days_left: -1, status: 'active' })).toBe('Venció hace 1 día')
    expect(validityLabel({ days_left: -5, status: 'active' })).toBe('Venció hace 5 días')
    expect(validityLabel({ days_left: -5, status: 'terminated' })).toBe('Terminado')
  })
})
describe('contratos (UI)', () => {
  it('muestra contratos y órdenes con su vigencia y montos', async () => {
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    expect(await screen.findByText('Mantenimiento anual')).toBeTruthy()
    expect(screen.getByText('Vence en 12 días')).toBeTruthy()
    expect(screen.getByText('OC-7')).toBeTruthy()
    expect(screen.getByText('Abierta')).toBeTruthy()
  })
  it('solo lectura: sin botones de gestión', async () => {
    render(<ContractsPanel tenantId="t1" canManage={false} companies={companies} />)
    await screen.findByText('Mantenimiento anual')
    for (const n of ['Nuevo contrato', 'Nueva orden de compra', 'Renovar', 'Terminar', 'Marcar cumplida', 'Cancelar']) expect(screen.queryByRole('button', { name: n })).toBeNull()
  })
  it('crea un contrato y recarga', async () => {
    a.createContract.mockResolvedValue('k2')
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('Mantenimiento anual')
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo contrato' }))
    fireEvent.change(screen.getByLabelText('Proveedor'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Limpieza' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contrato' }))
    await waitFor(() => expect(a.createContract).toHaveBeenCalledWith('t1', expect.objectContaining({ companyId: 'c1', title: 'Limpieza', currency: 'MXN' })))
    await waitFor(() => expect(a.listContracts).toHaveBeenCalledTimes(2))
  })
  it('muestra el error al crear y no recarga', async () => {
    a.createContract.mockRejectedValue(new Error('Elige el proveedor.'))
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('Mantenimiento anual')
    fireEvent.click(screen.getByRole('button', { name: 'Nuevo contrato' }))
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contrato' }))
    expect(await screen.findByText('Elige el proveedor.')).toBeTruthy()
    expect(a.listContracts).toHaveBeenCalledTimes(1)
  })
  it('renueva con la nueva fecha de fin', async () => {
    a.renewContract.mockResolvedValue(undefined)
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('Mantenimiento anual')
    fireEvent.click(screen.getByRole('button', { name: 'Renovar' }))
    fireEvent.change(screen.getByLabelText('Nuevo fin'), { target: { value: '2027-12-31' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar renovación' }))
    await waitFor(() => expect(a.renewContract).toHaveBeenCalledWith(expect.objectContaining({ id: 'k1' }), '2027-12-31'))
  })
  it('termina y reactiva', async () => {
    a.setContractStatus.mockResolvedValue(undefined)
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('Mantenimiento anual')
    fireEvent.click(screen.getByRole('button', { name: 'Terminar' }))
    await waitFor(() => expect(a.setContractStatus).toHaveBeenCalledWith('k1', 'terminated'))
    cleanup()
    a.listContracts.mockResolvedValue([{ ...contract, status: 'terminated' }])
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('Mantenimiento anual')
    expect(screen.queryByRole('button', { name: 'Renovar' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Reactivar' }))
    await waitFor(() => expect(a.setContractStatus).toHaveBeenLastCalledWith('k1', 'active'))
  })
  it('la orden de compra solo ofrece contratos activos del proveedor elegido y toma su moneda', async () => {
    a.listContracts.mockResolvedValue([{ ...contract, currency: 'USD' }, { ...contract, id: 'k3', title: 'Otro', company_id: 'c2' }, { ...contract, id: 'k4', title: 'Viejo', status: 'terminated' }])
    a.createPurchaseOrder.mockResolvedValue('o2')
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('OC-7')
    fireEvent.click(screen.getByRole('button', { name: 'Nueva orden de compra' }))
    fireEvent.change(screen.getByLabelText('Proveedor'), { target: { value: 'c1' } })
    const sel = screen.getByLabelText('Contrato (opcional)') as HTMLSelectElement
    expect(within(sel).queryByText('Otro')).toBeNull()
    expect(within(sel).queryByText('Viejo')).toBeNull()
    fireEvent.change(sel, { target: { value: 'k1' } })
    expect((screen.getByLabelText('Moneda') as HTMLInputElement).value).toBe('USD')
    fireEvent.change(screen.getByLabelText('Número de orden'), { target: { value: 'OC-9' } })
    fireEvent.change(screen.getByLabelText('Monto'), { target: { value: '50' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar orden' }))
    await waitFor(() => expect(a.createPurchaseOrder).toHaveBeenCalledWith('t1', expect.objectContaining({ contractId: 'k1', currency: 'USD', number: 'OC-9', amount: '50' })))
  })
  it('cumple y cancela órdenes abiertas; una cerrada no ofrece acciones', async () => {
    a.setPurchaseOrderStatus.mockResolvedValue(undefined)
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('OC-7')
    fireEvent.click(screen.getByRole('button', { name: 'Marcar cumplida' }))
    await waitFor(() => expect(a.setPurchaseOrderStatus).toHaveBeenCalledWith('o1', 'fulfilled'))
    cleanup()
    a.listPurchaseOrders.mockResolvedValue([{ ...order, status: 'fulfilled' }])
    render(<ContractsPanel tenantId="t1" canManage companies={companies} />)
    await screen.findByText('Cumplida')
    expect(screen.queryByRole('button', { name: 'Cancelar' })).toBeNull()
  })
})
