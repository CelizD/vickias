import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'extviewer' | 'otroLead' | 'otro'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, otroProv: string, beta: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null) => asUser(db, w ? u[w] : null)
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)
const mk = async (who: Who, o: Partial<{ tenant: string; company: string; number: string; title: string; start: string; end: string; amount: number | null; cur: string; notes: string }> = {}) => {
  await as(who)
  return (await q<{ id: string }>(`SELECT public.create_contract($1,$2,$3,$4,$5::date,$6::date,$7,$8,$9) AS id`, [
    o.tenant ?? tA, o.company ?? acme, o.number ?? 'C-1', o.title ?? 'Mantenimiento anual', o.start ?? day(-30), o.end ?? day(300),
    o.amount === undefined ? 1000 : o.amount, o.cur ?? 'MXN', o.notes ?? '',
  ]))[0].id
}
const po = async (who: Who, o: Partial<{ tenant: string; company: string; contract: string | null; number: string; desc: string; amount: number | null; cur: string }> = {}) => {
  await as(who)
  return (await q<{ id: string }>(`SELECT public.create_purchase_order($1,$2,$3,$4,$5,$6,$7,NULL) AS id`, [
    o.tenant ?? tA, o.company ?? acme, o.contract === undefined ? null : o.contract, o.number ?? 'OC-1', o.desc ?? '', o.amount === undefined ? 500 : o.amount, o.cur ?? 'MXN',
  ]))[0].id
}
const contracts = async (who: Who, tenant = tA) => { await as(who); return (await q<{ id: string }>(`SELECT id FROM public.list_contracts($1)`, [tenant])).map((r) => r.id) }
const orders = async (who: Who, tenant = tA) => { await as(who); return (await q<{ id: string }>(`SELECT id FROM public.list_purchase_orders($1)`, [tenant])).map((r) => r.id) }
const inbox = async (user: string) => { await asSuperuser(db); return (await q<{ title: string }>(`SELECT title FROM public.notifications WHERE user_id = $1 ORDER BY created_at, title`, [user])).map((r) => r.title) }
const wipe = async () => { await asSuperuser(db); await q(`DELETE FROM public.purchase_orders`); await q(`DELETE FROM public.contract_alerts`); await q(`DELETE FROM public.contracts`); await q(`DELETE FROM public.notifications`) }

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
})
afterAll(async () => { await db.close() })

describe('contratos: crear y validar', () => {
  it('admin y coordinador crean; los demás no', async () => {
    await mk('ana'); await mk('coord', { number: 'C-2' })
    for (const who of ['viewer', 'pedro', 'tecnico', 'extviewer', 'otro'] as const) await expect(mk(who)).rejects.toThrow('permiso')
    await expect(as(null).then(() => q(`SELECT public.create_contract($1,$2,'','Algo',current_date,current_date,NULL,'MXN','')`, [tA, acme]))).rejects.toThrow()
  })
  it('valida proveedor, título, vigencia, monto y moneda', async () => {
    await expect(mk('ana', { company: beta })).rejects.toThrow('Proveedor inválido')
    await expect(mk('ana', { title: 'ab' })).rejects.toThrow('entre 3 y 160')
    await expect(mk('ana', { start: day(10), end: day(9) })).rejects.toThrow('vigencia')
    await mk('ana', { start: day(10), end: day(10) })
    await expect(mk('ana', { amount: -1 })).rejects.toThrow('Monto')
    await mk('ana', { amount: null })
    await expect(mk('ana', { cur: 'peso' })).rejects.toThrow('Moneda')
    await expect(mk('ana', { notes: 'x'.repeat(2001) })).rejects.toThrow()
  })
})

describe('contratos: quién los ve', () => {
  it('personal (incluido lector) ve todo; el responsable solo el de su proveedor; los demás nada', async () => {
    await wipe()
    const a = await mk('ana', { company: acme })
    const b = await mk('ana', { company: otroProv, number: 'C-9' })
    expect((await contracts('ana')).sort()).toEqual([a, b].sort())
    expect((await contracts('viewer')).sort()).toEqual([a, b].sort())
    expect(await contracts('pedro')).toEqual([a])
    expect(await contracts('otroLead')).toEqual([b])
    for (const who of ['tecnico', 'extviewer'] as const) expect(await contracts(who)).toEqual([])
    expect(await contracts('otro')).toEqual([])
    expect(await contracts('ana', tB)).toEqual([])
  })
})

describe('contratos: renovar y terminar', () => {
  it('actualiza la vigencia; el lector y el proveedor no pueden', async () => {
    await wipe()
    const id = await mk('ana')
    await as('coord')
    await q(`SELECT public.update_contract($1,'C-1','Nuevo título',$2::date,$3::date,2000,'renovado')`, [id, day(-30), day(700)])
    await asSuperuser(db)
    expect((await q(`SELECT title, end_date::text AS e, amount::float AS a FROM public.contracts WHERE id=$1`, [id]))[0]).toEqual({ title: 'Nuevo título', e: day(700), a: 2000 })
    for (const who of ['viewer', 'pedro', 'otro'] as const) {
      await as(who)
      await expect(q(`SELECT public.update_contract($1,'x','Nuevo',$2::date,$3::date,1,'')`, [id, day(0), day(5)])).rejects.toThrow('permiso')
    }
    await as('ana')
    await expect(q(`SELECT public.update_contract($1,'x','Nuevo',$2::date,$3::date,1,'')`, [id, day(5), day(0)])).rejects.toThrow('vigencia')
    await expect(q(`SELECT public.update_contract($1,'x','ab',$2::date,$3::date,1,'')`, [id, day(0), day(5)])).rejects.toThrow('título')
  })
  it('un contrato terminado no se edita y se puede reactivar; estado inválido y sin permiso fallan', async () => {
    await wipe()
    const id = await mk('ana')
    await as('viewer')
    await expect(q(`SELECT public.set_contract_status($1,'terminated')`, [id])).rejects.toThrow('permiso')
    await as('ana')
    await expect(q(`SELECT public.set_contract_status($1,'x')`, [id])).rejects.toThrow('inválido')
    await q(`SELECT public.set_contract_status($1,'terminated')`, [id])
    await expect(q(`SELECT public.update_contract($1,'x','Nuevo',$2::date,$3::date,1,'')`, [id, day(0), day(5)])).rejects.toThrow('terminado')
    await q(`SELECT public.set_contract_status($1,'active')`, [id])
    await q(`SELECT public.update_contract($1,'x','Nuevo',$2::date,$3::date,1,'')`, [id, day(0), day(5)])
  })
})

describe('órdenes de compra', () => {
  it('crean admin y coordinador; el número es único por empresa; avisa a los responsables del proveedor', async () => {
    await wipe()
    await po('ana', { number: 'OC-1' })
    await po('coord', { number: 'OC-2', company: otroProv })
    for (const who of ['viewer', 'pedro', 'tecnico', 'otro'] as const) await expect(po(who, { number: 'OC-9' })).rejects.toThrow('permiso')
    await expect(po('ana', { number: 'OC-1', company: otroProv })).rejects.toThrow('Ya existe')
    expect(await inbox(u.pedro)).toEqual(['Nueva orden de compra: OC-1'])
    expect(await inbox(u.otroLead)).toEqual(['Nueva orden de compra: OC-2'])
    expect(await inbox(u.tecnico)).toEqual([])
    expect(await inbox(u.viewer)).toEqual([])
  })
  it('valida proveedor, número, monto, moneda y descripción', async () => {
    await wipe()
    await expect(po('ana', { company: beta })).rejects.toThrow('Proveedor inválido')
    await expect(po('ana', { number: '  ' })).rejects.toThrow('número')
    await expect(po('ana', { amount: null })).rejects.toThrow('Monto')
    await expect(po('ana', { amount: -5 })).rejects.toThrow('Monto')
    await po('ana', { amount: 0 })
    await expect(po('ana', { number: 'OC-5', cur: 'x' })).rejects.toThrow('Moneda')
    await expect(po('ana', { number: 'OC-6', desc: 'x'.repeat(2001) })).rejects.toThrow('2000')
  })
  it('vinculada a un contrato: debe ser del mismo proveedor, activo y de la misma moneda', async () => {
    await wipe()
    const c = await mk('ana', { company: acme, cur: 'USD' })
    await expect(po('ana', { contract: c, company: otroProv, cur: 'USD' })).rejects.toThrow('Contrato inválido')
    await expect(po('ana', { contract: c, cur: 'MXN' })).rejects.toThrow('moneda')
    await po('ana', { contract: c, cur: 'USD', amount: 300 })
    await as('ana')
    await q(`SELECT public.set_contract_status($1,'terminated')`, [c])
    await expect(po('ana', { contract: c, cur: 'USD', number: 'OC-3' })).rejects.toThrow('terminado')
  })
  it('el listado del contrato suma las órdenes no canceladas', async () => {
    await wipe()
    const c = await mk('ana')
    const o1 = await po('ana', { contract: c, number: 'A', amount: 300 })
    await po('ana', { contract: c, number: 'B', amount: 200 })
    await as('ana')
    await q(`SELECT public.set_purchase_order_status($1,'cancelled')`, [o1])
    const r = (await q(`SELECT orders, ordered_total::float AS t FROM public.list_contracts($1)`, [tA]))[0]
    expect(r).toEqual({ orders: 1, t: 200 })
  })
  it('visibilidad: personal todo; responsable lo suyo; técnico y externos no', async () => {
    await wipe()
    const a = await po('ana', { number: 'A' })
    const b = await po('ana', { number: 'B', company: otroProv })
    expect((await orders('viewer')).sort()).toEqual([a, b].sort())
    expect(await orders('pedro')).toEqual([a])
    expect(await orders('otroLead')).toEqual([b])
    for (const who of ['tecnico', 'extviewer', 'otro'] as const) expect(await orders(who)).toEqual([])
    expect(await orders('ana', tB)).toEqual([])
  })
  it('solo una orden abierta cambia de estado, y avisa al responsable', async () => {
    await wipe()
    const id = await po('ana')
    await as('viewer')
    await expect(q(`SELECT public.set_purchase_order_status($1,'fulfilled')`, [id])).rejects.toThrow('permiso')
    await as('pedro')
    await expect(q(`SELECT public.set_purchase_order_status($1,'fulfilled')`, [id])).rejects.toThrow('permiso')
    await as('coord')
    await expect(q(`SELECT public.set_purchase_order_status($1,'open')`, [id])).rejects.toThrow('inválido')
    await q(`SELECT public.set_purchase_order_status($1,'fulfilled')`, [id])
    await expect(q(`SELECT public.set_purchase_order_status($1,'cancelled')`, [id])).rejects.toThrow('ya no está abierta')
    expect(await inbox(u.pedro)).toEqual(['Nueva orden de compra: OC-1', 'Orden cumplida: OC-1'])
  })
})

describe('alertas de contratos', () => {
  const gen = async () => { await asSuperuser(db); return (await q<{ n: number }>(`SELECT public.generate_contract_alerts() AS n`))[0].n }
  it('límites: 31 no; 30 d30; 8 d30; 7 d7; hoy d7; ayer vencido', async () => {
    for (const [offset, title] of [[31, null], [30, 'Contrato por vencer (30 días): Mantenimiento anual'], [8, 'Contrato por vencer (30 días): Mantenimiento anual'],
      [7, 'Contrato por vencer (7 días): Mantenimiento anual'], [0, 'Contrato por vencer (7 días): Mantenimiento anual'], [-1, 'Contrato vencido: Mantenimiento anual']] as const) {
      await wipe()
      await mk('ana', { start: day(-400), end: day(offset) })
      expect(await gen()).toBe(title ? 1 : 0)
      expect(await inbox(u.ana)).toEqual(title ? [title] : [])
    }
  })
  it('avisa al personal que gestiona y al responsable del proveedor; no a lectores ni técnicos ni a otros proveedores', async () => {
    await wipe()
    await mk('ana', { end: day(5) })
    await gen()
    for (const who of ['ana', 'coord', 'pedro'] as const) expect((await inbox(u[who])).length).toBe(1)
    for (const who of ['viewer', 'tecnico', 'extviewer', 'otroLead', 'otro'] as const) expect(await inbox(u[who])).toEqual([])
  })
  it('es idempotente, ignora terminados, y una renovación vuelve a avisar', async () => {
    await wipe()
    const id = await mk('ana', { end: day(5) })
    expect(await gen()).toBe(1)
    expect(await gen()).toBe(0)
    await as('ana')
    await q(`SELECT public.update_contract($1,'C','Mantenimiento anual',$2::date,$3::date,1,'')`, [id, day(-30), day(6)])
    expect(await gen()).toBe(1)
    await wipe()
    await mk('ana', { end: day(2) })
    await asSuperuser(db)
    await q(`UPDATE public.contracts SET status='terminated'`)
    expect(await gen()).toBe(0)
  })
  it('solo el servidor puede generarlas', async () => {
    await as('ana')
    await expect(q(`SELECT public.generate_contract_alerts()`)).rejects.toThrow()
  })
})

describe('sin acceso directo a las tablas', () => {
  it('ni leer ni escribir', async () => {
    await wipe()
    await mk('ana')
    await as('ana')
    for (const t of ['contracts', 'purchase_orders', 'contract_alerts']) await expect(q(`SELECT * FROM public.${t}`)).rejects.toThrow()
    await expect(q(`UPDATE public.contracts SET amount = 1`)).rejects.toThrow()
    await expect(q(`SELECT public.can_read_company_finance($1,$2)`, [tA, acme])).rejects.toThrow()
  })
})
