import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'tecnico2' | 'extviewer' | 'otroLead' | 'otro'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, beta: string, wAcme: string, wBeta: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null) => asUser(db, w ? u[w] : null)
const ago = (h = 1) => new Date(Date.now() - h * 3600_000).toISOString()
const report = async (who: Who, o: Partial<{ tenant: string; company: string | null; work: string | null; kind: string; sev: string; title: string; desc: string; loc: string; at: string }> = {}) => {
  await as(who)
  return (await q<{ id: string }>(`SELECT public.report_incident($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz) AS id`, [
    o.tenant ?? tA, o.company === undefined ? null : o.company, o.work === undefined ? null : o.work, o.kind ?? 'near_miss', o.sev ?? 'low',
    o.title ?? 'Casi accidente', o.desc ?? 'Se cayó una herramienta', o.loc ?? 'Planta 1', o.at ?? ago(),
  ]))[0].id
}
const list = async (who: Who, tenant = tA) => { await as(who); return (await q<{ id: string; title: string }>(`SELECT id, title FROM public.list_incidents($1)`, [tenant])).map((r) => r.id) }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'pedro', 'tecnico', 'tecnico2', 'extviewer', 'otroLead', 'otro'] as const) u[n] = await createUser(db, n)
  await as('ana')
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('otro')
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'coordinator'), ($1,$3,'viewer')`, [tA, u.coord, u.viewer])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  const other = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Otro prov') RETURNING id`, [tA]))[0].id
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Beta') RETURNING id`, [tB]))[0].id
  const mem = (t: string, c: string, user: string, role: string) => q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,$4)`, [t, c, user, role])
  await mem(tA, acme, u.pedro, 'ext_admin'); await mem(tA, acme, u.tecnico, 'ext_technician'); await mem(tA, acme, u.tecnico2, 'ext_technician'); await mem(tA, acme, u.extviewer, 'ext_viewer')
  await mem(tA, other, u.otroLead, 'ext_admin')
  wAcme = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1,$2,'Trabajo Acme') RETURNING id`, [tA, acme]))[0].id
  wBeta = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1,$2,'Trabajo Beta') RETURNING id`, [tB, beta]))[0].id
})
afterAll(async () => { await db.close() })

describe('reportar', () => {
  it('el personal que gestiona puede, con o sin proveedor', async () => {
    await report('ana')
    await report('coord', { company: acme, work: wAcme })
  })
  it('el lector del personal y el lector externo no', async () => {
    for (const who of ['viewer', 'extviewer', 'otro'] as const) await expect(report(who)).rejects.toThrow('permiso')
    await expect(as(null).then(() => q(`SELECT public.report_incident($1,NULL,NULL,'other','low','Algo','', '', now())`, [tA]))).rejects.toThrow()
  })
  it('el técnico y el responsable reportan siempre a nombre de su proveedor, aunque pidan otro', async () => {
    const id = await report('tecnico', { company: beta })
    await asSuperuser(db)
    expect((await q(`SELECT external_company_id FROM public.incidents WHERE id = $1`, [id]))[0].external_company_id).toBe(acme)
    const id2 = await report('pedro', { company: null })
    await asSuperuser(db)
    expect((await q(`SELECT external_company_id FROM public.incidents WHERE id = $1`, [id2]))[0].external_company_id).toBe(acme)
  })
  it('el trabajo debe ser de la empresa y del proveedor', async () => {
    await expect(report('tecnico', { work: wBeta })).rejects.toThrow('Trabajo inválido')
    await expect(report('ana', { work: wBeta })).rejects.toThrow('Trabajo inválido')
    await expect(report('ana', { company: beta })).rejects.toThrow('Proveedor inválido')
    await expect(report('ana', { company: acme, work: wBeta })).rejects.toThrow('Trabajo inválido')
  })
  it('valida tipo, gravedad, título y fecha', async () => {
    await expect(report('ana', { kind: 'robo' })).rejects.toThrow('inválidos')
    await expect(report('ana', { sev: 'enorme' })).rejects.toThrow('inválidos')
    await expect(report('ana', { title: 'ab' })).rejects.toThrow('entre 3 y 160')
    await expect(report('ana', { title: 'x'.repeat(161) })).rejects.toThrow('entre 3 y 160')
    await report('ana', { title: 'x'.repeat(160) })
    await expect(report('ana', { at: new Date(Date.now() + 5 * 3600_000).toISOString() })).rejects.toThrow('futura')
    await report('ana', { at: new Date(Date.now() + 30 * 60_000).toISOString() }) // tolerancia de reloj: 1 hora
    await expect(report('ana', { desc: 'x'.repeat(4001) })).rejects.toThrow()
  })
  it('avisa al personal que gestiona (no a quien reporta, ni a lectores) y marca los graves', async () => {
    await asSuperuser(db); await q(`DELETE FROM public.notifications`)
    await report('tecnico', { sev: 'critical', title: 'Caída de altura' })
    await asSuperuser(db)
    const t = async (user: string) => (await q<{ title: string }>(`SELECT title FROM public.notifications WHERE user_id = $1`, [user])).map((x) => x.title)
    expect(await t(u.ana)).toEqual(['Incidente grave: Caída de altura'])
    expect(await t(u.coord)).toEqual(['Incidente grave: Caída de altura'])
    expect(await t(u.viewer)).toEqual([])
    expect(await t(u.tecnico)).toEqual([])
    await q(`DELETE FROM public.notifications`)
    await report('ana', { sev: 'low', title: 'Algo leve' })
    await asSuperuser(db)
    expect(await t(u.ana)).toEqual([]) // quien reporta no se avisa a sí mismo
    expect(await t(u.coord)).toEqual(['Incidente: Algo leve'])
  })
})

describe('quién ve qué', () => {
  let porTec: string, porTec2: string, porOtro: string, general: string
  beforeAll(async () => {
    await asSuperuser(db); await q(`DELETE FROM public.incidents`)
    porTec = await report('tecnico', { title: 'Del técnico uno' })
    porTec2 = await report('tecnico2', { title: 'Del técnico dos' })
    await asSuperuser(db)
    const o = (await q<{ id: string }>(`SELECT id FROM public.external_companies WHERE name = 'Otro prov'`))[0].id
    porOtro = await report('otroLead', { title: 'De otro proveedor' })
    general = await report('ana', { title: 'General de la empresa' })
    void o
  })
  it('el personal (incluido el lector) ve todos', async () => {
    for (const who of ['ana', 'coord', 'viewer'] as const) expect(new Set(await list(who))).toEqual(new Set([porTec, porTec2, porOtro, general]))
  })
  it('el responsable ve los de su proveedor; no los de otros ni los generales', async () => {
    expect(new Set(await list('pedro'))).toEqual(new Set([porTec, porTec2]))
    expect(new Set(await list('otroLead'))).toEqual(new Set([porOtro]))
  })
  it('el técnico ve solo los suyos; el lector externo ninguno', async () => {
    expect(await list('tecnico')).toEqual([porTec])
    expect(await list('tecnico2')).toEqual([porTec2])
    expect(await list('extviewer')).toEqual([])
  })
  it('otra empresa no ve nada de esta, ni por detalle', async () => {
    expect(await list('otro')).toEqual([])
    await as('otro')
    await expect(q(`SELECT public.incident_detail($1)`, [porTec])).rejects.toThrow('Sin acceso')
    await as('tecnico2')
    await expect(q(`SELECT public.incident_detail($1)`, [porTec])).rejects.toThrow('Sin acceso')
    await as('pedro')
    expect((await q(`SELECT public.incident_detail($1) AS d`, [porTec]))[0].d.title).toBe('Del técnico uno')
    await expect(q(`SELECT public.incident_detail($1)`, [porOtro])).rejects.toThrow('Sin acceso')
  })
  it('filtra por estado y pone los abiertos primero', async () => {
    await as('ana')
    await q(`SELECT public.set_incident_status($1,'closed','Resuelto con capacitación')`, [porTec])
    const all = await q<{ id: string; status: string }>(`SELECT id, status FROM public.list_incidents($1)`, [tA])
    expect(all[all.length - 1].id).toBe(porTec)
    expect((await q(`SELECT id FROM public.list_incidents($1,'closed')`, [tA])).map((r: any) => r.id)).toEqual([porTec])
    expect((await q(`SELECT id FROM public.list_incidents($1,'open')`, [tA])).length).toBe(3)
  })
  it('las tablas no se tocan directo', async () => {
    await as('ana')
    await expect(q(`SELECT * FROM public.incidents`)).rejects.toThrow()
    await expect(q(`DELETE FROM public.incident_updates`)).rejects.toThrow()
    await expect(q(`SELECT public.can_see_incident($1)`, [general])).rejects.toThrow()
  })
})

describe('seguimiento', () => {
  let inc: string
  beforeAll(async () => { inc = await report('tecnico', { title: 'Para seguimiento' }) })
  it('notas: personal que gestiona, quien lo reportó y el responsable; no lectores ni otros técnicos', async () => {
    for (const who of ['ana', 'coord', 'tecnico', 'pedro'] as const) { await as(who); await q(`SELECT public.add_incident_update($1,'Nota de ${who}')`, [inc]) }
    for (const who of ['viewer', 'tecnico2', 'extviewer', 'otro', 'otroLead'] as const) { await as(who); await expect(q(`SELECT public.add_incident_update($1,'x')`, [inc])).rejects.toThrow('Sin acceso') }
    await as('ana')
    const d = (await q(`SELECT public.incident_detail($1) AS d`, [inc]))[0].d
    expect(d.updates.map((x: any) => x.body)).toEqual(['Nota de ana', 'Nota de coord', 'Nota de tecnico', 'Nota de pedro'])
  })
  it('valida la nota', async () => {
    await as('ana')
    await expect(q(`SELECT public.add_incident_update($1,'  ')`, [inc])).rejects.toThrow('entre 1 y 2000')
    await expect(q(`SELECT public.add_incident_update($1,$2)`, [inc, 'x'.repeat(2001)])).rejects.toThrow('entre 1 y 2000')
    await q(`SELECT public.add_incident_update($1,$2)`, [inc, 'x'.repeat(2000)])
  })
  it('solo admin y coordinador cambian el estado', async () => {
    for (const who of ['viewer', 'tecnico', 'pedro', 'otro'] as const) { await as(who); await expect(q(`SELECT public.set_incident_status($1,'investigating','')`, [inc])).rejects.toThrow('permiso') }
    await as('coord')
    await q(`SELECT public.set_incident_status($1,'investigating','Se revisa el área')`, [inc])
    await asSuperuser(db)
    expect((await q(`SELECT status FROM public.incidents WHERE id = $1`, [inc]))[0].status).toBe('investigating')
  })
  it('cerrar exige explicar; mismo estado y estados raros se rechazan', async () => {
    await as('ana')
    await expect(q(`SELECT public.set_incident_status($1,'closed','')`, [inc])).rejects.toThrow('cómo se resolvió')
    await expect(q(`SELECT public.set_incident_status($1,'closed','ok')`, [inc])).rejects.toThrow('cómo se resolvió') // < 3
    await expect(q(`SELECT public.set_incident_status($1,'investigating','')`, [inc])).rejects.toThrow('ya está')
    await expect(q(`SELECT public.set_incident_status($1,'archivado','')`, [inc])).rejects.toThrow('inválido')
    await q(`SELECT public.set_incident_status($1,'closed','Se corrigió el procedimiento')`, [inc])
  })
  it('cerrado no admite notas pero se puede reabrir; el reporte se entera de los cambios', async () => {
    await as('tecnico')
    await expect(q(`SELECT public.add_incident_update($1,'tarde')`, [inc])).rejects.toThrow('cerrado')
    await as('ana')
    await q(`SELECT public.set_incident_status($1,'open','Falta evidencia')`, [inc])
    await as('tecnico')
    await q(`SELECT public.add_incident_update($1,'Ya la subo')`, [inc])
    await asSuperuser(db)
    const n = await q(`SELECT title FROM public.notifications WHERE user_id = $1 AND title = 'Incidente actualizado: Para seguimiento'`, [u.tecnico])
    expect(n.length).toBe(3) // investigando, cerrado y reabierto
    const closed = await q(`SELECT closed_at FROM public.incidents WHERE id = $1`, [inc])
    expect(closed[0].closed_at).toBeNull()
  })
  it('la línea de tiempo registra los cambios de estado', async () => {
    await as('ana')
    const d = (await q(`SELECT public.incident_detail($1) AS d`, [inc]))[0].d
    const states = d.updates.filter((x: any) => x.kind === 'status').map((x: any) => x.body)
    expect(states).toEqual(['En investigación: Se revisa el área', 'Cerrado: Se corrigió el procedimiento', 'Reabierto: Falta evidencia'])
  })
  it('quien gestiona un incidente propio no se avisa a sí mismo', async () => {
    const mine = await report('ana', { title: 'Mío' })
    await asSuperuser(db); await q(`DELETE FROM public.notifications`)
    await as('ana')
    await q(`SELECT public.set_incident_status($1,'investigating','')`, [mine])
    await asSuperuser(db)
    expect(await q(`SELECT 1 FROM public.notifications WHERE user_id = $1`, [u.ana])).toHaveLength(0)
  })
})
