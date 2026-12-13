import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'otro' | 'ajeno'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, beta: string, w1: string, w2: string, wOpen: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null) => asUser(db, w ? u[w] : null)
const rate = (who: Who, w: string, qa = 4, pu = 5, sa = 3, c = 'Bien') => as(who).then(() => q(`SELECT public.rate_work($1,$2,$3,$4,$5)`, [w, qa, pu, sa, c]))
const work = async (tenant: string, company: string, title: string, status: string) =>
  (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title, status, completed_at) VALUES ($1,$2,$3,$4, CASE WHEN $4='completed' THEN now() END) RETURNING id`, [tenant, company, title, status]))[0].id

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'pedro', 'tecnico', 'otro', 'ajeno'] as const) u[n] = await createUser(db, n)
  await as('ana')
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('otro')
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'coordinator'), ($1,$3,'viewer')`, [tA, u.coord, u.viewer])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  const other = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Otro prov') RETURNING id`, [tA]))[0].id
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Beta') RETURNING id`, [tB]))[0].id
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,'ext_admin'), ($1,$2,$4,'ext_technician')`, [tA, acme, u.pedro, u.tecnico])
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,'ext_admin')`, [tB, beta, u.ajeno])
  w1 = await work(tA, acme, 'Cambio de bomba', 'completed')
  w2 = await work(tA, other, 'Pintura', 'completed')
  wOpen = await work(tA, acme, 'Aún abierto', 'in_progress')
})
afterAll(async () => { await db.close() })

describe('evaluar un trabajo', () => {
  it('admin y coordinador pueden; lector, proveedor, técnico y ajenos no', async () => {
    await rate('coord', w1)
    for (const who of ['viewer', 'pedro', 'tecnico', 'ajeno', 'otro'] as const) {
      await expect(rate(who, w1)).rejects.toThrow('permiso')
    }
    await expect(as(null).then(() => q(`SELECT public.rate_work($1,4,4,4,'')`, [w1]))).rejects.toThrow()
  })
  it('solo trabajos completados', async () => {
    await expect(rate('ana', wOpen)).rejects.toThrow('completados')
  })
  it('valida 1 a 5 en cada criterio y el comentario', async () => {
    for (const bad of [[0, 3, 3], [6, 3, 3], [3, 0, 3], [3, 6, 3], [3, 3, 0], [3, 3, 6]]) {
      await expect(rate('ana', w2, bad[0], bad[1], bad[2])).rejects.toThrow('1 a 5')
    }
    await expect(as('ana').then(() => q(`SELECT public.rate_work($1,NULL,3,3,'')`, [w2]))).rejects.toThrow('1 a 5')
    await expect(rate('ana', w2, 3, 3, 3, 'x'.repeat(1001))).rejects.toThrow('1000')
    await rate('ana', w2, 1, 1, 1, 'x'.repeat(1000))
    await rate('ana', w2, 5, 5, 5, '')
  })
  it('evaluar de nuevo corrige la evaluación, no la duplica', async () => {
    await rate('ana', w1, 2, 2, 2, 'Mal')
    await rate('ana', w1, 4, 5, 3, 'Bien')
    await asSuperuser(db)
    const r = await q(`SELECT quality, comment FROM public.work_ratings WHERE work_request_id = $1`, [w1])
    expect(r).toEqual([{ quality: 4, comment: 'Bien' }])
  })
  it('un trabajo de otra empresa no se puede evaluar', async () => {
    await asSuperuser(db)
    const wb = await work(tB, beta, 'Trabajo B', 'completed')
    await expect(rate('ana', wb)).rejects.toThrow('permiso')
    await expect(rate('coord', '00000000-0000-0000-0000-000000000000')).rejects.toThrow('permiso')
  })
  it('avisa al responsable del proveedor solo la primera vez', async () => {
    await asSuperuser(db)
    const n = async () => { await asSuperuser(db); return (await q(`SELECT 1 FROM public.notifications WHERE user_id = $1 AND title LIKE 'Nueva evaluación%'`, [u.pedro])).length }
    const before = await n()
    await rate('ana', w1, 5, 5, 5)
    expect(await n()).toBe(before) // ya estaba evaluado: es una corrección
    expect(before).toBeGreaterThan(0)
    await asSuperuser(db)
    const w3 = await work(tA, acme, 'Nuevo', 'completed')
    await rate('ana', w3)
    expect(await n()).toBe(before + 1)
    await asSuperuser(db)
    const t = await q(`SELECT 1 FROM public.notifications WHERE user_id = $1`, [u.tecnico])
    expect(t).toHaveLength(0) // el técnico no recibe el aviso
  })
})

describe('consultas', () => {
  it('pendientes de evaluar: solo admin y coordinador', async () => {
    await asSuperuser(db)
    await work(tA, acme, 'Pendiente X', 'completed')
    await as('coord')
    const p = await q<{ title: string }>(`SELECT title FROM public.unrated_work($1)`, [tA])
    expect(p.map((x) => x.title)).toEqual(['Pendiente X'])
    for (const who of ['viewer', 'pedro', 'otro'] as const) {
      await as(who)
      await expect(q(`SELECT * FROM public.unrated_work($1)`, [tA])).rejects.toThrow('Sin acceso')
    }
  })
  it('resumen: promedios por proveedor, ordenados de mejor a peor', async () => {
    await as('viewer')
    const s = await q<{ company_name: string; ratings: number; overall: string }>(`SELECT company_name, ratings, overall FROM public.rating_summary($1)`, [tA])
    expect(s.map((x) => x.company_name)).toEqual(['Otro prov', 'Acme']) // 5.00 contra 4.50
    expect(s.map((x) => x.ratings)).toEqual([1, 2])
    expect(s.map((x) => x.overall)).toEqual(['5.00', '4.50'])
    const acmeRow = (await q<{ quality: string }>(`SELECT quality FROM public.rating_summary($1) WHERE company_name = 'Acme'`, [tA]))[0]
    expect(acmeRow.quality).toBe('4.50') // (4 + 5) / 2 de las dos evaluaciones de Acme
  })
  it('el responsable del proveedor ve solo lo suyo', async () => {
    await as('pedro')
    const s = await q<{ company_name: string }>(`SELECT company_name FROM public.rating_summary($1)`, [tA])
    expect(s.map((x) => x.company_name)).toEqual(['Acme'])
    const l = await q<{ company_name: string }>(`SELECT company_name FROM public.list_work_ratings($1)`, [tA])
    expect(new Set(l.map((x) => x.company_name))).toEqual(new Set(['Acme']))
  })
  it('técnico, lector externo y ajenos no ven nada', async () => {
    for (const who of ['tecnico', 'otro', 'ajeno'] as const) {
      await as(who)
      await expect(q(`SELECT * FROM public.rating_summary($1)`, [tA])).rejects.toThrow('Sin acceso')
      await expect(q(`SELECT * FROM public.list_work_ratings($1)`, [tA])).rejects.toThrow('Sin acceso')
    }
  })
  it('el responsable de otro proveedor no ve estas evaluaciones aunque pida la empresa', async () => {
    await asSuperuser(db)
    await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, (SELECT id FROM public.external_companies WHERE name='Otro prov'), $2, 'ext_admin')`, [tA, u.ajeno])
    await as('ajeno')
    const l = await q<{ company_name: string }>(`SELECT company_name FROM public.list_work_ratings($1, $2)`, [tA, acme])
    expect(l).toHaveLength(0)
  })
  it('el historial se puede filtrar por proveedor', async () => {
    await as('ana')
    const l = await q<{ company_name: string }>(`SELECT company_name FROM public.list_work_ratings($1, $2)`, [tA, acme])
    expect(l.length).toBeGreaterThan(0)
    expect(new Set(l.map((x) => x.company_name))).toEqual(new Set(['Acme']))
  })
  it('la tabla no se toca directo', async () => {
    await as('ana')
    await expect(q(`SELECT * FROM public.work_ratings`)).rejects.toThrow()
    await expect(q(`DELETE FROM public.work_ratings`)).rejects.toThrow()
  })
})
