import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'pedro' | 'tecnico' | 'otro' | 'ajeno'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string
let acme: string
let otraEmpresa: string
let mTec: string

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const svc = async <T = any>(sql: string, p: unknown[] = []) => {
  await asSuperuser()
  await db.exec('SET ROLE service_role')
  try {
    return await q<T>(sql, p)
  } finally {
    await db.exec('RESET ROLE')
  }
}
const ingest = async (delivery: string, event: string, data: Record<string, unknown>) =>
  (await svc<{ o: string }>(`SELECT public.qss_ingest($1, $2, $3, $4::jsonb) AS o`, [tA, delivery, event, JSON.stringify(data)]))[0].o
const connect = (writeback: boolean) =>
  svc(`SELECT public.qss_connection_upsert($1, 'https://qss.example.com', 'v1:aaa:bbb:ccc', 'v1:ddd:eee:fff', $2, $3)`, [tA, writeback, u.ana])
const notes = async (userId: string) => {
  await asSuperuser()
  return q<{ title: string }>(`SELECT title FROM public.notifications WHERE user_id = $1 ORDER BY created_at`, [userId])
}
const offered = async (qssId: string) => {
  await ingest(`c-${qssId}`, 'work_order.created', { orderId: qssId, folio: `OT-${qssId}`, title: `Cambiar rodamiento ${qssId}`, orderType: 'corrective', priority: 'high', equipmentCode: 'COMP-01', equipmentName: 'Compresor' })
  await asSuperuser()
  const id = (await q<{ id: string }>(`SELECT id FROM public.qss_orders WHERE qss_order_id = $1 AND tenant_id = $2`, [qssId, tA]))[0].id
  await asUser(u.coord)
  const w = (await q<{ w: string }>(`SELECT public.offer_qss_order($1, $2) AS w`, [id, acme]))[0].w
  await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
  return w
}

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'pedro', 'tecnico', 'otro', 'ajeno'] as const) u[n] = await createUser(db, n)
  await asUser(u.ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator')`, [tA, u.coord])
  const mk = async (name: string) => (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, $2) RETURNING id`, [tA, name]))[0].id
  acme = await mk('Acme')
  otraEmpresa = await mk('Otra')
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin'), ($1, $4, $5, 'ext_admin')`, [tA, acme, u.pedro, otraEmpresa, u.ajeno])
  mTec = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, acme, u.tecnico]))[0].id
})
afterAll(async () => { await db.close() })

const submit = async (w: string) => {
  await asUser(u.tecnico)
  await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
  await q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])
  await asSuperuser()
  await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tA}/${acme}/${w}.jpg`, u.tecnico])
  await asUser(u.tecnico)
  await q(`SELECT public.work_add_evidence($1, $2, 'f.jpg', 'image/jpeg', 100, '')`, [w, `${tA}/${acme}/${w}.jpg`])
  await q(`SELECT public.submit_work_report($1, 'Trabajo terminado sin novedades', '[]'::jsonb, 'Luis', 'data:image/png;base64,AAAA')`, [w])
}
const state = async (w: string) => {
  await asSuperuser()
  return (await q<{ status: string; completed_at: string | null }>(`SELECT status, completed_at FROM public.work_requests WHERE id = $1`, [w]))[0]
}
const writeOutbox = async (w: string) => {
  await asSuperuser()
  return q<{ action: string }>(`SELECT action FROM public.qss_outbox WHERE work_request_id = $1 AND action IN ('complete', 'start')`, [w])
}
const review = (id: string, decision: string, comment = '') =>
  ingest(`r-${id}-${decision}-${comment.length}`, 'work_order.reviewed', { orderId: id, decision, comment, reviewerName: 'Marta Supervisor' })

describe('cierre hecho en QSS', () => {
  it('aprobar en QSS cierra el trabajo entregado, avisa al técnico y no lo devuelve a QSS', async () => {
    await connect(true)
    const w = await offered('90')
    await submit(w)
    expect((await state(w)).status).toBe('submitted')
    const before = (await writeOutbox(w)).map((r) => r.action)
    expect(await review('90', 'approved')).toBe('applied')
    const s = await state(w)
    expect(s.status).toBe('completed')
    expect(s.completed_at).not.toBeNull()
    expect((await writeOutbox(w)).map((r) => r.action)).toEqual(before)
    expect((await notes(u.tecnico)).map((n) => n.title).join('|')).toContain('Trabajo aprobado: Cambiar rodamiento 90')
    await asSuperuser()
    const ev = await q<{ note: string }>(`SELECT note FROM public.work_events WHERE request_id = $1 AND kind = 'review_approved'`, [w])
    expect(ev[0].note).toContain('Marta Supervisor')
    expect((await q(`SELECT decision FROM public.work_reports WHERE request_id = $1`, [w]))[0].decision).toBe('approved')
  })

  it('devolver en QSS manda el trabajo a corrección con la nota, y el proveedor puede volver a entregar', async () => {
    await connect(true)
    const w = await offered('91')
    await submit(w)
    expect(await review('91', 'rejected', 'Falta apretar la brida')).toBe('applied')
    expect((await state(w)).status).toBe('rework')
    await asSuperuser()
    expect((await q(`SELECT review_note, decision FROM public.work_reports WHERE request_id = $1`, [w]))[0]).toMatchObject({ review_note: 'Falta apretar la brida', decision: 'rejected' })
    expect((await notes(u.tecnico)).map((n) => n.title).join('|')).toContain('Trabajo con correcciones: Cambiar rodamiento 91')
  })

  it('devolver sin comentario usa un texto por defecto', async () => {
    await connect(true)
    const w = await offered('92')
    await submit(w)
    await review('92', 'rejected')
    await asSuperuser()
    expect((await q(`SELECT review_note FROM public.work_reports WHERE request_id = $1`, [w]))[0].review_note).toMatch(/QSS devolvió/)
  })

  it('si el proveedor aún no entrega el reporte solo se avisa al personal; si ya está cerrado no cambia nada', async () => {
    await connect(true)
    const w = await offered('93')
    expect(await review('93', 'approved')).toBe('applied')
    expect((await state(w)).status).toBe('assigned')
    expect((await notes(u.coord)).map((n) => n.title).join('|')).toContain('QSS aprobó el cierre de OT-93')
    const w2 = await offered('94')
    await submit(w2)
    await review('94', 'approved')
    await review('94', 'rejected', 'Tarde')
    expect((await state(w2)).status).toBe('completed')
  })

  it('un evento repetido, una decisión inválida o una orden desconocida se ignoran', async () => {
    await connect(true)
    const w = await offered('95')
    await submit(w)
    expect(await review('95', 'maybe')).toBe('ignored')
    expect(await review('no-existe', 'approved')).toBe('ignored')
    expect(await ingest('dup-1', 'work_order.reviewed', { orderId: '95', decision: 'approved' })).toBe('applied')
    expect(await ingest('dup-1', 'work_order.reviewed', { orderId: '95', decision: 'approved' })).toBe('duplicate')
    expect((await state(w)).status).toBe('completed')
  })
})
