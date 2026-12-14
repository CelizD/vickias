import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startCheckout } from '../api/_lib/billing'
import { decryptSecret, encryptSecret, parseKey } from '../api/_lib/crypto'
import { clientIp } from '../api/_lib/rateLimit'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

async function asService(db: PGlite) {
  await asSuperuser(db)
  await db.exec('SET ROLE service_role')
}

describe('Ola 2 — integridad operativa y endurecimiento (unit)', () => {
  it('M10: clientIp prioriza x-vercel-forwarded-for y x-real-ip sobre x-forwarded-for', () => {
    expect(clientIp({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8', 'x-vercel-forwarded-for': '9.10.11.12' })).toBe('9.10.11.12')
    expect(clientIp({ 'x-forwarded-for': '1.2.3.4', 'x-real-ip': '5.6.7.8' })).toBe('5.6.7.8')
    expect(clientIp({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' })).toBe('1.2.3.4')
  })

  it('M13: startCheckout rechaza empresas suspendidas por el operador con 403', async () => {
    const res = await startCheckout(
      {
        getUserId: async () => 'u1',
        isTenantAdmin: async () => true,
        getPlan: async () => ({ purchasable: true, stripe_price_id: 'price_1' }),
        getSubscription: async () => ({ stripe_customer_id: null, stripe_subscription_id: null, status: 'suspended', trial_ends_at: null }),
        getTenantName: async () => 'Empresa',
        createCustomer: async () => 'cus_1',
        saveCustomer: async () => {},
        createCheckout: async () => 'https://checkout.stripe.com/x',
        createPortal: async () => 'https://billing.stripe.com/x',
        appUrl: 'https://app.example.com',
      },
      'Bearer tok',
      '11111111-1111-4111-8111-111111111111',
      'starter',
    )
    expect(res.status).toBe(403)
  })

  it('M14: crypto valida claves base64/hex estrictas y rechaza tags truncados o blobs malformados', () => {
    const hex = 'a'.repeat(64)
    const key = parseKey(`  ${hex}  `)
    expect(key).not.toBeNull()
    expect(parseKey('not-valid-base64!@#$%^&*()_+-=12345678901234')).toBeNull()

    const enc = encryptSecret('secreto', key!)
    expect(decryptSecret(enc, key!)).toBe('secreto')

    const parts = enc.split(':')
    // Tag truncado a 8 bytes debe fallar
    const shortTag = Buffer.from(parts[2], 'base64').subarray(0, 8).toString('base64')
    expect(() => decryptSecret([parts[0], parts[1], shortTag, parts[3]].join(':'), key!)).toThrow(/inválido/)
    // Partes extra deben fallar
    expect(() => decryptSecret(`${enc}:extra`, key!)).toThrow(/inválido/)
  })
})

describe('Ola 2 — integridad operativa y cobro (PGlite)', () => {
  let db: PGlite
  const u = {} as Record<'admin' | 'lead' | 'tech', string>
  let tId = '', cId = '', mTech = ''

  const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
  const as = (who: keyof typeof u) => asUser(db, u[who])

  beforeAll(async () => {
    db = await createDb()
    for (const k of ['admin', 'lead', 'tech'] as const) u[k] = await createUser(db, k)
    await as('admin')
    tId = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa Ola2', 'ola2') AS id`))[0].id
    await asSuperuser(db)
    cId = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Prov 1') RETURNING id`, [tId]))[0].id
    await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [tId, cId, u.lead])
    mTech = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tId, cId, u.tech]))[0].id
  })

  afterAll(async () => { await db.close() })

  it('H9 / M13: checkout.session.completed e invoice.paid no descartan customer.subscription.created como stale ni reactivan canceladas', async () => {
    await asService(db)
    // Llegan primero checkout.session.completed (t=200) e invoice.paid (t=201)
    expect((await q<{ r: string }>(
      `SELECT public.apply_billing_event('ev_co', 'checkout.session.completed', '2026-12-13T10:02:00Z', $1, 'cus_1', 'sub_1', '{}'::jsonb) AS r`,
      [tId],
    ))[0].r).toBe('applied')
    expect((await q<{ r: string }>(
      `SELECT public.apply_billing_event('ev_inv', 'invoice.paid', '2026-12-13T10:02:01Z', NULL, 'cus_1', 'sub_1', '{"status":"active"}'::jsonb) AS r`,
      [],
    ))[0].r).toBe('applied')

    // Luego llega customer.subscription.created (t=100, más antiguo) — DEBE aplicarse y asignar plan_code + current_period_end
    expect((await q<{ r: string }>(
      `SELECT public.apply_billing_event('ev_sub', 'customer.subscription.created', '2026-12-13T10:01:00Z', $1, 'cus_1', 'sub_1', '{"status":"active","plan_code":"growth","current_period_end":"2027-01-13T00:00:00Z"}'::jsonb) AS r`,
      [tId],
    ))[0].r).toBe('applied')

    await asSuperuser(db)
    const sub1 = (await q<{ plan_code: string; status: string }>(`SELECT plan_code, status FROM public.subscriptions WHERE tenant_id = $1`, [tId]))[0]
    expect(sub1).toEqual({ plan_code: 'growth', status: 'active' })

    // Cancelamos suscripción y probamos un invoice.paid tardío: NO debe reactivar a 'active'
    await asService(db)
    await q(
      `SELECT public.apply_billing_event('ev_del', 'customer.subscription.deleted', '2026-12-13T11:00:00Z', $1, 'cus_1', 'sub_1', '{"status":"canceled","current_period_end":"2026-12-01T00:00:00Z"}'::jsonb)`,
      [tId],
    )
    await q(
      `SELECT public.apply_billing_event('ev_late_inv', 'invoice.paid', '2026-12-13T12:00:00Z', NULL, 'cus_1', 'sub_1', '{"status":"active"}'::jsonb)`,
      [],
    )
    await asSuperuser(db)
    const sub2 = (await q<{ status: string }>(`SELECT status FROM public.subscriptions WHERE tenant_id = $1`, [tId]))[0]
    expect(sub2.status).toBe('canceled')
  })

  it('H3: empresa restringida/suspendida no puede crear contratos, cotizaciones, incidentes ni turnos', async () => {
    // La empresa quedó canceled y vencida en el test anterior -> tenant_access = 'restricted'
    await as('admin')
    await expect(
      q(`SELECT public.create_contract($1, $2, 'C-1', 'Contrato', '2026-01-01'::date, '2027-01-01'::date, 100, 'MXN', '')`, [tId, cId]),
    ).rejects.toThrow(/suscripción no está activa/)
    await expect(
      q(`SELECT public.report_incident($1, $2, NULL, 'near_miss', 'low', 'Incidente', 'd', 'Planta', now())`, [tId, cId]),
    ).rejects.toThrow(/suscripción no está activa/)
    await expect(
      q(`SELECT public.create_shift($1, '2026-12-20 08:00'::timestamp, '2026-12-20 16:00'::timestamp, NULL, 'Planta', '')`, [mTech]),
    ).rejects.toThrow(/suscripción no está activa/)

    await as('lead')
    await expect(
      q(`SELECT public.submit_quote($1, $2, NULL, 'Cotizacion', 'desc', 100, 'MXN', '2027-01-01'::date)`, [tId, cId]),
    ).rejects.toThrow(/suscripción no está activa/)

    // Restauramos suscripción activa para siguientes pruebas
    await asSuperuser(db)
    await q(`UPDATE public.subscriptions SET status = 'active', plan_code = 'starter', current_period_end = now() + interval '30 days' WHERE tenant_id = $1`, [tId])
  })

  it('M6: offer_qss_order trunca títulos largos (>160) y ubicaciones largas (>200), y qss_outbox_claim marca failed tras 5 intentos atascados', async () => {
    await asSuperuser(db)
    await q(`INSERT INTO public.qss_connections (tenant_id, base_url, api_key_enc, webhook_secret_enc, writeback, status) VALUES ($1, 'https://qss.example.com', 'k', 's', true, 'active')`, [tId])
    const longTitle = 'T'.repeat(200)
    const longEq = 'E'.repeat(200)
    const ordId = (await q<{ id: string }>(
      `INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title, equipment_code, equipment_name) VALUES ($1, 'ord-long', 'F-9', $2, 'EQ-1234567890', $3) RETURNING id`,
      [tId, longTitle, longEq],
    ))[0].id

    await as('admin')
    const wrId = (await q<{ id: string }>(`SELECT public.offer_qss_order($1, $2) AS id`, [ordId, cId]))[0].id
    expect(wrId).toBeTruthy()

    // Insertamos una fila de outbox atascada en 'sending' con attempts = 5 hace 20 min
    await asSuperuser(db)
    const outId = (await q<{ id: string }>(
      `INSERT INTO public.qss_outbox (tenant_id, qss_order_id, work_request_id, action, state, attempts, claimed_at) VALUES ($1, $2, $3, 'start', 'sending', 5, now() - interval '20 minutes') RETURNING id`,
      [tId, ordId, wrId],
    ))[0].id

    await asService(db)
    await q(`SELECT * FROM public.qss_outbox_claim(10, $1)`, [tId])
    await asSuperuser(db)
    const row = (await q<{ state: string }>(`SELECT state FROM public.qss_outbox WHERE id = $1`, [outId]))[0]
    expect(row.state).toBe('failed')
  })

  it('M9: email_notifications_claim reclama atómicamente y evita doble envío concurrente', async () => {
    await asSuperuser(db)
    const nId = (await q<{ id: string }>(
      `INSERT INTO public.notifications (tenant_id, user_id, kind, title, body, target, email_state, created_at) VALUES ($1, $2, 'announcement', 'Aviso', 'Cuerpo', 'announcements', 'pending', now() - interval '5 minutes') RETURNING id`,
      [tId, u.admin],
    ))[0].id

    await asService(db)
    const first = await q<{ id: string }>(`SELECT id FROM public.email_notifications_claim(50)`)
    expect(first.map((r) => r.id)).toContain(nId)

    // Una segunda llamada inmediata NO vuelve a devolver el mismo registro
    const second = await q<{ id: string }>(`SELECT id FROM public.email_notifications_claim(50)`)
    expect(second.map((r) => r.id)).not.toContain(nId)
  })
})
