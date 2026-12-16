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
let mOtro: string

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
const events = async (w: string) => {
  await asSuperuser()
  return q<{ kind: string; note: string; actor_id: string | null }>(`SELECT kind, note, actor_id FROM public.work_events WHERE request_id = $1 AND kind IN ('comment', 'qss_comment') ORDER BY created_at, id`, [w])
}
const outbox = async () => {
  await asSuperuser()
  return q<{ action: string; payload: any; state: string }>(`SELECT action, payload, state FROM public.qss_outbox WHERE action LIKE 'comment:%' ORDER BY created_at, action`)
}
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
  mOtro = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, acme, u.otro]))[0].id
})
afterAll(async () => { await db.close() })

describe('comentarios en el trabajo', () => {
  it('quién puede comentar: personal, responsable y técnico asignado; no otro técnico, otro proveedor ni quien no tiene acceso', async () => {
    await connect(false)
    const w = await offered('70')
    for (const who of ['ana', 'coord', 'pedro', 'tecnico'] as const) {
      await asUser(u[who])
      await q(`SELECT public.add_work_comment($1, $2)`, [w, `Hola de ${who}`])
    }
    for (const who of ['otro', 'ajeno'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.add_work_comment($1, 'No debería')`, [w])).rejects.toThrow(/Sin acceso/)
    }
    await asUser(null)
    await expect(q(`SELECT public.add_work_comment($1, 'Anónimo')`, [w])).rejects.toThrow()
    expect((await events(w)).map((e) => e.note)).toEqual(['Hola de ana', 'Hola de coord', 'Hola de pedro', 'Hola de tecnico'])
    expect(mOtro).toBeTruthy()
  })

  it('valida el texto: vacío o de más de 1000 caracteres se rechaza', async () => {
    const w = await offered('71')
    await asUser(u.coord)
    await expect(q(`SELECT public.add_work_comment($1, '   ')`, [w])).rejects.toThrow(/entre 1 y 1000/)
    await expect(q(`SELECT public.add_work_comment($1, $2)`, [w, 'x'.repeat(1001)])).rejects.toThrow(/entre 1 y 1000/)
  })

  it('avisa a la otra parte: el proveedor al personal y el personal al proveedor', async () => {
    const w = await offered('72')
    await asUser(u.tecnico)
    await q(`SELECT public.add_work_comment($1, 'Ya llegué a planta')`, [w])
    expect((await notes(u.coord)).some((n) => n.title.startsWith('Nuevo comentario'))).toBe(true)
    await asUser(u.coord)
    await q(`SELECT public.add_work_comment($1, 'Perfecto, avisa al terminar')`, [w])
    expect((await notes(u.tecnico)).some((n) => n.title.startsWith('Nuevo comentario'))).toBe(true)
    expect((await notes(u.pedro)).some((n) => n.title.startsWith('Nuevo comentario'))).toBe(true)
    expect((await notes(u.otro)).length).toBe(0)
  })
})

describe('comentarios hacia QSS', () => {
  it('con la escritura desactivada no se encola nada', async () => {
    await connect(false)
    const w = await offered('73')
    await asUser(u.tecnico)
    await q(`SELECT public.add_work_comment($1, 'Sin escritura')`, [w])
    expect((await outbox()).filter((o) => o.payload.body === 'Sin escritura')).toHaveLength(0)
  })

  it('con la escritura activada se encola un envío por comentario, con el autor', async () => {
    await connect(true)
    const w = await offered('74')
    await asUser(u.tecnico)
    await q(`SELECT public.add_work_comment($1, 'Primero')`, [w])
    await q(`SELECT public.add_work_comment($1, 'Segundo')`, [w])
    const rows = (await outbox()).filter((o) => ['Primero', 'Segundo'].includes(o.payload.body))
    expect(rows).toHaveLength(2)
    expect(rows[0].action).toMatch(/^comment:[0-9a-f-]{36}$/)
    expect(rows[0].action).not.toBe(rows[1].action)
    expect(rows[0].state).toBe('pending')
    expect(typeof rows[0].payload.author).toBe('string')
  })

  it('un trabajo que no viene de QSS no encola nada', async () => {
    await asUser(u.coord)
    const w = (await q<{ id: string }>(`SELECT public.create_work_request($1, 'Manual', '', '', 'normal', NULL, ARRAY[]::text[], '') AS id`, [acme]))[0].id
    await q(`SELECT public.add_work_comment($1, 'Comentario manual')`, [w])
    expect((await outbox()).filter((o) => o.payload.body === 'Comentario manual')).toHaveLength(0)
  })

  it('el servidor los toma con los datos para enviar', async () => {
    const claimed = await svc(`SELECT * FROM public.qss_outbox_claim(50)`)
    const c = claimed.filter((r: any) => String(r.action).startsWith('comment:'))
    expect(c.length).toBeGreaterThanOrEqual(2)
    expect(c[0]).toMatchObject({ base_url: 'https://qss.example.com', api_key_enc: 'v1:aaa:bbb:ccc' })
    expect(typeof c[0].payload.body).toBe('string')
  })
})

describe('comentarios desde QSS', () => {
  it('aparecen en el historial del trabajo con su autor, avisan al proveedor y no se duplican', async () => {
    await connect(true)
    const w = await offered('75')
    const data = { orderId: '75', body: 'Favor de traer bloqueo y etiquetado', authorName: 'Marta Ruiz' }
    expect(await ingest('cm-1', 'work_order.commented', data)).toBe('applied')
    expect(await ingest('cm-1', 'work_order.commented', data)).toBe('duplicate')
    const ev = await events(w)
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ kind: 'qss_comment', actor_id: null, note: '[QSS · Marta Ruiz] Favor de traer bloqueo y etiquetado' })
    expect((await notes(u.tecnico)).some((n) => n.title.startsWith('Comentario de QSS'))).toBe(true)
    // No genera un envío de vuelta a QSS (sería un ciclo).
    expect((await outbox()).filter((o) => String(o.payload.body ?? '').includes('bloqueo'))).toHaveLength(0)
  })

  it('se ignoran los de órdenes desconocidas o no ofrecidas, sin texto, o de empresas sin conexión', async () => {
    expect(await ingest('cm-2', 'work_order.commented', { orderId: 'no-existe', body: 'Hola', authorName: 'X' })).toBe('ignored')
    await ingest('cm-3-o', 'work_order.created', { orderId: '76', folio: 'OT-76', title: 'Sin ofrecer' })
    expect(await ingest('cm-3', 'work_order.commented', { orderId: '76', body: 'Hola', authorName: 'X' })).toBe('ignored')
    const w = await offered('77')
    expect(await ingest('cm-4', 'work_order.commented', { orderId: '77', body: '   ', authorName: 'X' })).toBe('ignored')
    expect(await events(w)).toHaveLength(0)
  })

  it('el cuerpo se recorta y el autor por omisión es QSS', async () => {
    const w = await offered('78')
    await ingest('cm-5', 'work_order.commented', { orderId: '78', body: 'y'.repeat(2000) })
    const ev = await events(w)
    expect(ev[0].note.startsWith('[QSS · QSS] ')).toBe(true)
    expect(ev[0].note.length).toBeLessThanOrEqual(1000)
  })
})

describe('evidencias hacia QSS', () => {
  const addEvidence = async (w: string, file: string, mime = 'image/jpeg', size = 1000, caption = 'Sello nuevo') => {
    await asSuperuser()
    await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tA}/${acme}/${file}`, u.tecnico])
    await asUser(u.tecnico)
    return (await q<{ id: string }>(`SELECT public.work_add_evidence($1, $2, $3, $4, $5, $6) AS id`, [w, `${tA}/${acme}/${file}`, file, mime, size, caption]))[0].id
  }
  const evOutbox = async () => {
    await asSuperuser()
    return q<{ action: string; payload: any }>(`SELECT action, payload FROM public.qss_outbox WHERE action LIKE 'evidence:%' ORDER BY created_at, action`)
  }
  const start = async (w: string) => {
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
  }

  it('con la escritura activada cada evidencia se encola con sus datos y el autor', async () => {
    await connect(true)
    const w = await offered('80')
    await start(w)
    const id = await addEvidence(w, 'sello.jpg')
    await addEvidence(w, 'manual.pdf', 'application/pdf', 3_000_000, 'Manual')
    const rows = (await evOutbox()).filter((r) => ['sello.jpg', 'manual.pdf'].includes(r.payload.name))
    expect(rows).toHaveLength(2)
    expect(rows[0].action).toBe(`evidence:${id}`)
    expect(rows[0].payload).toMatchObject({ path: `${tA}/${acme}/sello.jpg`, name: 'sello.jpg', mime: 'image/jpeg', size: 1000, caption: 'Sello nuevo' })
    expect(typeof rows[0].payload.author).toBe('string')
  })

  it('con la escritura desactivada, o en un trabajo que no viene de QSS, no se encola nada', async () => {
    await connect(false)
    const w = await offered('81')
    await start(w)
    await addEvidence(w, 'sin-escritura.jpg')
    await connect(true)
    await asUser(u.coord)
    const manual = (await q<{ id: string }>(`SELECT public.create_work_request($1, 'Manual 2', '', '', 'normal', NULL, ARRAY[]::text[], '') AS id`, [acme]))[0].id
    await q(`SELECT public.assign_work_request($1, $2)`, [manual, mTec])
    await start(manual)
    await addEvidence(manual, 'manual-sin-qss.jpg')
    const names = (await evOutbox()).map((r) => r.payload.name)
    expect(names).not.toContain('sin-escritura.jpg')
    expect(names).not.toContain('manual-sin-qss.jpg')
  })
})
