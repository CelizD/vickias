import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as Array<[string, any]>, result: {} as Record<string, { data: unknown; error: { message: string } | null }> }))
vi.mock('../src/lib/supabase', () => ({
  supabase: { rpc: async (n: string, a: unknown) => { h.calls.push([n, a]); return h.result[n] ?? { data: null, error: null } } },
}))
import { decideInvoice, decideQuote, listInvoices, listQuotes, markInvoicePaid, submitInvoice, submitQuote, withdrawQuote, type InvoiceInput, type QuoteInput } from '../src/lib/api'

const q: QuoteInput = { title: 'Cambio de bomba', description: 'd', amount: '1,200.50', currency: 'mxn', validUntil: '' }
const inv: InvoiceInput = { number: 'F-1', amount: '500', currency: 'usd', issuedOn: '2026-12-01', dueOn: '', notes: '', poId: '', quoteId: '' }
beforeEach(() => { h.calls.length = 0; h.result = {} })

describe('cotizaciones (api)', () => {
  it('envía con monto numérico, moneda en mayúsculas y vigencia nula si va vacía', async () => {
    h.result.submit_quote = { data: 'q1', error: null }
    expect(await submitQuote('t1', 'c1', q)).toBe('q1')
    expect(h.calls[0][1]).toMatchObject({ p_tenant: 't1', p_company: 'c1', p_amount: 1200.5, p_currency: 'MXN', p_valid_until: null, p_work: null })
    await submitQuote('t1', 'c1', { ...q, validUntil: '2027-01-01' })
    expect(h.calls[1][1].p_valid_until).toBe('2027-01-01')
  })
  it('valida título, monto positivo y moneda sin llamar al servidor', async () => {
    await expect(submitQuote('t1', 'c1', { ...q, title: 'ab' })).rejects.toThrow(/título/)
    await expect(submitQuote('t1', 'c1', { ...q, amount: '' })).rejects.toThrow(/mayor que cero/)
    await expect(submitQuote('t1', 'c1', { ...q, amount: '0' })).rejects.toThrow(/mayor que cero/)
    await expect(submitQuote('t1', 'c1', { ...q, amount: '-5' })).rejects.toThrow(/monto/)
    await expect(submitQuote('t1', 'c1', { ...q, currency: 'peso' })).rejects.toThrow(/moneda/)
    expect(h.calls).toHaveLength(0)
  })
  it('retirar, decidir (rechazar exige motivo) y listar', async () => {
    await withdrawQuote('q1')
    expect(h.calls[0]).toEqual(['withdraw_quote', { p_quote: 'q1' }])
    await expect(decideQuote('q1', 'rejected', ' a ')).rejects.toThrow(/motivo/)
    expect(h.calls).toHaveLength(1)
    await decideQuote('q1', 'approved', '')
    expect(h.calls[1]).toEqual(['decide_quote', { p_quote: 'q1', p_decision: 'approved', p_note: '' }])
    await decideQuote('q1', 'rejected', 'Muy caro')
    h.result.list_quotes = { data: [{ id: 'q1', amount: '10.5' }], error: null }
    expect((await listQuotes('t1'))[0].amount).toBe(10.5)
  })
  it('propaga el error del servidor', async () => {
    h.result.submit_quote = { data: null, error: { message: 'Solo el responsable del proveedor puede enviar cotizaciones' } }
    await expect(submitQuote('t1', 'c1', q)).rejects.toThrow(/responsable/)
  })
})
describe('facturas (api)', () => {
  it('envía con orden y cotización nulas si no se eligen', async () => {
    await submitInvoice('t1', 'c1', inv)
    expect(h.calls[0][1]).toMatchObject({ p_po: null, p_quote: null, p_amount: 500, p_currency: 'USD', p_due_on: null, p_issued_on: '2026-12-01' })
    await submitInvoice('t1', 'c1', { ...inv, poId: 'o1', quoteId: 'q1', dueOn: '2026-12-31' })
    expect(h.calls[1][1]).toMatchObject({ p_po: 'o1', p_quote: 'q1', p_due_on: '2026-12-31' })
  })
  it('valida número, monto, moneda, emisión y vencimiento', async () => {
    await expect(submitInvoice('t1', 'c1', { ...inv, number: ' ' })).rejects.toThrow(/número/)
    await expect(submitInvoice('t1', 'c1', { ...inv, amount: '0' })).rejects.toThrow(/mayor que cero/)
    await expect(submitInvoice('t1', 'c1', { ...inv, currency: 'x' })).rejects.toThrow(/moneda/)
    await expect(submitInvoice('t1', 'c1', { ...inv, issuedOn: '' })).rejects.toThrow(/emisión/)
    await expect(submitInvoice('t1', 'c1', { ...inv, dueOn: '2026-11-30' })).rejects.toThrow(/vencimiento/)
    expect(h.calls).toHaveLength(0)
  })
  it('decidir, pagar y listar', async () => {
    await expect(decideInvoice('i1', 'rejected', '')).rejects.toThrow(/motivo/)
    await decideInvoice('i1', 'approved', '')
    await markInvoicePaid('i1')
    expect(h.calls.map((c) => c[0])).toEqual(['decide_invoice', 'mark_invoice_paid'])
    h.result.list_invoices = { data: [{ id: 'i1', amount: '7.25' }], error: null }
    expect((await listInvoices('t1'))[0].amount).toBe(7.25)
  })
})
