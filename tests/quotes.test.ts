import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'extviewer' | 'otroLead' | 'otro'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, otroProv: string, beta: string, wAcme: string, wOtro: string, poAcme: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null) => asUser(db, w ? u[w] : null)
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const quote = async (who: Who, o: Partial<{ tenant: string; company: string; work: string | null; title: string; desc: string; amount: number | null; cur: string; until: string | null }> = {}) => {
  await as(who)
  return (await q<{ id: string }>(`SELECT public.submit_quote($1,$2,$3,$4,$5,$6,$7,$8::date) AS id`, [
    o.tenant ?? tA, o.company ?? acme, o.work === undefined ? null : o.work, o.title ?? 'Cambio de bomba', o.desc ?? '',
    o.amount === undefined ? 1000 : o.amount, o.cur ?? 'MXN', o.until === undefined ? null : o.until,
  ]))[0].id
}
const invoice = async (who: Who, o: Partial<{ tenant: string; company: string; po: string | null; quote: string | null; number: string; amount: number | null; cur: string; issued: string; due: string | null; notes: string }> = {}) => {
  await as(who)
  return (await q<{ id: string }>(`SELECT public.submit_invoice($1,$2,$3,$4,$5,$6,$7,$8::date,$9::date,$10) AS id`, [
    o.tenant ?? tA, o.company ?? acme, o.po === undefined ? null : o.po, o.quote === undefined ? null : o.quote, o.number ?? 'F-1',
    o.amount === undefined ? 500 : o.amount, o.cur ?? 'MXN', o.issued ?? day(0), o.due === undefined ? null : o.due, o.notes ?? '',
  ]))[0].id
}
const quotes = async (who: Who, tenant = tA) => { await as(who); return (await q<{ id: string }>(`SELECT id FROM public.list_quotes($1)`, [tenant])).map((r) => r.id) }
const invoices = async (who: Who, tenant = tA) => { await as(who); return (await q<{ id: string }>(`SELECT id FROM public.list_invoices($1)`, [tenant])).map((r) => r.id) }
const inbox = async (user: string) => { await asSuperuser(db); return (await q<{ title: string }>(`SELECT title FROM public.notifications WHERE user_id = $1 ORDER BY created_at, title`, [user])).map((r) => r.title) }
const wipe = async () => { await asSuperuser(db); await q(`DELETE FROM public.invoices`); await q(`DELETE FROM public.quotes`); await q(`DELETE FROM public.notifications`) }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'pedro', 'tecnico', 'extviewer', 'otroLead', 'otro'] as const) u[n] = await createUser(db, n)
  await as('ana')
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('otro')
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'coordinator'), ($1,$3,'viewer')`, [tA, u.coord, u.viewer])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  otroProv = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Otro prov') RETURNING id`, [tA]))[0].id
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Beta') RETURNING id`, [tB]))[0].id
  const mem = (c: string, user: string, role: string) => q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,$4)`, [tA, c, user, role])
  await mem(acme, u.pedro, 'ext_admin'); await mem(acme, u.tecnico, 'ext_technician'); await mem(acme, u.extviewer, 'ext_viewer'); await mem(otroProv, u.otroLead, 'ext_admin')
  wAcme = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1,$2,'Trabajo Acme') RETURNING id`, [tA, acme]))[0].id
  wOtro = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1,$2,'Trabajo Otro') RETURNING id`, [tA, otroProv]))[0].id
  poAcme = (await q<{ id: string }>(`INSERT INTO public.purchase_orders (tenant_id, external_company_id, number, amount) VALUES ($1,$2,'OC-1',500) RETURNING id`, [tA, acme]))[0].id
})
afterAll(async () => { await db.close() })

describe('cotizaciones: enviar', () => {
  it('solo el responsable del proveedor, por su propio proveedor', async () => {
    await quote('pedro')
    for (const who of ['tecnico', 'extviewer', 'ana', 'coord', 'viewer', 'otro'] as const) await expect(quote(who)).rejects.toThrow('responsable')
    await expect(quote('pedro', { company: otroProv })).rejects.toThrow('responsable')
    await expect(quote('otroLead', { company: beta, tenant: tB })).rejects.toThrow('responsable')
    await expect(quote('pedro', { tenant: tB })).rejects.toThrow('responsable') // su proveedor no pertenece a ese tenant
    await expect(as(null).then(() => q(`SELECT public.submit_quote($1,$2,NULL,'Algo','',1,'MXN',NULL)`, [tA, acme]))).rejects.toThrow()
  })
  it('un proveedor suspendido no puede enviar', async () => {
    await asSuperuser(db)
    await q(`UPDATE public.external_companies SET status = 'suspended' WHERE id = $1`, [acme])
    await expect(quote('pedro')).rejects.toThrow('responsable')
    await asSuperuser(db)
    await q(`UPDATE public.external_companies SET status = 'active' WHERE id = $1`, [acme])
  })
  it('valida trabajo, título, monto, moneda, descripción y vigencia', async () => {
    await expect(quote('pedro', { work: wOtro })).rejects.toThrow('Trabajo inválido')
    await quote('pedro', { work: wAcme })
    await expect(quote('pedro', { title: 'ab' })).rejects.toThrow('entre 3 y 160')
    await expect(quote('pedro', { amount: 0 })).rejects.toThrow('Monto')
    await expect(quote('pedro', { amount: null })).rejects.toThrow('Monto')
    await expect(quote('pedro', { cur: 'x' })).rejects.toThrow('Moneda')
    await expect(quote('pedro', { desc: 'x'.repeat(4001) })).rejects.toThrow('4000')
    await expect(quote('pedro', { until: day(-1) })).rejects.toThrow('vigencia')
    await quote('pedro', { until: day(0) })
  })
  it('avisa a admin y coordinador, no a lectores ni al proveedor', async () => {
    await wipe()
    await quote('pedro', { title: 'Mantenimiento' })
    expect(await inbox(u.ana)).toEqual(['Nueva cotización: Mantenimiento'])
    expect(await inbox(u.coord)).toEqual(['Nueva cotización: Mantenimiento'])
    for (const who of ['viewer', 'pedro', 'tecnico', 'otroLead'] as const) expect(await inbox(u[who])).toEqual([])
  })
})

describe('cotizaciones: resolver y ver', () => {
  it('aprobar o rechazar solo admin/coordinador; rechazar pide motivo; solo una vez; avisa al responsable', async () => {
    await wipe()
    const id = await quote('pedro', { title: 'Bomba' })
    for (const who of ['viewer', 'pedro', 'tecnico', 'otro'] as const) { await as(who); await expect(q(`SELECT public.decide_quote($1,'approved','')`, [id])).rejects.toThrow('permiso') }
    await as('coord')
    await expect(q(`SELECT public.decide_quote($1,'quizas','')`, [id])).rejects.toThrow('inválida')
    await expect(q(`SELECT public.decide_quote($1,'rejected','  ')`, [id])).rejects.toThrow('motivo')
    await q(`SELECT public.decide_quote($1,'approved','Adelante')`, [id])
    await expect(q(`SELECT public.decide_quote($1,'rejected','Muy caro')`, [id])).rejects.toThrow('ya fue resuelta')
    expect(await inbox(u.pedro)).toEqual(['Cotización aprobada: Bomba'])
    for (const who of ['tecnico', 'extviewer', 'otroLead'] as const) expect(await inbox(u[who])).toEqual([])
    const id2 = await quote('pedro', { title: 'Otra' })
    await as('ana')
    await q(`SELECT public.decide_quote($1,'rejected','Muy caro')`, [id2])
    expect(await inbox(u.pedro)).toContain('Cotización rechazada: Otra')
    await asSuperuser(db)
    expect((await q(`SELECT status, decision_note FROM public.quotes WHERE id=$1`, [id2]))[0]).toEqual({ status: 'rejected', decision_note: 'Muy caro' })
  })
  it('retirar: solo el responsable de ese proveedor y solo si sigue enviada', async () => {
    await wipe()
    const id = await quote('pedro')
    for (const who of ['otroLead', 'tecnico', 'ana'] as const) { await as(who); await expect(q(`SELECT public.withdraw_quote($1)`, [id])).rejects.toThrow('responsable') }
    await as('pedro')
    await q(`SELECT public.withdraw_quote($1)`, [id])
    await expect(q(`SELECT public.withdraw_quote($1)`, [id])).rejects.toThrow('ya fue resuelta')
    await as('ana')
    await expect(q(`SELECT public.decide_quote($1,'approved','')`, [id])).rejects.toThrow('ya fue resuelta')
    const id2 = await quote('pedro')
    await as('ana')
    await q(`SELECT public.decide_quote($1,'approved','')`, [id2])
    await as('pedro')
    await expect(q(`SELECT public.withdraw_quote($1)`, [id2])).rejects.toThrow('ya fue resuelta')
  })
  it('visibilidad: personal todo; responsable lo suyo; técnico y externos nada; otra empresa nada', async () => {
    await wipe()
    const a = await quote('pedro')
    const b = await quote('otroLead', { company: otroProv })
    expect((await quotes('ana')).sort()).toEqual([a, b].sort())
    expect((await quotes('viewer')).sort()).toEqual([a, b].sort())
    expect(await quotes('pedro')).toEqual([a])
    expect(await quotes('otroLead')).toEqual([b])
    for (const who of ['tecnico', 'extviewer', 'otro'] as const) expect(await quotes(who)).toEqual([])
    expect(await quotes('ana', tB)).toEqual([])
    await as('ana')
    expect((await q(`SELECT id FROM public.list_quotes($1,'approved')`, [tA]))).toEqual([])
  })
})

describe('facturas', () => {
  it('solo el responsable del proveedor envía; el número es único por proveedor', async () => {
    await wipe()
    await invoice('pedro')
    for (const who of ['tecnico', 'extviewer', 'ana', 'viewer', 'otro'] as const) await expect(invoice(who)).rejects.toThrow('responsable')
    await expect(invoice('pedro', { company: otroProv })).rejects.toThrow('responsable')
    await expect(invoice('pedro')).rejects.toThrow('Ya enviaste')
    await invoice('otroLead', { company: otroProv }) // mismo número en otro proveedor: permitido
    expect(await inbox(u.ana)).toContain('Nueva factura: F-1')
    expect(await inbox(u.viewer)).toEqual([])
  })
  it('valida número, monto, moneda, fechas y notas', async () => {
    await wipe()
    await expect(invoice('pedro', { number: ' ' })).rejects.toThrow('número')
    await expect(invoice('pedro', { amount: 0 })).rejects.toThrow('Monto')
    await expect(invoice('pedro', { amount: null })).rejects.toThrow('Monto')
    await expect(invoice('pedro', { cur: 'x' })).rejects.toThrow('Moneda')
    await expect(invoice('pedro', { issued: day(5) })).rejects.toThrow('futura')
    await expect(invoice('pedro', { issued: day(0), due: day(-1) })).rejects.toThrow('vencimiento')
    await invoice('pedro', { issued: day(0), due: day(0), number: 'F-2' })
    await expect(invoice('pedro', { number: 'F-3', notes: 'x'.repeat(2001) })).rejects.toThrow('2000')
  })
  it('orden de compra: del mismo proveedor, no cancelada, misma moneda', async () => {
    await wipe()
    await expect(invoice('otroLead', { company: otroProv, po: poAcme })).rejects.toThrow('Orden de compra inválida')
    await expect(invoice('pedro', { po: poAcme, cur: 'USD' })).rejects.toThrow('moneda')
    await invoice('pedro', { po: poAcme })
    await asSuperuser(db)
    await q(`UPDATE public.purchase_orders SET status = 'cancelled' WHERE id = $1`, [poAcme])
    await expect(invoice('pedro', { po: poAcme, number: 'F-9' })).rejects.toThrow('cancelada')
    await asSuperuser(db)
    await q(`UPDATE public.purchase_orders SET status = 'open' WHERE id = $1`, [poAcme])
  })
  it('cotización: del mismo proveedor, aprobada y de la misma moneda', async () => {
    await wipe()
    const k = await quote('pedro', { cur: 'USD' })
    await expect(invoice('pedro', { quote: k, cur: 'USD' })).rejects.toThrow('no está aprobada')
    await as('ana'); await q(`SELECT public.decide_quote($1,'approved','')`, [k])
    await expect(invoice('pedro', { quote: k, cur: 'MXN' })).rejects.toThrow('moneda')
    await expect(invoice('otroLead', { company: otroProv, quote: k, cur: 'USD' })).rejects.toThrow('Cotización inválida')
    await invoice('pedro', { quote: k, cur: 'USD' })
  })
  it('aprobar → pagar; rechazar pide motivo; solo una vez; pagar exige aprobada; avisa al responsable', async () => {
    await wipe()
    const id = await invoice('pedro')
    for (const who of ['viewer', 'pedro', 'tecnico', 'otro'] as const) { await as(who); await expect(q(`SELECT public.decide_invoice($1,'approved','')`, [id])).rejects.toThrow('permiso') }
    await as('coord')
    await expect(q(`SELECT public.mark_invoice_paid($1)`, [id])).rejects.toThrow('aprobada')
    await expect(q(`SELECT public.decide_invoice($1,'rejected','')`, [id])).rejects.toThrow('motivo')
    await q(`SELECT public.decide_invoice($1,'approved','')`, [id])
    await expect(q(`SELECT public.decide_invoice($1,'rejected','tarde')`, [id])).rejects.toThrow('ya fue resuelta')
    for (const who of ['viewer', 'pedro'] as const) { await as(who); await expect(q(`SELECT public.mark_invoice_paid($1)`, [id])).rejects.toThrow('permiso') }
    await as('ana')
    await q(`SELECT public.mark_invoice_paid($1)`, [id])
    await expect(q(`SELECT public.mark_invoice_paid($1)`, [id])).rejects.toThrow('aprobada')
    expect(await inbox(u.pedro)).toEqual(['Factura aprobada: F-1', 'Factura pagada: F-1'])
    await asSuperuser(db)
    expect((await q(`SELECT status, paid_at IS NOT NULL AS p FROM public.invoices WHERE id=$1`, [id]))[0]).toEqual({ status: 'paid', p: true })
  })
  it('visibilidad como las cotizaciones', async () => {
    await wipe()
    const a = await invoice('pedro')
    const b = await invoice('otroLead', { company: otroProv })
    expect((await invoices('viewer')).sort()).toEqual([a, b].sort())
    expect(await invoices('pedro')).toEqual([a])
    expect(await invoices('otroLead')).toEqual([b])
    for (const who of ['tecnico', 'extviewer', 'otro'] as const) expect(await invoices(who)).toEqual([])
    expect(await invoices('ana', tB)).toEqual([])
  })
})

describe('sin acceso directo a las tablas', () => {
  it('ni leer ni escribir', async () => {
    await wipe()
    await quote('pedro')
    await as('ana')
    for (const t of ['quotes', 'invoices']) await expect(q(`SELECT * FROM public.${t}`)).rejects.toThrow()
    await expect(q(`UPDATE public.quotes SET status = 'approved'`)).rejects.toThrow()
    await as('pedro')
    await expect(q(`UPDATE public.quotes SET amount = 1`)).rejects.toThrow()
    await expect(q(`SELECT public.is_company_lead($1,$2)`, [tA, acme])).rejects.toThrow()
  })
})
