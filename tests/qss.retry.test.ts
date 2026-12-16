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

const failRow = async (w: string, action: string) => {
  await asSuperuser()
  const o = (await q<{ id: string; qss_order_id: string }>(`SELECT id, qss_order_id FROM public.qss_orders WHERE work_request_id = $1`, [w]))[0]
  return (await q<{ id: string }>(
    `INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, state, attempts, last_error, claimed_at)
     VALUES ($1, $2, $3, $4, 'sending', 5, 'QSS respondió 500', now()) RETURNING id`, [tA, w, o.id, action]))[0].id
}
const staffNotes = async () => {
  await asSuperuser()
  return q<{ user_id: string }>(`SELECT user_id FROM public.notifications WHERE title = 'No se pudo enviar un cambio a QSS'`)
}
const rows = async () => {
  await asSuperuser()
  return q<{ action: string; state: string; attempts: number; last_error: string | null }>(`SELECT action, state, attempts, last_error FROM public.qss_outbox ORDER BY action`)
}

describe('reintento de envíos a QSS', () => {
  it('al agotarse un envío se avisa una vez al personal; reintentar lo vuelve a poner en cola', async () => {
    await connect(true)
    const w = await offered('100')
    const id = await failRow(w, 'start')
    expect(await staffNotes()).toHaveLength(0)
    await svc(`SELECT public.qss_outbox_result($1, 'QSS respondió 500')`, [id])
    const n = await staffNotes()
    expect(n.length).toBeGreaterThan(0)
    await svc(`SELECT public.qss_outbox_result($1, 'QSS respondió 500')`, [id])
    expect(await staffNotes()).toHaveLength(n.length)

    await asUser(u.ana)
    expect((await q(`SELECT public.qss_outbox_retry($1) AS n`, [tA]))[0].n).toBe(1)
    const r = (await rows()).find((x) => x.action === 'start')!
    expect(r).toMatchObject({ state: 'pending', attempts: 0, last_error: null })
    const claimed = await svc(`SELECT * FROM public.qss_outbox_claim(10)`)
    expect(claimed.map((c: any) => c.action)).toContain('start')
  })

  it('solo el administrador reintenta; no toca envíos pendientes ni de otra empresa', async () => {
    await connect(true)
    const w = await offered('101')
    await failRow(w, 'complete')
    for (const who of ['coord', 'pedro', 'tecnico', 'ajeno'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.qss_outbox_retry($1)`, [tA])).rejects.toThrow(/No tienes permiso/)
    }
    await asUser(u.ana)
    await q(`SELECT public.qss_outbox_retry($1)`, [tA])
    const after = await rows()
    expect(after.filter((x) => x.state === 'failed')).toHaveLength(0)
    await asUser(u.ana)
    expect((await q(`SELECT public.qss_outbox_retry($1) AS n`, [tA]))[0].n).toBe(0)
  })
})
