import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as Array<[string, any]>, result: {} as Record<string, { data: unknown; error: { message: string } | null }> }))
vi.mock('../src/lib/supabase', () => ({
  supabase: { rpc: async (n: string, a: unknown) => { h.calls.push([n, a]); return h.result[n] ?? { data: null, error: null } } },
}))
import { checkContract, createContract, createPurchaseOrder, listContracts, listPurchaseOrders, parseAmount, renewContract, setContractStatus, setPurchaseOrderStatus, type ContractInput, type ContractRow } from '../src/lib/api'

const ok: ContractInput = { companyId: 'c1', number: 'C-1', title: 'Mantenimiento', start: '2026-01-01', end: '2026-12-31', amount: '1,500.50', currency: 'mxn', notes: '' }
beforeEach(() => { h.calls.length = 0; h.result = {} })

describe('monto', () => {
  it('acepta vacío, enteros y 2 decimales con comas', () => {
    expect(parseAmount('')).toBeNull()
    expect(parseAmount(' 10 ')).toBe(10)
    expect(parseAmount('1,500.50')).toBe(1500.5)
  })
  it('rechaza negativos, texto y 3 decimales', () => {
    for (const t of ['-1', 'abc', '1.234', '1e5', '.5']) expect(() => parseAmount(t)).toThrow(/monto/)
  })
})
describe('contratos (api)', () => {
  it('valida título, proveedor, fechas, moneda y monto', () => {
    expect(checkContract(ok)).toBeNull()
    expect(checkContract({ ...ok, title: 'ab' })).toMatch(/título/)
    expect(checkContract({ ...ok, companyId: '' })).toMatch(/proveedor/)
    expect(checkContract({ ...ok, start: '' })).toMatch(/vigencia/)
    expect(checkContract({ ...ok, end: '2025-12-31' })).toMatch(/anterior/)
    expect(checkContract({ ...ok, currency: 'peso' })).toMatch(/moneda/)
    expect(checkContract({ ...ok, amount: 'x' })).toMatch(/monto/)
    expect(checkContract({ ...ok, end: ok.start })).toBeNull()
  })
  it('crea con moneda en mayúsculas y monto numérico; sin monto envía null', async () => {
    h.result.create_contract = { data: 'k1', error: null }
    expect(await createContract('t1', ok)).toBe('k1')
    expect(h.calls[0][1]).toMatchObject({ p_tenant: 't1', p_company: 'c1', p_amount: 1500.5, p_currency: 'MXN', p_end: '2026-12-31' })
    await createContract('t1', { ...ok, amount: '' })
    expect(h.calls[1][1].p_amount).toBeNull()
  })
  it('no llama al servidor si no valida; propaga errores del servidor', async () => {
    await expect(createContract('t1', { ...ok, title: '' })).rejects.toThrow(/título/)
    expect(h.calls).toHaveLength(0)
    h.result.create_contract = { data: null, error: { message: 'No tienes permiso para gestionar contratos' } }
    await expect(createContract('t1', ok)).rejects.toThrow(/permiso/)
  })
  it('renovar conserva los demás datos y solo cambia el fin; rechaza fin anterior al inicio', async () => {
    const c = { id: 'k1', number: 'C-1', title: 'M', start_date: '2026-01-01', end_date: '2026-06-30', amount: 100, notes: 'n' } as ContractRow
    await expect(renewContract(c, '2025-01-01')).rejects.toThrow(/anterior/)
    await expect(renewContract(c, '')).rejects.toThrow()
    expect(h.calls).toHaveLength(0)
    await renewContract(c, '2027-06-30')
    expect(h.calls[0]).toEqual(['update_contract', { p_contract: 'k1', p_number: 'C-1', p_title: 'M', p_start: '2026-01-01', p_end: '2027-06-30', p_amount: 100, p_notes: 'n' }])
  })
  it('estado y listado convierten números', async () => {
    await setContractStatus('k1', 'terminated')
    expect(h.calls[0]).toEqual(['set_contract_status', { p_contract: 'k1', p_status: 'terminated' }])
    h.result.list_contracts = { data: [{ id: 'k1', amount: '10.50', ordered_total: '3.25' }, { id: 'k2', amount: null, ordered_total: '0' }], error: null }
    const rows = await listContracts('t1')
    expect(rows.map((r) => [r.amount, r.ordered_total])).toEqual([[10.5, 3.25], [null, 0]])
  })
})
describe('órdenes de compra (api)', () => {
  const po = { companyId: 'c1', contractId: '', number: 'OC-1', description: '', amount: '200', currency: 'usd' }
  it('crea con contrato nulo si no se elige y moneda en mayúsculas', async () => {
    await createPurchaseOrder('t1', po)
    expect(h.calls[0][1]).toMatchObject({ p_contract: null, p_amount: 200, p_currency: 'USD', p_number: 'OC-1' })
    await createPurchaseOrder('t1', { ...po, contractId: 'k1' })
    expect(h.calls[1][1].p_contract).toBe('k1')
  })
  it('valida proveedor, número, monto obligatorio y moneda', async () => {
    await expect(createPurchaseOrder('t1', { ...po, companyId: '' })).rejects.toThrow(/proveedor/)
    await expect(createPurchaseOrder('t1', { ...po, number: ' ' })).rejects.toThrow(/número/)
    await expect(createPurchaseOrder('t1', { ...po, amount: '' })).rejects.toThrow(/monto/)
    await expect(createPurchaseOrder('t1', { ...po, currency: 'x' })).rejects.toThrow(/moneda/)
    expect(h.calls).toHaveLength(0)
  })
  it('estado y listado', async () => {
    await setPurchaseOrderStatus('o1', 'cancelled')
    expect(h.calls[0]).toEqual(['set_purchase_order_status', { p_order: 'o1', p_status: 'cancelled' }])
    h.result.list_purchase_orders = { data: [{ id: 'o1', amount: '5.5' }], error: null }
    expect((await listPurchaseOrders('t1'))[0].amount).toBe(5.5)
    expect(h.calls[1][1]).toEqual({ p_tenant: 't1', p_contract: null })
  })
})
