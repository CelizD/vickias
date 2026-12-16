import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'beto' | 'pedro' | 'tecnico'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string
let tB: string
let acme: string
let acmeB: string
let mTec: string
let connA: string

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const asService = async () => {
  await asSuperuser()
  await db.exec('SET ROLE service_role')
}
const svc = async <T = any>(sql: string, p: unknown[] = []) => {
  await asService()
  try {
    return await q<T>(sql, p)
  } finally {
    await db.exec('RESET ROLE')
  }
}
const ingest = async (tenant: string, delivery: string, event: string, data: Record<string, unknown>) =>
  (await svc<{ o: string }>(`SELECT public.qss_ingest($1, $2, $3, $4::jsonb) AS o`, [tenant, delivery, event, JSON.stringify(data)]))[0].o
const order = (id: string, over: Record<string, unknown> = {}) => ({ orderId: id, folio: `OT-${id}`, title: `Cambiar rodamiento ${id}`, orderType: 'corrective', priority: 'high', equipmentCode: 'COMP-01', equipmentName: 'Compresor', ...over })
const orderRow = async (tenant: string, id: string) => {
  await asSuperuser()
  return (await q(`SELECT * FROM public.qss_orders WHERE tenant_id = $1 AND qss_order_id = $2`, [tenant, id]))[0]
}
const connect = (tenant: string, writeback: boolean) =>
  svc<{ id: string }>(`SELECT public.qss_connection_upsert($1, 'https://qss.example.com', 'v1:aaa:bbb:ccc', 'v1:ddd:eee:fff', $2, $3) AS id`, [tenant, writeback, u.ana])

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'beto', 'pedro', 'tecnico'] as const) u[n] = await createUser(db, n)
  await asUser(u.ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await asUser(u.beto)
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator'), ($1, $3, 'viewer')`, [tA, u.coord, u.viewer])
  const mk = async (tenant: string, name: string) => (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, $2) RETURNING id`, [tenant, name]))[0].id
  acme = await mk(tA, 'Acme')
  acmeB = await mk(tB, 'Acme B')
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [tA, acme, u.pedro])
  mTec = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, acme, u.tecnico]))[0].id
})

afterAll(async () => {
  await db.close()
})

describe('conexión y secretos', () => {
  it('sin conexión, los eventos se ignoran', async () => {
    expect(await ingest(tA, 'd0', 'work_order.created', order('1'))).toBe('ignored')
  })

  it('solo el servidor crea la conexión', async () => {
    for (const who of ['ana', 'coord', 'pedro'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.qss_connection_upsert($1, 'https://x.example.com', 'a', 'b', true, $2)`, [tA, u[who]])).rejects.toThrow(/permission denied/)
    }
    connA = (await connect(tA, false))[0].id
    expect(connA).toBeTruthy()
  })

  it('el administrador ve el estado pero jamás los secretos cifrados', async () => {
    await asUser(u.ana)
    expect((await q(`SELECT base_url, writeback, status FROM public.qss_connections`))[0]).toMatchObject({ base_url: 'https://qss.example.com', writeback: false, status: 'active' })
    await expect(q(`SELECT api_key_enc FROM public.qss_connections`)).rejects.toThrow(/permission denied/)
    await expect(q(`SELECT webhook_secret_enc FROM public.qss_connections`)).rejects.toThrow(/permission denied/)
    await expect(q(`SELECT * FROM public.qss_connections`)).rejects.toThrow(/permission denied/)
  })

  it('coordinadores, lectores, externos y otras empresas no ven la conexión', async () => {
    for (const who of ['coord', 'viewer', 'pedro', 'beto'] as const) {
      await asUser(u[who])
      expect(await q(`SELECT id FROM public.qss_connections`)).toHaveLength(0)
    }
    await asUser(null)
    await expect(q(`SELECT id FROM public.qss_connections`)).rejects.toThrow(/permission denied/)
  })

  it('nadie modifica la conexión desde el cliente', async () => {
    await asUser(u.ana)
    await expect(q(`UPDATE public.qss_connections SET base_url = 'https://evil.example.com'`)).rejects.toThrow(/permission denied/)
    await expect(q(`DELETE FROM public.qss_connections`)).rejects.toThrow(/permission denied/)
  })

  it('el receptor del webhook localiza la conexión por su identificador', async () => {
    const r = await svc(`SELECT * FROM public.qss_connection_for_webhook($1)`, [connA])
    expect(r[0]).toMatchObject({ tenant_id: tA, webhook_secret_enc: 'v1:ddd:eee:fff' })
    expect(await svc(`SELECT * FROM public.qss_connection_for_webhook(gen_random_uuid())`)).toHaveLength(0)
    await asUser(u.ana)
    await expect(q(`SELECT * FROM public.qss_connection_for_webhook($1)`, [connA])).rejects.toThrow(/permission denied/)
  })
})

describe('eventos de QSS', () => {
  it('OT creada: queda como abierta; el mismo evento dos veces se ignora', async () => {
    expect(await ingest(tA, 'd1', 'work_order.created', order('10'))).toBe('applied')
    expect(await ingest(tA, 'd1', 'work_order.created', order('10', { title: 'otro' }))).toBe('duplicate')
    expect(await orderRow(tA, '10')).toMatchObject({ state: 'open', folio: 'OT-10', title: 'Cambiar rodamiento 10', equipment_code: 'COMP-01' })
  })

  it('OT completada: se cierra y guarda la fecha', async () => {
    expect(await ingest(tA, 'd2', 'work_order.completed', order('10', { completedAt: '2026-12-13T10:00:00Z' }))).toBe('applied')
    expect(await orderRow(tA, '10')).toMatchObject({ state: 'completed' })
    expect(new Date((await orderRow(tA, '10')).completed_at).toISOString()).toBe('2026-12-13T10:00:00.000Z')
  })

  it('un evento atrasado no reabre una OT cerrada', async () => {
    await ingest(tA, 'd3', 'work_order.created', order('10', { title: 'Título tardío' }))
    expect((await orderRow(tA, '10')).state).toBe('completed')
  })

  it('la completada puede llegar antes que la creada', async () => {
    await ingest(tA, 'd4', 'work_order.completed', order('11'))
    await ingest(tA, 'd5', 'work_order.created', order('11'))
    expect((await orderRow(tA, '11')).state).toBe('completed')
  })

  it('ignora eventos desconocidos, sin identificador o con identificador enorme', async () => {
    expect(await ingest(tA, 'd6', 'equipment.stopped', order('12'))).toBe('ignored')
    expect(await ingest(tA, 'd7', 'work_order.created', { title: 'sin id' })).toBe('ignored')
    expect(await ingest(tA, 'd8', 'work_order.created', order('x'.repeat(200)))).toBe('ignored')
  })

  it('el barrido de respaldo no pisa datos con vacíos y se deduplica', async () => {
    expect(await ingest(tA, 'poll:20:open', 'work_order.sync', order('20'))).toBe('applied')
    expect(await ingest(tA, 'poll:20:open', 'work_order.sync', order('20'))).toBe('duplicate')
    await ingest(tA, 'poll:20:open2', 'work_order.sync', { orderId: '20', status: 'in_progress' })
    expect(await orderRow(tA, '20')).toMatchObject({ title: 'Cambiar rodamiento 20', state: 'open' })
    await ingest(tA, 'poll:20:completed', 'work_order.sync', { orderId: '20', status: 'completed' })
    expect((await orderRow(tA, '20')).state).toBe('completed')
    await ingest(tA, 'poll:21:cancelled', 'work_order.sync', { orderId: '21', status: 'cancelled' })
    expect((await orderRow(tA, '21')).state).toBe('closed')
  })

  it('solo el servidor puede registrar eventos', async () => {
    await asUser(u.ana)
    await expect(q(`SELECT public.qss_ingest($1, 'x', 'work_order.created', '{"orderId":"9"}'::jsonb)`, [tA])).rejects.toThrow(/permission denied/)
    await expect(q(`INSERT INTO public.qss_orders (tenant_id, qss_order_id) VALUES ($1, 'zz')`, [tA])).rejects.toThrow(/permission denied/)
  })

  it('las OT solo las ve el personal de esa empresa', async () => {
    for (const who of ['ana', 'coord', 'viewer'] as const) {
      await asUser(u[who])
      expect((await q(`SELECT 1 FROM public.qss_orders`)).length).toBeGreaterThan(0)
    }
    for (const who of ['pedro', 'tecnico', 'beto'] as const) {
      await asUser(u[who])
      expect(await q(`SELECT 1 FROM public.qss_orders`)).toHaveLength(0)
    }
  })

  it('los datos de una empresa no se mezclan con los de otra', async () => {
    await svc(`SELECT public.qss_connection_upsert($1, 'https://qss-b.example.com', 'a', 'b', false, $2)`, [tB, u.beto])
    await ingest(tB, 'b1', 'work_order.created', order('10', { title: 'De B' }))
    expect((await orderRow(tA, '10')).title).not.toBe('De B')
    expect((await orderRow(tB, '10')).title).toBe('De B')
  })
})

describe('ofrecer una OT a un externo', () => {
  it('el coordinador la ofrece: se crea la solicitud ligada, con prioridad y folio', async () => {
    await ingest(tA, 'o1', 'work_order.created', order('30', { priority: 'critical' }))
    await asSuperuser()
    const id = (await q<{ id: string }>(`SELECT id FROM public.qss_orders WHERE qss_order_id = '30'`))[0].id
    await asUser(u.coord)
    const w = (await q<{ w: string }>(`SELECT public.offer_qss_order($1, $2) AS w`, [id, acme]))[0].w
    await asUser(u.pedro)
    expect((await q(`SELECT title, priority, external_ref, status, location FROM public.work_requests WHERE id = $1`, [w]))[0])
      .toMatchObject({ title: 'Cambiar rodamiento 30', priority: 'urgent', external_ref: 'OT-30', status: 'open', location: 'COMP-01 Compresor' })
    await asUser(u.coord)
    expect((await q(`SELECT work_request_id FROM public.qss_orders WHERE id = $1`, [id]))[0].work_request_id).toBe(w)
    await expect(q(`SELECT public.offer_qss_order($1, $2)`, [id, acme])).rejects.toThrow(/ya fue ofrecida/)
  })

  it('no ofrece OT cerradas, ni sin permiso, ni a empresas de otra cuenta', async () => {
    await asSuperuser()
    const done = (await q<{ id: string }>(`SELECT id FROM public.qss_orders WHERE qss_order_id = '10' AND tenant_id = $1`, [tA]))[0].id
    await ingest(tA, 'o2', 'work_order.created', order('31'))
    await asSuperuser()
    const open = (await q<{ id: string }>(`SELECT id FROM public.qss_orders WHERE qss_order_id = '31'`))[0].id
    await asUser(u.coord)
    await expect(q(`SELECT public.offer_qss_order($1, $2)`, [done, acme])).rejects.toThrow(/cerrada/)
    await expect(q(`SELECT public.offer_qss_order($1, $2)`, [open, acmeB])).rejects.toThrow(/no disponible/)
    for (const who of ['viewer', 'pedro', 'tecnico', 'beto'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.offer_qss_order($1, $2)`, [open, acme])).rejects.toThrow(/permiso|no encontrada/)
    }
  })

  it('si QSS la completa mientras el externo trabaja, el personal recibe un aviso', async () => {
    await asSuperuser()
    const id = (await q<{ id: string }>(`SELECT id FROM public.qss_orders WHERE qss_order_id = '30'`))[0].id
    await ingest(tA, 'o3', 'work_order.completed', order('30'))
    await asUser(u.coord)
    expect((await q(`SELECT title FROM public.notifications WHERE kind = 'work'`)).map((n) => n.title).join('|')).toContain('QSS marcó completada una OT en curso: OT-30')
    expect(id).toBeTruthy()
  })
})

describe('escritura de vuelta a QSS', () => {
  const offer = async (qssId: string) => {
    await ingest(tA, `w-${qssId}`, 'work_order.created', order(qssId))
    await asSuperuser()
    const id = (await q<{ id: string }>(`SELECT id FROM public.qss_orders WHERE qss_order_id = $1 AND tenant_id = $2`, [qssId, tA]))[0].id
    await asUser(u.coord)
    const w = (await q<{ w: string }>(`SELECT public.offer_qss_order($1, $2) AS w`, [id, acme]))[0].w
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    return w
  }
  const finish = async (w: string) => {
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    await q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])
    await asSuperuser()
    await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tA}/${acme}/${w}.jpg`, u.tecnico])
    await asUser(u.tecnico)
    await q(`SELECT public.work_add_evidence($1, $2, 'f.jpg', 'image/jpeg', 100, '')`, [w, `${tA}/${acme}/${w}.jpg`])
    await q(`SELECT public.submit_work_report($1, 'Trabajo terminado sin novedades', '[]'::jsonb, 'Luis', 'data:image/png;base64,AAAA')`, [w])
    await asUser(u.coord)
    await q(`SELECT public.review_work_request($1, 'approved', '')`, [w])
  }
  const outbox = async () => {
    await asSuperuser()
    return q<{ action: string; state: string; attempts: number }>(`SELECT action, state, attempts FROM public.qss_outbox WHERE action NOT LIKE 'evidence:%' ORDER BY created_at, action`)
  }

  it('con la escritura desactivada no se encola nada', async () => {
    const w = await offer('40')
    await finish(w)
    expect(await outbox()).toHaveLength(0)
  })

  it('con la escritura activada se encolan "ofrecida", "iniciar" y "completar"', async () => {
    await connect(tA, true)
    const w = await offer('41')
    await finish(w)
    const rows = await outbox()
    expect(rows.map((r) => r.action).sort()).toEqual(['complete', 'offered', 'start'])
    expect(rows.every((r) => r.state === 'pending')).toBe(true)
  })

  it('un trabajo que no viene de QSS no encola nada', async () => {
    await asUser(u.coord)
    const w = (await q<{ id: string }>(`SELECT public.create_work_request($1, 'Manual', '', '', 'normal', NULL, ARRAY[]::text[], '') AS id`, [acme]))[0].id
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    expect(await outbox()).toHaveLength(3)
  })

  it('el servidor toma los pendientes con los datos para enviar; no los toma dos veces', async () => {
    const first = await svc(`SELECT * FROM public.qss_outbox_claim(10)`)
    // 3 avisos de estado + la evidencia que sube finish()
    expect(first).toHaveLength(4)
    expect(first.filter((r: any) => String(r.action).startsWith('evidence:'))).toHaveLength(1)
    expect(first[0]).toMatchObject({ base_url: 'https://qss.example.com', api_key_enc: 'v1:aaa:bbb:ccc', qss_order_id: '41' })
    const offeredRow = first.find((r: any) => r.action === 'offered')
    expect(offeredRow?.payload).toMatchObject({ contractorName: 'Acme' })
    expect(await svc(`SELECT * FROM public.qss_outbox_claim(10)`)).toHaveLength(0)
    expect((await outbox()).every((r) => r.state === 'sending' && r.attempts === 1)).toBe(true)
  })

  it('un envío exitoso se marca enviado; uno fallido se reintenta y tras 5 intentos queda fallido', async () => {
    await asSuperuser()
    const [a, b, c] = await q<{ id: string }>(`SELECT id FROM public.qss_outbox WHERE state = 'sending' ORDER BY action`)
    await svc(`SELECT public.qss_outbox_result($1, NULL)`, [a.id])
    await svc(`SELECT public.qss_outbox_result($1, NULL)`, [c.id])
    await svc(`SELECT public.qss_outbox_result($1, 'QSS respondió 500')`, [b.id])
    await asSuperuser()
    let r = (await q(`SELECT state, attempts, last_error FROM public.qss_outbox WHERE id = $1`, [b.id]))[0]
    expect(r).toMatchObject({ state: 'pending', attempts: 1, last_error: 'QSS respondió 500' })
    for (let i = 0; i < 4; i++) {
      await asSuperuser()
      await db.query(`UPDATE public.qss_outbox SET next_try_at = now() - interval '1 minute' WHERE id = $1`, [b.id])
      await svc(`SELECT * FROM public.qss_outbox_claim(10)`)
      await svc(`SELECT public.qss_outbox_result($1, 'otra vez')`, [b.id])
    }
    await asSuperuser()
    r = (await q(`SELECT state, attempts FROM public.qss_outbox WHERE id = $1`, [b.id]))[0]
    expect(r).toMatchObject({ state: 'failed', attempts: 5 })
    expect(await svc(`SELECT * FROM public.qss_outbox_claim(10)`)).toHaveLength(0)
  })

  it('un envío que quedó "enviando" demasiado tiempo se retoma', async () => {
    await asSuperuser()
    await db.query(`INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, state, attempts, claimed_at)
      SELECT tenant_id, work_request_id, id, 'start', 'sending', 1, now() - interval '30 minutes' FROM public.qss_orders WHERE qss_order_id = '40' AND work_request_id IS NOT NULL`)
    expect(await svc(`SELECT * FROM public.qss_outbox_claim(10)`)).toHaveLength(1)
  })

  it('el cliente solo ve el estado de la cola si es administrador, sin datos de envío ajenos', async () => {
    await asUser(u.ana)
    expect((await q(`SELECT state FROM public.qss_outbox`)).length).toBeGreaterThan(0)
    await asUser(u.coord)
    expect(await q(`SELECT state FROM public.qss_outbox`)).toHaveLength(0)
    await asUser(u.ana)
    await expect(q(`UPDATE public.qss_outbox SET state = 'sent'`)).rejects.toThrow(/permission denied/)
  })

  it('el barrido de respaldo lista las conexiones activas y registra el resultado', async () => {
    expect((await svc(`SELECT tenant_id FROM public.qss_poll_targets()`)).map((r) => r.tenant_id).sort()).toEqual([tA, tB].sort())
    await svc(`SELECT public.qss_poll_result($1, 'HTTP 401')`, [tA])
    await asUser(u.ana)
    expect((await q(`SELECT status, last_error FROM public.qss_connections`))[0]).toMatchObject({ status: 'error', last_error: 'HTTP 401' })
    await svc(`SELECT public.qss_poll_result($1, NULL)`, [tA])
    await asUser(u.ana)
    const c = (await q(`SELECT status, last_error, last_poll_at FROM public.qss_connections`))[0]
    expect(c).toMatchObject({ status: 'active', last_error: null })
    expect(c.last_poll_at).not.toBeNull()
  })

  it('desconectar borra la conexión y lo pendiente, y deja bitácora', async () => {
    await svc(`SELECT public.qss_connection_remove($1, $2)`, [tA, u.ana])
    await asUser(u.ana)
    expect(await q(`SELECT 1 FROM public.qss_connections`)).toHaveLength(0)
    expect((await q(`SELECT action FROM public.audit_logs WHERE action LIKE 'qss.%'`)).map((a) => a.action)).toEqual(expect.arrayContaining(['qss.connected', 'qss.disconnected']))
    expect(await ingest(tA, 'after', 'work_order.created', order('99'))).toBe('ignored')
  })
})
