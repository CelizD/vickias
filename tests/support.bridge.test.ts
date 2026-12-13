import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

let db: PGlite
const u = {} as Record<'ana' | 'pedro' | 'otro' | 'nadie', string>
let tA = ''
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: keyof typeof u | null) => asUser(db, w ? u[w] : null)
const create = async (w: keyof typeof u | null, t = tA, subject = 'No carga el módulo', module = 'otro', desc = 'Se queda en blanco al abrir.') => {
  await as(w)
  return (await q<{ id: string }>(`SELECT public.create_support_request($1,$2,$3,$4) AS id`, [t, subject, module, desc]))[0].id
}
const sup = async <T = any>(sql: string, p: unknown[] = []) => { await asSuperuser(db); return q<T>(sql, p) }
const svc = async () => { await asSuperuser(db); await db.exec('SET ROLE service_role') }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'pedro', 'otro', 'nadie'] as const) u[n] = await createUser(db, n)
  await as('ana'); tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('otro'); await q(`SELECT public.create_tenant('Empresa B', 'empresa-b')`)
  await asSuperuser(db)
  const c = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,'ext_viewer')`, [tA, c, u.pedro])
})
afterAll(async () => { await db.close() })

describe('soporte unificado (puente)', () => {
  it('lo pide cualquier miembro: personal y hasta el lector externo', async () => {
    expect(await create('ana')).toBeTruthy()
    expect(await create('pedro')).toBeTruthy()
  })
  it('no lo pide quien no es de la empresa, ni sin sesión', async () => {
    for (const w of ['otro', 'nadie', null] as const) await expect(create(w)).rejects.toThrow()
    await as('ana')
    await expect(q(`SELECT public.create_support_request(NULL,'asunto','otro','descripcion')`)).rejects.toThrow(/permiso/)
  })
  it('valida asunto, descripción y módulo', async () => {
    await expect(create('ana', tA, 'ab')).rejects.toThrow(/asunto/)
    await expect(create('ana', tA, 'Asunto ok', 'otro', 'abc')).rejects.toThrow(/descripción/)
    await expect(create('ana', tA, 'Asunto ok', 'hackeo')).rejects.toThrow()
    expect(await create('ana', tA, '  Con espacios  ', '')).toBeTruthy() // módulo vacío = otro
  })
  it('máximo 10 por día por persona', async () => {
    await asSuperuser(db); await q(`DELETE FROM public.support_requests WHERE user_id = $1`, [u.ana])
    for (let i = 0; i < 10; i++) await create('ana')
    await expect(create('ana')).rejects.toThrow(/límite/)
    expect(await create('pedro')).toBeTruthy() // el límite es por persona
    await asSuperuser(db); await q(`DELETE FROM public.support_requests`)
  })
  it('cada quien ve solo sus reportes', async () => {
    await create('ana', tA, 'Reporte de Ana'); await create('pedro', tA, 'Reporte de Pedro')
    await as('ana')
    expect((await q(`SELECT subject FROM public.list_support_requests($1)`, [tA])).map((r: any) => r.subject)).toEqual(['Reporte de Ana'])
    await as('pedro')
    expect((await q(`SELECT subject FROM public.list_support_requests($1)`, [tA])).map((r: any) => r.subject)).toEqual(['Reporte de Pedro'])
    await as('otro')
    expect(await q(`SELECT * FROM public.list_support_requests($1)`, [tA])).toHaveLength(0)
    await as(null)
    await expect(q(`SELECT * FROM public.list_support_requests($1)`, [tA])).rejects.toThrow()
  })
  it('las funciones del servidor no las puede llamar ningún usuario ni anónimo', async () => {
    const id = await create('ana')
    for (const w of ['ana', null] as const) {
      await as(w)
      for (const sql of [
        `SELECT * FROM public.support_request_for_send('${u.ana}', '${id}')`,
        `SELECT public.support_mark_sent('${id}', 'TKT-1', 'new')`,
        `SELECT public.support_mark_failed('${id}')`,
        `SELECT * FROM public.support_requests_to_sync('${u.ana}')`,
        `SELECT public.support_apply_sync('${id}', 'closed', '[]')`,
      ]) await expect(q(sql), sql).rejects.toThrow(/permission denied/)
    }
    await as('ana')
    await expect(q(`SELECT * FROM public.support_requests`)).rejects.toThrow(/permission denied/)
  })
  it('envío: solo el dueño obtiene los datos; incluye empresa, nombre, correo y rol', async () => {
    const id = await create('ana', tA, 'Para enviar')
    const idP = await create('pedro', tA, 'Del proveedor')
    await svc()
    const r = await q<any>(`SELECT * FROM public.support_request_for_send($1,$2)`, [u.ana, id])
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ tenant_name: 'Empresa A', requester_name: 'ana', requester_email: 'ana@example.com', subject: 'Para enviar', qss_folio: null })
    expect(r[0].requester_role).toMatch(/^Personal/)
    expect(await q(`SELECT * FROM public.support_request_for_send($1,$2)`, [u.pedro, id])).toHaveLength(0)
    const rp = await q<any>(`SELECT * FROM public.support_request_for_send($1,$2)`, [u.pedro, idP])
    expect(rp[0].requester_role).toMatch(/^Proveedor/)
  })
  it('envío: aunque la cuenta no tenga fila en profiles, toma nombre y correo de auth.users', async () => {
    const id = await create('ana', tA, 'Sin perfil')
    await asSuperuser(db); await q(`DELETE FROM public.profiles WHERE id = $1`, [u.ana])
    await svc()
    const r = await q<any>(`SELECT * FROM public.support_request_for_send($1,$2)`, [u.ana, id])
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ requester_name: 'ana', requester_email: 'ana@example.com' })
    await asSuperuser(db); await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1,'ana@example.com','ana')`, [u.ana])
  })
  it('la migración 24 crea los perfiles que falten y es repetible', async () => {
    await asSuperuser(db); await q(`DELETE FROM public.profiles WHERE id = $1`, [u.nadie])
    const sql = (await import('node:fs')).readFileSync(`${__dirname}/../supabase/migrations/20261213000024_support_profile_fallback.sql`, 'utf8')
    await db.exec(sql); await db.exec(sql)
    expect(await q(`SELECT 1 FROM public.profiles WHERE id = $1`, [u.nadie])).toHaveLength(1)
  })
  it('mark_sent guarda folio y estado; mark_failed solo cuenta intentos mientras está en cola', async () => {
    const id = await create('ana', tA, 'Cola')
    await svc()
    await q(`SELECT public.support_mark_failed($1)`, [id])
    let r = (await sup<any>(`SELECT state, attempts, qss_folio FROM public.support_requests WHERE id=$1`, [id]))[0]
    expect(r).toMatchObject({ state: 'queued', attempts: 1, qss_folio: null })
    await q(`SELECT public.support_mark_sent($1,'TKT-0007','new')`, [id])
    await q(`SELECT public.support_mark_failed($1)`, [id])
    r = (await sup<any>(`SELECT state, attempts, qss_folio, qss_status FROM public.support_requests WHERE id=$1`, [id]))[0]
    expect(r).toMatchObject({ state: 'sent', attempts: 2, qss_folio: 'TKT-0007', qss_status: 'new' })
    await as('ana')
    const mine = await q<any>(`SELECT qss_folio, qss_status, state FROM public.list_support_requests($1) WHERE id = $2`, [tA, id])
    expect(mine[0]).toMatchObject({ qss_folio: 'TKT-0007', state: 'sent' })
  })
  it('sincronización: guarda respuestas, avisa solo con respuestas nuevas del staff y deja de sincronizar al cerrar', async () => {
    const id = await create('ana', tA, 'Sincroniza')
    await svc(); await q(`SELECT public.support_mark_sent($1,'TKT-0009','new')`, [id])
    expect((await q<any>(`SELECT id FROM public.support_requests_to_sync($1)`, [u.ana])).map((r) => r.id)).toContain(id)
    const you = { author: 'you', body: 'Se queda en blanco', at: '2026-12-13T10:00:00.000Z' }
    const staff = { author: 'staff', body: 'Ya lo revisamos', at: '2026-12-13T11:00:00.000Z' }
    await asSuperuser(db); await q(`DELETE FROM public.notifications WHERE user_id = $1`, [u.ana]); await svc()
    await q(`SELECT public.support_apply_sync($1,'in_progress',$2::jsonb)`, [id, JSON.stringify([you])])
    await asSuperuser(db)
    expect(await q(`SELECT 1 FROM public.notifications WHERE user_id = $1`, [u.ana])).toHaveLength(0) // sin respuesta del staff
    await svc(); await q(`SELECT public.support_apply_sync($1,'in_progress',$2::jsonb)`, [id, JSON.stringify([you, staff])])
    await asSuperuser(db)
    expect((await q<any>(`SELECT title, body FROM public.notifications WHERE user_id = $1`, [u.ana]))).toEqual([{ title: 'Respuesta de soporte', body: 'El soporte respondió tu reporte TKT-0009' }])
    await svc(); await q(`SELECT public.support_apply_sync($1,'in_progress',$2::jsonb)`, [id, JSON.stringify([you, staff])]) // igual: sin aviso nuevo
    await asSuperuser(db)
    expect(await q(`SELECT 1 FROM public.notifications WHERE user_id = $1`, [u.ana])).toHaveLength(1)
    await as('ana')
    const mine = (await q<any>(`SELECT qss_status, replies FROM public.list_support_requests($1) WHERE id = $2`, [tA, id]))[0]
    expect(mine.qss_status).toBe('in_progress')
    expect(mine.replies.map((r: any) => r.author)).toEqual(['you', 'staff'])
    await svc(); await q(`SELECT public.support_apply_sync($1,'closed',$2::jsonb)`, [id, JSON.stringify([you, staff])])
    expect((await q<any>(`SELECT id FROM public.support_requests_to_sync($1)`, [u.ana])).map((r) => r.id)).not.toContain(id)
  })
  it('apply_sync rechaza respuestas que no son una lista, ignora ids inexistentes y recorta textos', async () => {
    const id = await create('ana', tA, 'Recorte')
    await svc(); await q(`SELECT public.support_mark_sent($1,'TKT-0010','new')`, [id])
    await expect(q(`SELECT public.support_apply_sync($1,'new','{"a":1}'::jsonb)`, [id])).rejects.toThrow(/inválidas/)
    await q(`SELECT public.support_apply_sync($1,'new','[]'::jsonb)`, [crypto.randomUUID()])
    await q(`SELECT public.support_apply_sync($1,'new',$2::jsonb)`, [id, JSON.stringify([{ author: 'staff', body: 'x'.repeat(5000), at: '2026-12-13T10:00:00Z', extra: 'no' }])])
    const r = (await sup<any>(`SELECT replies FROM public.support_requests WHERE id=$1`, [id]))[0].replies[0]
    expect(r.body).toHaveLength(4000)
    expect(Object.keys(r).sort()).toEqual(['at', 'author', 'body'])
  })
  it('se incluyen en la exportación personal y se borran a los 2 años; no se mezclan con otra persona', async () => {
    await as('ana')
    const exp = (await q<any>(`SELECT public.export_my_data() AS d`))[0].d
    expect(exp.support_requests.length).toBeGreaterThan(0)
    expect(exp.support_requests.every((r: any) => r.subject !== 'Reporte de Pedro')).toBe(true)
    await asSuperuser(db)
    await q(`UPDATE public.support_requests SET created_at = now() - interval '800 days' WHERE subject = 'Reporte de Pedro'`)
    await q(`UPDATE public.support_requests SET created_at = now() - interval '100 days' WHERE id = (SELECT id FROM public.support_requests WHERE subject = 'Reporte de Ana' LIMIT 1)`)
    await db.exec('SET ROLE service_role')
    const out = (await q<any>(`SELECT public.retention_cleanup() AS r`))[0].r
    expect(out.support_requests).toBe(1)
    await asSuperuser(db)
    expect(await q(`SELECT 1 FROM public.support_requests WHERE subject = 'Reporte de Pedro'`)).toHaveLength(0)
    expect((await q(`SELECT 1 FROM public.support_requests WHERE subject = 'Reporte de Ana'`)).length).toBeGreaterThan(0) // 100 días: se conserva
  })
})
