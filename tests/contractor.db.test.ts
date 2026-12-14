import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

async function asService(db: PGlite) {
  await asSuperuser(db)
  await db.exec('SET ROLE service_role')
}

describe('Contratistas externos y mantenimiento (PGlite)', () => {
  let db: PGlite
  const u = {} as Record<'a1' | 'a2' | 'bLead' | 'other', string>
  let t1 = '', t2 = '', c1 = '', c2 = '', conId = ''

  const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
  const as = (who: keyof typeof u) => asUser(db, u[who])

  beforeAll(async () => {
    db = await createDb()
    for (const k of ['a1', 'a2', 'bLead', 'other'] as const) u[k] = await createUser(db, k)

    await as('a1')
    t1 = (await q<{ id: string }>(`SELECT public.create_tenant('Planta Uno', 'planta-uno') AS id`))[0].id
    await as('a2')
    t2 = (await q<{ id: string }>(`SELECT public.create_tenant('Planta Dos', 'planta-dos') AS id`))[0].id

    await asSuperuser(db)
    c1 = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name, kind) VALUES ($1, 'Mantto B', 'contractor') RETURNING id`, [t1]))[0].id
    c2 = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name, kind) VALUES ($1, 'Mantto B', 'contractor') RETURNING id`, [t2]))[0].id
    await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [t1, c1, u.bLead])
    await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [t2, c2, u.bLead])
  })

  afterAll(async () => {
    await db.close()
  })

  it('crea cuenta contratista B, vincula a dos clientes A1 y A2 y mantiene aislamiento RLS', async () => {
    await as('bLead')
    conId = (await q<{ id: string }>(`SELECT public.create_contractor('Mantto B SA', 'mantto-b', 'RFC123') AS id`))[0].id
    expect(conId).toBeTruthy()

    await q(`SELECT public.link_contractor_company($1, $2)`, [conId, c1])
    await q(`SELECT public.link_contractor_company($1, $2)`, [conId, c2])

    const ov = (await q<{ plan_code: string; used_clients: number; max_clients: number; used_technicians: number }>(
      `SELECT plan_code, used_clients, max_clients, used_technicians FROM public.contractor_billing_overview($1)`,
      [conId],
    ))[0]
    expect(ov).toEqual({ plan_code: 'contractor_trial', used_clients: 2, max_clients: 3, used_technicians: 1 })

    // B ve ambos vínculos
    const bLinks = await q(`SELECT id FROM public.contractor_links`)
    expect(bLinks).toHaveLength(2)

    // A1 solo ve su vínculo, no el de A2
    await as('a1')
    const a1Links = await q<{ tenant_id: string }>(`SELECT tenant_id FROM public.contractor_links`)
    expect(a1Links).toEqual([{ tenant_id: t1 }])

    // Un tercero sin relación no ve nada
    await as('other')
    expect(await q(`SELECT id FROM public.contractors`)).toHaveLength(0)
    expect(await q(`SELECT id FROM public.contractor_links`)).toHaveLength(0)
  })

  it('offer_qss_order marca tipo preventivo y pending; aceptar y rechazar actualizan estado, liberan la OT y encolan write-back', async () => {
    await asService(db)
    await q(
      `SELECT public.qss_connection_upsert($1, 'https://qss.planta1.com', 'v1:a:b:c', 'v1:d:e:f', true, $2)`,
      [t1, u.a1],
    )

    await asSuperuser(db)
    const o1 = (await q<{ id: string }>(
      `INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title, order_type, priority, equipment_code, equipment_name, state)
       VALUES ($1, 'qss-pm-1', 'OT-PM-1', 'Cambio de aceite', 'Preventivo PM', 'high', 'CMP-01', 'Compresor', 'open') RETURNING id`,
      [t1],
    ))[0].id
    const o2 = (await q<{ id: string }>(
      `INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title, order_type, priority, equipment_code, equipment_name, state)
       VALUES ($1, 'qss-cm-2', 'OT-CM-2', 'Fuga hidráulica', 'Correctivo', 'urgent', 'PRS-02', 'Prensa', 'open') RETURNING id`,
      [t1],
    ))[0].id

    await as('a1')
    const w1 = (await q<{ id: string }>(`SELECT public.offer_qss_order($1, $2) AS id`, [o1, c1]))[0].id
    const w2 = (await q<{ id: string }>(`SELECT public.offer_qss_order($1, $2) AS id`, [o2, c1]))[0].id

    await asSuperuser(db)
    const meta1 = (await q<{ offer_status: string; maintenance_kind: string; equipment_label: string }>(
      `SELECT offer_status, maintenance_kind, equipment_label FROM public.work_requests WHERE id = $1`,
      [w1],
    ))[0]
    expect(meta1).toEqual({ offer_status: 'pending', maintenance_kind: 'preventive', equipment_label: 'CMP-01 Compresor' })

    // B acepta w1 y rechaza w2
    await as('bLead')
    await q(`SELECT public.accept_work_offer($1)`, [w1])
    await q(`SELECT public.decline_work_offer($1, 'Sin refacciones esta semana')`, [w2])

    await asSuperuser(db)
    const after1 = (await q<{ offer_status: string; status: string }>(`SELECT offer_status, status FROM public.work_requests WHERE id = $1`, [w1]))[0]
    expect(after1).toEqual({ offer_status: 'accepted', status: 'open' })

    const after2 = (await q<{ offer_status: string; status: string; declined_reason: string }>(
      `SELECT offer_status, status, declined_reason FROM public.work_requests WHERE id = $1`,
      [w2],
    ))[0]
    expect(after2).toEqual({ offer_status: 'declined', status: 'canceled', declined_reason: 'Sin refacciones esta semana' })

    // La OT o2 quedó libre para ofrecerla a otro contratista
    const qss2 = (await q<{ work_request_id: string | null }>(`SELECT work_request_id FROM public.qss_orders WHERE id = $1`, [o2]))[0]
    expect(qss2.work_request_id).toBeNull()

    // Se encolaron write-backs de offered, accepted y declined con contractorName y reason
    await asService(db)
    const claimed = await q<{ action: string; qss_order_id: string; payload: Record<string, unknown> }>(
      `SELECT action, qss_order_id, payload FROM public.qss_outbox_claim(20, $1)`,
      [t1],
    )
    expect(claimed.map((r) => `${r.qss_order_id}:${r.action}`).sort()).toEqual([
      'qss-cm-2:declined',
      'qss-cm-2:offered',
      'qss-pm-1:accepted',
      'qss-pm-1:offered',
    ])
    const dec = claimed.find((r) => r.action === 'declined')!
    expect(dec.payload).toEqual({ contractorName: 'Mantto B', reason: 'Sin refacciones esta semana' })
  })

  it('apply_contractor_billing_event activa contractor_basic, es idempotente y rechaza planes de tenant', async () => {
    await asService(db)
    const bad = (await q<{ r: string }>(
      `SELECT public.apply_contractor_billing_event('ev_c_bad', 'customer.subscription.updated', '2026-12-13T12:00:00Z', $1, 'cus_b1', 'sub_b1', '{"status":"active","plan_code":"growth"}'::jsonb) AS r`,
      [conId],
    ))[0].r
    expect(bad).toBe('invalid')

    const ok = (await q<{ r: string }>(
      `SELECT public.apply_contractor_billing_event('ev_c_ok', 'customer.subscription.updated', '2026-12-13T12:01:00Z', $1, 'cus_b1', 'sub_b1', '{"status":"active","plan_code":"contractor_basic","current_period_end":"2027-01-13T00:00:00Z"}'::jsonb) AS r`,
      [conId],
    ))[0].r
    expect(ok).toBe('applied')

    const dup = (await q<{ r: string }>(
      `SELECT public.apply_contractor_billing_event('ev_c_ok', 'customer.subscription.updated', '2026-12-13T12:01:00Z', $1, 'cus_b1', 'sub_b1', '{"status":"active"}'::jsonb) AS r`,
      [conId],
    ))[0].r
    expect(dup).toBe('duplicate')

    await asSuperuser(db)
    const sub = (await q<{ plan_code: string; status: string }>(`SELECT plan_code, status FROM public.contractor_subscriptions WHERE contractor_id = $1`, [conId]))[0]
    expect(sub).toEqual({ plan_code: 'contractor_basic', status: 'active' })
  })
})
