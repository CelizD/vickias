import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'pedro' | 'tecnico' | 'tecnico2' | 'extviewer' | 'otroLead'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, acme: string, beta: string, curso: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const gen = async () => { await asSuperuser(db); return (await q<{ n: number }>(`SELECT public.generate_course_alerts() AS n`))[0].n }
const done = (user: string, offset: number | null, o: { passed?: boolean; course?: string; ago?: string } = {}) =>
  q(`INSERT INTO public.safety_completions (tenant_id, course_id, user_id, method, passed, expires_at, completed_at)
     VALUES ($1, $2, $3, 'in_person', $4, ${offset === null ? 'NULL' : `current_date + ${offset}`}, now() - $5::interval)`, [tA, o.course ?? curso, user, o.passed ?? true, o.ago ?? '0 days'])
const inbox = async (user: string) => (await q<{ title: string }>(`SELECT title FROM public.notifications WHERE user_id = $1 ORDER BY created_at, title`, [user])).map((r) => r.title)
const wipe = async () => { await asSuperuser(db); await q(`DELETE FROM public.safety_completions`); await q(`DELETE FROM public.notifications`) }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'pedro', 'tecnico', 'tecnico2', 'extviewer', 'otroLead'] as const) u[n] = await createUser(db, n)
  await asUser(db, u.ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await asSuperuser(db)
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Beta') RETURNING id`, [tA]))[0].id
  const mem = (c: string, user: string, role: string) => q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,$4)`, [tA, c, user, role])
  await mem(acme, u.pedro, 'ext_admin'); await mem(acme, u.tecnico, 'ext_technician'); await mem(acme, u.tecnico2, 'ext_technician'); await mem(acme, u.extviewer, 'ext_viewer')
  await mem(beta, u.otroLead, 'ext_admin')
  curso = (await q<{ id: string }>(`INSERT INTO public.safety_courses (tenant_id, title) VALUES ($1, 'Trabajo en altura') RETURNING id`, [tA]))[0].id
})
afterAll(async () => { await db.close() })

describe('alertas de vencimiento de cursos', () => {
  it('avisa a 30, 7 días y vencido, con el texto correcto', async () => {
    await wipe()
    await done(u.tecnico, 30)
    await done(u.tecnico2, 7)
    expect(await gen()).toBe(2)
    expect(await inbox(u.tecnico)).toEqual(['Curso por vencer (30 días): Trabajo en altura'])
    expect(await inbox(u.tecnico2)).toEqual(['Curso por vencer (7 días): Trabajo en altura'])
    await wipe()
    await done(u.tecnico, -1)
    await gen()
    expect(await inbox(u.tecnico)).toEqual(['Curso vencido: Trabajo en altura'])
  })
  it('límites: 31 días no avisa; 30 sí; 8 días es de 30; 0 días es de 7; ayer es vencido', async () => {
    for (const [offset, expected] of [[31, null], [30, 'd30'], [8, 'd30'], [7, 'd7'], [0, 'd7'], [-1, 'expired']] as const) {
      await wipe()
      await asSuperuser(db)
      await q(`DELETE FROM public.course_alerts`)
      await done(u.tecnico, offset)
      await gen()
      const k = await q<{ kind: string }>(`SELECT kind FROM public.course_alerts`)
      expect(k.map((x) => x.kind)).toEqual(expected ? [expected] : [])
    }
  })
  it('es idempotente: correr dos veces no repite', async () => {
    await wipe()
    await asSuperuser(db); await q(`DELETE FROM public.course_alerts`)
    await done(u.tecnico, 5)
    expect(await gen()).toBe(1)
    expect(await gen()).toBe(0)
    expect((await inbox(u.tecnico)).length).toBe(1)
  })
  it('al acercarse la fecha avisa de nuevo con la siguiente etapa', async () => {
    await wipe()
    await asSuperuser(db); await q(`DELETE FROM public.course_alerts`)
    await done(u.tecnico, 20)
    await gen()
    await q(`UPDATE public.safety_completions SET expires_at = current_date + 3`)
    expect(await gen()).toBe(1)
    expect((await inbox(u.tecnico)).sort()).toEqual(['Curso por vencer (30 días): Trabajo en altura', 'Curso por vencer (7 días): Trabajo en altura'])
  })
  it('avisa a la persona y al responsable de su proveedor, no a otros', async () => {
    await wipe()
    await asSuperuser(db); await q(`DELETE FROM public.course_alerts`)
    await done(u.tecnico, 10)
    await gen()
    expect((await inbox(u.tecnico)).length).toBe(1)
    expect((await inbox(u.pedro)).length).toBe(1)
    for (const who of ['tecnico2', 'extviewer', 'otroLead', 'ana'] as const) expect(await inbox(u[who])).toEqual([])
  })
  it('si la persona es el propio responsable recibe un solo aviso', async () => {
    await wipe()
    await asSuperuser(db); await q(`DELETE FROM public.course_alerts`)
    await done(u.pedro, 10)
    await gen()
    expect((await inbox(u.pedro)).length).toBe(1)
  })
  it('una renovación reemplaza a la vencida: no avisa', async () => {
    await wipe()
    await asSuperuser(db); await q(`DELETE FROM public.course_alerts`)
    await done(u.tecnico, -10, { ago: '400 days' })
    await done(u.tecnico, 200, { ago: '1 day' })
    expect(await gen()).toBe(0)
  })
  it('no avisa de intentos reprobados, cursos sin vigencia, cursos inactivos ni personas sin curso', async () => {
    await wipe()
    await asSuperuser(db); await q(`DELETE FROM public.course_alerts`)
    await done(u.tecnico, 5, { passed: false })
    await done(u.tecnico2, null)
    const inactivo = (await q<{ id: string }>(`INSERT INTO public.safety_courses (tenant_id, title, active) VALUES ($1,'Viejo',false) RETURNING id`, [tA]))[0].id
    await done(u.tecnico, 5, { course: inactivo })
    expect(await gen()).toBe(0)
  })
  it('un intento reprobado posterior no oculta la aprobación vigente (se avisa de la aprobada)', async () => {
    await wipe()
    await asSuperuser(db); await q(`DELETE FROM public.course_alerts`)
    await done(u.tecnico, 5, { ago: '10 days' })
    await done(u.tecnico, 5, { passed: false, ago: '1 day' })
    expect(await gen()).toBe(1)
  })
  it('solo el servicio puede generarlas', async () => {
    for (const id of [u.ana, u.pedro, null]) {
      await asUser(db, id)
      await expect(q(`SELECT public.generate_course_alerts()`)).rejects.toThrow()
    }
    await asUser(db, u.ana)
    await expect(q(`SELECT * FROM public.course_alerts`)).rejects.toThrow()
  })
})
