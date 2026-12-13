import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'tecnico2' | 'extviewer' | 'otroLead' | 'otroTec' | 'otro'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, otroProv: string, beta: string
let mPedro: string, mTec: string, mTec2: string, mViewer: string, mOtroLead: string, mBeta: string, wAcme: string, wOtro: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null) => asUser(db, w ? u[w] : null)
const d = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)
const at = (n: number, hm: string) => `${d(n)} ${hm}`
type Row = { entry: string; id: string; member_id: string; member_name: string; company_id: string; starts_at: string; ends_at: string; status: string; kind: string | null; note: string | null; work_title: string | null; location: string; conflict: boolean; can_edit: boolean }
const shift = async (who: Who | null, member: string, a: string, b: string, o: Partial<{ work: string | null; loc: string; notes: string }> = {}) => {
  await as(who)
  return (await q<{ id: string }>(`SELECT public.create_shift($1,$2::timestamp,$3::timestamp,$4,$5,$6) AS id`, [member, a, b, o.work === undefined ? null : o.work, o.loc ?? 'Planta 1', o.notes ?? '']))[0].id
}
const block = async (who: Who | null, member: string, from: string, to: string, kind = 'vacation', note = '') => {
  await as(who)
  return (await q<{ r: { id: string; affected_shifts: number } }>(`SELECT public.add_availability_block($1,$2::date,$3::date,$4,$5) AS r`, [member, from, to, kind, note]))[0].r
}
const sched = async (who: Who | null, tenant = tA, from = d(-5), to = d(40)) => { await as(who); return q<Row>(`SELECT * FROM public.list_schedule($1,$2::date,$3::date)`, [tenant, from, to]) }
const inbox = async (user: string) => { await asSuperuser(db); return (await q<{ title: string; body: string }>(`SELECT title, body FROM public.notifications WHERE user_id = $1 ORDER BY created_at, title`, [user])) }
const wipe = async () => { await asSuperuser(db); await q(`DELETE FROM public.shifts`); await q(`DELETE FROM public.availability_blocks`); await q(`DELETE FROM public.notifications`); await q(`DELETE FROM public.audit_logs WHERE action LIKE 'shift.%' OR action LIKE 'availability.%'`) }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'pedro', 'tecnico', 'tecnico2', 'extviewer', 'otroLead', 'otroTec', 'otro'] as const) u[n] = await createUser(db, n)
  await as('ana')
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('otro')
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'coordinator'), ($1,$3,'viewer')`, [tA, u.coord, u.viewer])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  otroProv = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Otro prov') RETURNING id`, [tA]))[0].id
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Beta') RETURNING id`, [tB]))[0].id
  const mem = async (t: string, c: string, user: string, role: string) => (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,$4) RETURNING id`, [t, c, user, role]))[0].id
  mPedro = await mem(tA, acme, u.pedro, 'ext_admin'); mTec = await mem(tA, acme, u.tecnico, 'ext_technician'); mTec2 = await mem(tA, acme, u.tecnico2, 'ext_technician')
  mViewer = await mem(tA, acme, u.extviewer, 'ext_viewer'); mOtroLead = await mem(tA, otroProv, u.otroLead, 'ext_admin'); await mem(tA, otroProv, u.otroTec, 'ext_technician')
  mBeta = await mem(tB, beta, u.otro, 'ext_technician')
  wAcme = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1,$2,'Trabajo Acme') RETURNING id`, [tA, acme]))[0].id
  wOtro = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1,$2,'Trabajo Otro') RETURNING id`, [tA, otroProv]))[0].id
})
afterAll(async () => { await db.close() })

describe('programar turnos', () => {
  it('lo hacen el personal (admin y coordinador) y el responsable del proveedor', async () => {
    for (const who of ['ana', 'coord', 'pedro'] as const) {
      expect(await shift(who, mTec, at(1 + ['ana', 'coord', 'pedro'].indexOf(who), '08:00'), at(1 + ['ana', 'coord', 'pedro'].indexOf(who), '16:00'))).toBeTruthy()
    }
    // el responsable también puede programarse a sí mismo
    expect(await shift('pedro', mPedro, at(5, '08:00'), at(5, '16:00'))).toBeTruthy()
    await wipe()
  })
  it('no lo hacen el lector, el técnico, el lector externo, otro proveedor, otro tenant ni sin sesión', async () => {
    for (const who of ['viewer', 'tecnico', 'tecnico2', 'extviewer', 'otroLead', 'otroTec', 'otro', null] as const) {
      await expect(shift(who, mTec, at(1, '08:00'), at(1, '16:00'))).rejects.toThrow()
    }
    await expect(shift('ana', mBeta, at(1, '08:00'), at(1, '16:00'))).rejects.toThrow(/permiso/)
    await expect(shift('ana', crypto.randomUUID(), at(1, '08:00'), at(1, '16:00'))).rejects.toThrow(/permiso/)
    await asSuperuser(db)
    expect(await q(`SELECT 1 FROM public.shifts`)).toHaveLength(0)
  })
  it('rechaza personas que no pueden recibir turnos: lector, inactiva o de proveedor suspendido', async () => {
    await expect(shift('ana', mViewer, at(1, '08:00'), at(1, '16:00'))).rejects.toThrow(/no puede recibir/)
    await asSuperuser(db); await q(`UPDATE public.external_members SET status = 'disabled' WHERE id = $1`, [mTec2])
    await expect(shift('ana', mTec2, at(1, '08:00'), at(1, '16:00'))).rejects.toThrow(/no puede recibir/)
    await asSuperuser(db); await q(`UPDATE public.external_members SET status = 'active' WHERE id = $1`, [mTec2])
    await q(`UPDATE public.external_companies SET status = 'suspended' WHERE id = $1`, [otroProv])
    await expect(shift('ana', mOtroLead, at(1, '08:00'), at(1, '16:00'))).rejects.toThrow(/no puede recibir/)
    await asSuperuser(db); await q(`UPDATE public.external_companies SET status = 'active' WHERE id = $1`, [otroProv])
  })
  it('valida horario: salida posterior, hasta 16 horas, no demasiado lejano', async () => {
    await expect(shift('ana', mTec, at(1, '16:00'), at(1, '08:00'))).rejects.toThrow(/posterior/)
    await expect(shift('ana', mTec, at(1, '08:00'), at(1, '08:00'))).rejects.toThrow(/posterior/)
    await expect(shift('ana', mTec, at(1, '06:00'), at(1, '22:01'))).rejects.toThrow(/16 horas/)
    expect(await shift('ana', mTec, at(1, '06:00'), at(1, '22:00'))).toBeTruthy()
    await expect(shift('ana', mTec, at(800, '08:00'), at(800, '16:00'))).rejects.toThrow(/lejana/)
    await as('ana')
    await expect(q(`SELECT public.create_shift($1,NULL,NULL,NULL,'','')`, [mTec])).rejects.toThrow(/posterior/)
    await wipe()
  })
  it('valida lugar, notas y trabajo (debe ser de ese proveedor y tenant)', async () => {
    await expect(shift('ana', mTec, at(1, '08:00'), at(1, '16:00'), { loc: 'x'.repeat(201) })).rejects.toThrow(/lugar/)
    await expect(shift('ana', mTec, at(1, '08:00'), at(1, '16:00'), { notes: 'x'.repeat(501) })).rejects.toThrow(/notas/)
    await expect(shift('ana', mTec, at(1, '08:00'), at(1, '16:00'), { work: wOtro })).rejects.toThrow(/trabajo/)
    await expect(shift('ana', mTec, at(1, '08:00'), at(1, '16:00'), { work: crypto.randomUUID() })).rejects.toThrow(/trabajo/)
    expect(await shift('ana', mTec, at(1, '08:00'), at(1, '16:00'), { work: wAcme, loc: '  Nave 3  ' })).toBeTruthy()
    const r = await sched('ana')
    expect(r[0]).toMatchObject({ work_title: 'Trabajo Acme', location: 'Nave 3' })
    await wipe()
  })
  it('no permite turnos que se cruzan para la misma persona, pero sí pegados o de otra persona', async () => {
    await shift('ana', mTec, at(1, '08:00'), at(1, '16:00'))
    await expect(shift('ana', mTec, at(1, '15:59'), at(1, '20:00'))).rejects.toThrow(/se cruza/)
    await expect(shift('ana', mTec, at(1, '06:00'), at(1, '08:01'))).rejects.toThrow(/se cruza/)
    await expect(shift('ana', mTec, at(1, '09:00'), at(1, '10:00'))).rejects.toThrow(/se cruza/)
    await expect(shift('ana', mTec, at(1, '07:00'), at(1, '17:00'))).rejects.toThrow(/se cruza/)
    expect(await shift('ana', mTec, at(1, '16:00'), at(1, '20:00'))).toBeTruthy() // pegado
    expect(await shift('ana', mTec, at(1, '04:00'), at(1, '08:00'))).toBeTruthy() // pegado
    expect(await shift('ana', mTec2, at(1, '08:00'), at(1, '16:00'))).toBeTruthy() // otra persona
    await wipe()
  })
  it('un turno nocturno cruza la medianoche y choca con el del día siguiente', async () => {
    await shift('ana', mTec, at(1, '22:00'), at(2, '06:00'))
    await expect(shift('ana', mTec, at(2, '05:00'), at(2, '12:00'))).rejects.toThrow(/se cruza/)
    expect(await shift('ana', mTec, at(2, '06:00'), at(2, '12:00'))).toBeTruthy()
    await wipe()
  })
  it('un turno cancelado ya no bloquea el horario', async () => {
    const s = await shift('ana', mTec, at(1, '08:00'), at(1, '16:00'))
    await as('ana'); await q(`SELECT public.cancel_shift($1,'')`, [s])
    expect(await shift('ana', mTec, at(1, '09:00'), at(1, '10:00'))).toBeTruthy()
    await wipe()
  })
  it('no permite turnos en días no disponibles (incluido el día de la salida de un turno nocturno)', async () => {
    await block('tecnico', mTec, d(3), d(4))
    await expect(shift('ana', mTec, at(3, '08:00'), at(3, '16:00'))).rejects.toThrow(/no está disponible/)
    await expect(shift('ana', mTec, at(4, '08:00'), at(4, '16:00'))).rejects.toThrow(/no está disponible/)
    await expect(shift('ana', mTec, at(2, '22:00'), at(3, '06:00'))).rejects.toThrow(/no está disponible/)
    await expect(shift('ana', mTec, at(4, '22:00'), at(5, '06:00'))).rejects.toThrow(/no está disponible/)
    expect(await shift('ana', mTec, at(2, '08:00'), at(2, '16:00'))).toBeTruthy()
    expect(await shift('ana', mTec, at(5, '08:00'), at(5, '16:00'))).toBeTruthy()
    expect(await shift('ana', mTec2, at(3, '08:00'), at(3, '16:00'))).toBeTruthy() // otra persona
    await wipe()
  })
  it('avisa a la persona (no si se programa a sí misma) y deja bitácora', async () => {
    await shift('ana', mTec, at(1, '08:00'), at(1, '16:00'), { loc: 'Nave 3' })
    await shift('pedro', mPedro, at(2, '08:00'), at(2, '16:00'))
    expect((await inbox(u.tecnico)).map((n) => n.title)).toEqual([`Nuevo turno: ${at(1, '08:00')} a 16:00`])
    expect((await inbox(u.tecnico))[0].body).toBe('Nave 3')
    expect(await inbox(u.pedro)).toHaveLength(0)
    expect(await inbox(u.tecnico2)).toHaveLength(0)
    expect((await q(`SELECT actor_id FROM public.audit_logs WHERE action = 'shift.created'`)).map((r: any) => r.actor_id).sort()).toEqual([u.ana, u.pedro].sort())
    await wipe()
  })
})

describe('cancelar turnos', () => {
  it('lo hace el personal o el responsable del proveedor, no el técnico ni otros', async () => {
    const s = await shift('ana', mTec, at(1, '08:00'), at(1, '16:00'))
    for (const who of ['viewer', 'tecnico', 'extviewer', 'otroLead', 'otro', null] as const) { await as(who); await expect(q(`SELECT public.cancel_shift($1,'')`, [s])).rejects.toThrow() }
    await as('pedro'); await q(`SELECT public.cancel_shift($1,'Cambio de planes')`, [s])
    expect((await q(`SELECT status, cancel_reason FROM public.shifts WHERE id = $1`, [s]).catch(() => [])).length).toBe(0) // sin acceso directo
    await asSuperuser(db)
    expect((await q(`SELECT status, cancel_reason, cancelled_at IS NOT NULL AS c FROM public.shifts WHERE id = $1`, [s]))[0]).toEqual({ status: 'cancelled', cancel_reason: 'Cambio de planes', c: true })
    expect((await q(`SELECT actor_id FROM public.audit_logs WHERE action = 'shift.cancelled' AND entity_id = $1`, [s])).map((r: any) => r.actor_id)).toEqual([u.pedro])
    await wipe()
  })
  it('no se cancela dos veces, ni uno inexistente, ni con motivo larguísimo; avisa a la persona', async () => {
    const s = await shift('ana', mTec, at(1, '08:00'), at(1, '16:00'))
    await as('ana')
    await expect(q(`SELECT public.cancel_shift($1,$2)`, [s, 'x'.repeat(301)])).rejects.toThrow(/300/)
    await q(`SELECT public.cancel_shift($1,'Obra suspendida')`, [s])
    await expect(q(`SELECT public.cancel_shift($1,'')`, [s])).rejects.toThrow(/ya está cancelado/)
    await expect(q(`SELECT public.cancel_shift($1,'')`, [crypto.randomUUID()])).rejects.toThrow(/permiso/)
    const titles = (await inbox(u.tecnico)).map((n) => n.title)
    expect(titles).toContain(`Turno cancelado: ${at(1, '08:00')}`)
    expect((await inbox(u.tecnico)).find((n) => n.title.startsWith('Turno cancelado'))?.body).toBe('Obra suspendida')
    await wipe()
  })
  it('no avisa a quien cancela su propio turno', async () => {
    const s = await shift('ana', mPedro, at(1, '08:00'), at(1, '16:00'))
    await wipe()
    const s2 = await shift('ana', mPedro, at(1, '08:00'), at(1, '16:00'))
    await asSuperuser(db); await q(`DELETE FROM public.notifications`)
    await as('pedro'); await q(`SELECT public.cancel_shift($1,'')`, [s2])
    expect(await inbox(u.pedro)).toHaveLength(0)
    void s
    await wipe()
  })
})

describe('no disponible', () => {
  it('lo registra la propia persona o su responsable; no el personal ni otros', async () => {
    expect((await block('tecnico', mTec, d(10), d(12))).id).toBeTruthy()
    expect((await block('pedro', mTec2, d(10), d(12), 'training')).id).toBeTruthy()
    expect((await block('pedro', mPedro, d(10), d(12))).id).toBeTruthy()
    for (const who of ['ana', 'coord', 'viewer', 'extviewer', 'otroLead', 'otro', null] as const) await expect(block(who, mTec, d(20), d(21))).rejects.toThrow()
    await expect(block('tecnico', mTec2, d(20), d(21))).rejects.toThrow(/permiso/)
    await expect(block('tecnico2', mTec, d(20), d(21))).rejects.toThrow(/permiso/)
    await expect(block('extviewer', mViewer, d(20), d(21))).rejects.toThrow(/permiso/) // lector externo: no trabaja
    await wipe()
  })
  it('no lo registra una persona deshabilitada ni de un proveedor suspendido', async () => {
    await asSuperuser(db); await q(`UPDATE public.external_members SET status = 'disabled' WHERE id = $1`, [mTec2])
    await expect(block('tecnico2', mTec2, d(10), d(11))).rejects.toThrow(/permiso/)
    await expect(block('pedro', mTec2, d(10), d(11))).rejects.toThrow(/permiso/)
    await asSuperuser(db); await q(`UPDATE public.external_members SET status = 'active' WHERE id = $1`, [mTec2])
    await q(`UPDATE public.external_companies SET status = 'suspended' WHERE id = $1`, [acme])
    await expect(block('tecnico', mTec, d(10), d(11))).rejects.toThrow(/permiso/)
    await asSuperuser(db); await q(`UPDATE public.external_companies SET status = 'active' WHERE id = $1`, [acme])
  })
  it('valida tipo, fechas, atraso, lejanía, longitud y nota', async () => {
    await expect(block('tecnico', mTec, d(10), d(11), 'otra-cosa')).rejects.toThrow(/Tipo/)
    await expect(block('tecnico', mTec, d(11), d(10))).rejects.toThrow(/final/)
    await expect(block('tecnico', mTec, d(-31), d(-30))).rejects.toThrow(/atraso/)
    expect((await block('tecnico', mTec, d(-30), d(-29), 'sick')).id).toBeTruthy() // incapacidad con atraso permitido
    await expect(block('tecnico', mTec, d(100), d(466))).rejects.toThrow(/365/)
    await expect(block('tecnico', mTec, d(731), d(732))).rejects.toThrow(/lejana/)
    await expect(block('tecnico', mTec, d(100), d(101), 'other', 'x'.repeat(301))).rejects.toThrow(/nota/)
    await as('tecnico')
    await expect(q(`SELECT public.add_availability_block($1,NULL,NULL,'other','')`, [mTec])).rejects.toThrow(/final/)
    await wipe()
  })
  it('un periodo de 366 días justos sí se admite; 367 no', async () => {
    expect((await block('tecnico', mTec, d(10), d(375))).id).toBeTruthy()
    await wipe()
  })
  it('no se cruza con otro periodo de la misma persona, pero sí con el de otra', async () => {
    await block('tecnico', mTec, d(10), d(12))
    for (const [a, b] of [[d(12), d(14)], [d(8), d(10)], [d(11), d(11)], [d(9), d(13)]] as const) await expect(block('tecnico', mTec, a, b)).rejects.toThrow(/se cruza/)
    expect((await block('tecnico', mTec, d(13), d(14))).id).toBeTruthy()
    expect((await block('tecnico2', mTec2, d(10), d(12))).id).toBeTruthy()
    await wipe()
  })
  it('informa cuántos turnos se afectan y avisa al personal sin revelar el motivo', async () => {
    await shift('ana', mTec, at(10, '08:00'), at(10, '16:00'))
    await shift('ana', mTec, at(11, '22:00'), at(12, '06:00'))
    await shift('ana', mTec, at(20, '08:00'), at(20, '16:00'))
    const c = await shift('ana', mTec, at(15, '08:00'), at(15, '16:00'))
    await as('ana'); await q(`SELECT public.cancel_shift($1,'')`, [c])
    const inRange = await shift('ana', mTec, at(11, '08:00'), at(11, '09:00'))
    await as('ana'); await q(`SELECT public.cancel_shift($1,'')`, [inRange]) // cancelado dentro del rango: no cuenta
    await shift('ana', mTec, at(5, '08:00'), at(5, '16:00')) // antes del periodo: no cuenta
    await shift('ana', mTec2, at(10, '08:00'), at(10, '16:00')) // otra persona: no cuenta
    await asSuperuser(db); await q(`DELETE FROM public.notifications`)
    const r = await block('tecnico', mTec, d(10), d(12), 'sick', 'Gripe fuerte')
    expect(r.affected_shifts).toBe(2)
    for (const who of ['ana', 'coord'] as const) {
      const n = await inbox(u[who])
      expect(n).toHaveLength(1)
      expect(n[0].title).toMatch(/Cambio de disponibilidad/)
      expect(n[0].body).toBe(`2 turno(s) programado(s) entre ${d(10)} y ${d(12)}`)
      expect(JSON.stringify(n)).not.toMatch(/sick|Gripe|incapacidad/i)
    }
    for (const who of ['viewer', 'pedro', 'tecnico', 'tecnico2', 'otro'] as const) expect(await inbox(u[who])).toHaveLength(0)
    await asSuperuser(db)
    const audit = JSON.stringify(await q(`SELECT details FROM public.audit_logs WHERE action = 'availability.added'`))
    expect(audit).not.toMatch(/sick|Gripe/)
    await wipe()
  })
  it('sin turnos afectados no avisa a nadie', async () => {
    expect((await block('tecnico', mTec, d(10), d(12))).affected_shifts).toBe(0)
    expect(await inbox(u.ana)).toHaveLength(0)
    await wipe()
  })
  it('si quien registra es el personal que también recibiría el aviso, no se avisa a sí mismo', async () => {
    await asSuperuser(db); await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,'ext_technician')`, [tA, acme, u.coord])
    const mc = (await q<{ id: string }>(`SELECT id FROM public.external_members WHERE user_id = $1`, [u.coord]))[0].id
    await shift('ana', mc, at(10, '08:00'), at(10, '16:00'))
    await asSuperuser(db); await q(`DELETE FROM public.notifications`)
    await block('coord', mc, d(10), d(10))
    expect(await inbox(u.coord)).toHaveLength(0)
    expect(await inbox(u.ana)).toHaveLength(1)
    await asSuperuser(db); await q(`DELETE FROM public.shifts WHERE member_id = $1`, [mc]); await q(`DELETE FROM public.external_members WHERE id = $1`, [mc])
    await wipe()
  })
  it('se quita por la persona o su responsable; no por el personal ni por otro técnico', async () => {
    const own = (await block('tecnico', mTec, d(10), d(11))).id
    for (const who of ['ana', 'coord', 'viewer', 'tecnico2', 'extviewer', 'otroLead', 'otro', null] as const) { await as(who); await expect(q(`SELECT public.remove_availability_block($1)`, [own])).rejects.toThrow() }
    await as('tecnico'); await q(`SELECT public.remove_availability_block($1)`, [own])
    const b2 = (await block('tecnico', mTec, d(10), d(11))).id
    await as('pedro'); await q(`SELECT public.remove_availability_block($1)`, [b2])
    await as('pedro'); await expect(q(`SELECT public.remove_availability_block($1)`, [b2])).rejects.toThrow(/permiso/)
    expect((await sched('ana')).filter((r) => r.entry === 'block')).toHaveLength(0)
    await asSuperuser(db)
    expect((await q(`SELECT action FROM public.audit_logs WHERE action LIKE 'availability.%' ORDER BY created_at`)).map((r: any) => r.action)).toEqual(['availability.added', 'availability.removed', 'availability.added', 'availability.removed'])
    await wipe()
  })
})

describe('agenda: quién ve qué', () => {
  beforeAll(async () => {
    await wipe()
    await shift('ana', mTec, at(2, '08:00'), at(2, '16:00'), { work: wAcme })
    await shift('ana', mTec2, at(2, '08:00'), at(2, '16:00'))
    await shift('ana', mOtroLead, at(2, '08:00'), at(2, '16:00'))
    await block('tecnico', mTec, d(10), d(12), 'sick', 'Incapacidad')
    await block('tecnico2', mTec2, d(20), d(21), 'vacation', 'Playa')
    await block('otroLead', mOtroLead, d(10), d(10), 'other', 'Trámite')
  })
  afterAll(wipe)
  const mine = (rows: Row[], m: string) => rows.filter((r) => r.member_id === m)
  it('el personal ve todo, pero de los periodos solo "no disponible" y las fechas', async () => {
    for (const who of ['ana', 'coord', 'viewer'] as const) {
      const r = await sched(who)
      expect(r.filter((x) => x.entry === 'shift')).toHaveLength(3)
      const blocks = r.filter((x) => x.entry === 'block')
      expect(blocks).toHaveLength(3)
      for (const b of blocks) { expect(b.kind).toBeNull(); expect(b.note).toBeNull(); expect(b.status).toBe('unavailable') }
      expect(JSON.stringify(r)).not.toMatch(/Incapacidad|Playa|Trámite|sick/)
    }
  })
  it('los periodos salen con fin exclusivo (día siguiente a las 00:00)', async () => {
    const b = (await sched('ana')).find((x) => x.entry === 'block' && x.member_id === mTec)!
    const iso = (v: unknown) => new Date(v as string).toISOString()
    expect(iso(b.starts_at)).toBe(`${d(10)}T00:00:00.000Z`)
    expect(iso(b.ends_at)).toBe(`${d(13)}T00:00:00.000Z`)
  })
  it('el responsable ve todo de su proveedor con tipo y nota, y nada de otro proveedor', async () => {
    const r = await sched('pedro')
    expect(new Set(r.map((x) => x.company_id))).toEqual(new Set([acme]))
    expect(r.filter((x) => x.entry === 'shift')).toHaveLength(2)
    expect(mine(r, mTec).find((x) => x.entry === 'block')).toMatchObject({ kind: 'sick', note: 'Incapacidad' })
    expect(mine(r, mTec2).find((x) => x.entry === 'block')).toMatchObject({ kind: 'vacation', note: 'Playa' })
    expect(JSON.stringify(r)).not.toMatch(/Trámite/)
  })
  it('el técnico ve solo lo suyo, con detalle', async () => {
    const r = await sched('tecnico')
    expect(new Set(r.map((x) => x.member_id))).toEqual(new Set([mTec]))
    expect(r.map((x) => x.entry).sort()).toEqual(['block', 'shift'])
    expect(r.find((x) => x.entry === 'block')).toMatchObject({ kind: 'sick', note: 'Incapacidad', can_edit: true })
    expect(r.find((x) => x.entry === 'shift')).toMatchObject({ can_edit: false, work_title: 'Trabajo Acme' })
    expect(JSON.stringify(r)).not.toMatch(/Playa/)
  })
  it('el lector externo ve lo del proveedor sin tipo ni nota; otro proveedor, nada de Acme', async () => {
    const v = await sched('extviewer')
    expect(new Set(v.map((x) => x.company_id))).toEqual(new Set([acme]))
    expect(v.filter((x) => x.entry === 'shift')).toHaveLength(2)
    for (const b of v.filter((x) => x.entry === 'block')) { expect(b.kind).toBeNull(); expect(b.note).toBeNull(); expect(b.can_edit).toBe(false) }
    const o = await sched('otroLead')
    expect(new Set(o.map((x) => x.company_id))).toEqual(new Set([otroProv]))
    expect(o.find((x) => x.entry === 'block')).toMatchObject({ kind: 'other', note: 'Trámite' })
    const ot = await sched('otroTec')
    expect(ot).toHaveLength(0) // un técnico sin turnos propios no ve los de su responsable ni compañeros
  })
  it('otro tenant y sin sesión no ven nada o fallan', async () => {
    expect(await sched('otro')).toHaveLength(0)
    expect((await sched('otro', tB))).toHaveLength(0)
    await expect(sched(null)).rejects.toThrow()
    expect((await sched('ana', tB))).toHaveLength(0)
  })
  it('can_edit: turnos los gestionan personal y responsable; periodos, la persona y el responsable', async () => {
    const edit = (rows: Row[], entry: string) => [...new Set(rows.filter((r) => r.entry === entry).map((r) => r.can_edit))]
    expect(edit(await sched('ana'), 'shift')).toEqual([true])
    expect(edit(await sched('ana'), 'block')).toEqual([false])
    expect(edit(await sched('pedro'), 'shift')).toEqual([true])
    expect(edit(await sched('pedro'), 'block')).toEqual([true])
    expect(edit(await sched('extviewer'), 'shift')).toEqual([false])
  })
  it('el rango filtra por solapamiento y se limita a 62 días', async () => {
    expect((await sched('ana', tA, d(2), d(2))).filter((r) => r.entry === 'shift')).toHaveLength(3)
    expect((await sched('ana', tA, d(3), d(9)))).toHaveLength(0)
    expect((await sched('ana', tA, d(12), d(12))).filter((r) => r.entry === 'block')).toHaveLength(1)
    expect((await sched('ana', tA, d(13), d(19)))).toHaveLength(0)
    expect((await sched('ana', tA, d(1), d(1)))).toHaveLength(0)
    await expect(sched('ana', tA, d(0), d(63))).rejects.toThrow(/62/)
    expect((await sched('ana', tA, d(0), d(62))).length).toBeGreaterThan(0)
    await expect(sched('ana', tA, d(5), d(4))).rejects.toThrow(/inválido/)
    await as('ana'); await expect(q(`SELECT * FROM public.list_schedule($1,NULL,NULL)`, [tA])).rejects.toThrow(/inválido/)
  })
  it('un turno nocturno aparece también al consultar solo el día siguiente', async () => {
    await shift('ana', mTec, at(30, '22:00'), at(31, '06:00'))
    expect((await sched('ana', tA, d(31), d(31))).filter((r) => r.entry === 'shift')).toHaveLength(1)
    expect((await sched('ana', tA, d(29), d(29)))).toHaveLength(0)
    await asSuperuser(db); await q(`DELETE FROM public.shifts WHERE starts_at::date = $1::date`, [d(30)])
  })
  it('marca el conflicto cuando hay turnos en días no disponibles, y lo deja de marcar al quitarlo', async () => {
    await asSuperuser(db) // el turno se agenda antes del periodo para que sí exista conflicto
    await wipe()
    const s = await shift('ana', mTec, at(10, '08:00'), at(10, '16:00'))
    const b = (await block('tecnico', mTec, d(10), d(10))).id
    for (const who of ['ana', 'pedro', 'tecnico'] as const) {
      const r = await sched(who)
      expect(r.find((x) => x.id === s)?.conflict).toBe(true)
      expect(r.find((x) => x.id === b)?.conflict).toBe(true)
    }
    await as('tecnico'); await q(`SELECT public.remove_availability_block($1)`, [b])
    expect((await sched('ana')).find((x) => x.id === s)?.conflict).toBe(false)
    const b2 = (await block('tecnico', mTec, d(10), d(10))).id
    await as('ana'); await q(`SELECT public.cancel_shift($1,'')`, [s])
    const r = await sched('ana')
    expect(r.find((x) => x.id === s)).toMatchObject({ status: 'cancelled', conflict: false }) // cancelado: ya no hay conflicto
    expect(r.find((x) => x.id === b2)?.conflict).toBe(false)
  })
})

describe('acceso directo y privilegios', () => {
  it('las tablas no se leen ni escriben directamente', async () => {
    await wipe()
    await shift('ana', mTec, at(1, '08:00'), at(1, '16:00')); await block('tecnico', mTec, d(10), d(11))
    for (const who of ['ana', 'pedro', 'tecnico', 'otro'] as const) {
      await as(who)
      for (const t of ['shifts', 'availability_blocks']) {
        await expect(q(`SELECT * FROM public.${t}`)).rejects.toThrow()
        await expect(q(`DELETE FROM public.${t}`)).rejects.toThrow()
        await expect(q(`UPDATE public.${t} SET created_at = now()`)).rejects.toThrow()
      }
    }
    await wipe()
  })
  it('sin sesión no se ejecuta ninguna función', async () => {
    await asSuperuser(db)
    for (const fn of ['create_shift(uuid,timestamp,timestamp,uuid,text,text)', 'cancel_shift(uuid,text)', 'add_availability_block(uuid,date,date,text,text)', 'remove_availability_block(uuid)', 'list_schedule(uuid,date,date)', 'can_manage_shifts(uuid,uuid)', 'can_manage_blocks(uuid,uuid,uuid)', 'schedule_level(uuid,uuid,uuid)']) {
      expect((await q<{ a: boolean }>(`SELECT has_function_privilege('anon', 'public.${fn}', 'EXECUTE') AS a`))[0].a).toBe(false)
    }
    for (const fn of ['can_manage_shifts(uuid,uuid)', 'can_manage_blocks(uuid,uuid,uuid)', 'schedule_level(uuid,uuid,uuid)']) {
      expect((await q<{ a: boolean }>(`SELECT has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') AS a`))[0].a).toBe(false)
    }
  })
})

describe('exportación y retención', () => {
  it('export_my_data incluye mis turnos y mi no disponible, y nada de otras personas', async () => {
    await wipe()
    await shift('ana', mTec, at(1, '08:00'), at(1, '16:00'), { loc: 'Nave 3' }); await shift('ana', mTec2, at(1, '08:00'), at(1, '16:00'), { loc: 'Nave 9' })
    await block('tecnico', mTec, d(10), d(11), 'sick', 'Gripe'); await block('tecnico2', mTec2, d(10), d(11), 'vacation', 'Playa')
    await as('tecnico')
    const data = (await q<{ r: any }>(`SELECT public.export_my_data() AS r`))[0].r
    expect(data.shifts).toHaveLength(1); expect(data.shifts[0].location).toBe('Nave 3')
    expect(data.unavailability).toHaveLength(1); expect(data.unavailability[0]).toMatchObject({ kind: 'sick', note: 'Gripe' })
    expect(JSON.stringify(data)).not.toMatch(/Nave 9|Playa/)
    expect(data.profile).toBeTruthy(); expect(data.activity).toBeTruthy()
    await wipe()
  })
  it('la retención borra turnos de más de 2 años y periodos terminados hace más de 1 año', async () => {
    await asSuperuser(db)
    const ins = (a: string, b: string) => q(`INSERT INTO public.shifts (tenant_id, external_company_id, member_id, starts_at, ends_at) VALUES ($1,$2,$3,$4::timestamp,$5::timestamp)`, [tA, acme, mTec, a, b])
    await ins(at(-800, '08:00'), at(-800, '16:00')); await ins(at(-700, '08:00'), at(-700, '16:00')); await ins(at(5, '08:00'), at(5, '16:00'))
    const blk = (a: number, b: number) => q(`INSERT INTO public.availability_blocks (tenant_id, external_company_id, member_id, starts_on, ends_on, kind) VALUES ($1,$2,$3,$4::date,$5::date,'other')`, [tA, acme, mTec, d(a), d(b)])
    await blk(-400, -380); await blk(-300, -290); await blk(5, 6)
    await db.query(`SET ROLE service_role`)
    const r = (await q<{ r: Record<string, number> }>(`SELECT public.retention_cleanup() AS r`))[0].r
    await asSuperuser(db)
    expect(r.shifts).toBe(1); expect(r.availability_blocks).toBe(1)
    expect((await q(`SELECT 1 FROM public.shifts`)).length).toBe(2)
    expect((await q(`SELECT 1 FROM public.availability_blocks`)).length).toBe(2)
    for (const k of ['notifications', 'qss_events', 'qss_outbox', 'rate_limits', 'invitations', 'access_events']) expect(typeof r[k]).toBe('number')
    await wipe()
  })
  it('al borrar a la persona se borran sus turnos y periodos', async () => {
    await shift('ana', mTec2, at(1, '08:00'), at(1, '16:00')); await block('tecnico2', mTec2, d(10), d(11))
    await asSuperuser(db)
    await q(`DELETE FROM public.external_members WHERE id = $1`, [mTec2])
    expect((await q(`SELECT 1 FROM public.shifts WHERE member_id = $1`, [mTec2])).length).toBe(0)
    expect((await q(`SELECT 1 FROM public.availability_blocks WHERE member_id = $1`, [mTec2])).length).toBe(0)
  })
})
