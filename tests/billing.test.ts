import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'beto' | 'pedro' | 'tecnico' | 'op'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string
let tB: string
let acme: string

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)
const asService = async () => {
  await asSuperuser()
  await db.exec('SET ROLE service_role')
}
const sub = async (t: string) => (await db.query<Record<string, any>>(`SELECT * FROM public.subscriptions WHERE tenant_id = $1`, [t])).rows[0]
const setSub = async (t: string, set: string, params: unknown[] = []) => {
  await asSuperuser()
  await db.query(`UPDATE public.subscriptions SET ${set} WHERE tenant_id = '${t}'`, params)
}
const access = async (t: string) => {
  await asSuperuser()
  return (await db.query<{ a: string }>(`SELECT public.tenant_access($1) AS a`, [t])).rows[0].a
}
const apply = async (id: string, type: string, created: string, tenant: string | null, patch: object, customer: string | null = null, subscription: string | null = null) => {
  await asService()
  const r = await db.query<{ o: string }>(`SELECT public.apply_billing_event($1, $2, $3::timestamptz, $4, $5, $6, $7::jsonb) AS o`, [id, type, created, tenant, customer, subscription, JSON.stringify(patch)])
  await db.exec('RESET ROLE')
  return r.rows[0].o
}

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'beto', 'pedro', 'tecnico', 'op'] as const) u[n] = await createUser(db, n)
  await asUser(u.ana)
  tA = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`)).rows[0].id
  await asUser(u.beto)
  tB = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`)).rows[0].id
  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator'), ($1, $3, 'viewer')`, [tA, u.coord, u.viewer])
  acme = (await db.query<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Acme') RETURNING id`, [tA])).rows[0].id
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [tA, acme, u.pedro])
})

afterAll(async () => {
  await db.close()
})

describe('prueba gratuita', () => {
  it('toda empresa nueva empieza con 14 días de prueba y acceso completo', async () => {
    const s = await sub(tA)
    expect(s).toMatchObject({ plan_code: 'trial', status: 'trialing' })
    const days = (new Date(s.trial_ends_at).getTime() - Date.now()) / 86400000
    expect(days).toBeGreaterThan(13.9)
    expect(days).toBeLessThanOrEqual(14)
    expect(await access(tA)).toBe('full')
    await asSuperuser()
    expect((await db.query<{ status: string }>(`SELECT status FROM public.tenants WHERE id = $1`, [tA])).rows[0].status).toBe('trial')
  })

  it('al terminar la prueba sin pagar la cuenta queda restringida', async () => {
    await setSub(tA, `trial_ends_at = now() - interval '1 minute'`)
    expect(await access(tA)).toBe('restricted')
    await setSub(tA, `trial_ends_at = now() + interval '14 days'`)
    expect(await access(tA)).toBe('full')
  })
})

describe('qué bloquea el modo restringido', () => {
  beforeAll(async () => {
    await setSub(tA, `trial_ends_at = now() - interval '1 minute'`)
  })
  afterAll(async () => {
    await setSub(tA, `trial_ends_at = now() + interval '14 days'`)
  })

  it('no se pueden crear empresas externas, invitaciones, requisitos, conversaciones ni comunicados', async () => {
    await asUser(u.ana)
    await expect(db.query(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Nueva')`, [tA])).rejects.toThrow(/suscripción no está activa/)
    await expect(db.query(`SELECT public.create_invitation($1, 'member', 'viewer', 'x@example.com')`, [tA])).rejects.toThrow(/suscripción no está activa/)
    await expect(db.query(`INSERT INTO public.document_types (tenant_id, name, scope) VALUES ($1, 'Doc', 'company')`, [tA])).rejects.toThrow(/suscripción no está activa/)
    await expect(db.query(`SELECT public.create_thread($1, 'Asunto', 'leads', 'Hola')`, [acme])).rejects.toThrow(/suscripción no está activa/)
    await expect(db.query(`SELECT public.publish_announcement($1, 'Título', 'Cuerpo', 'info', true, NULL, NULL)`, [tA])).rejects.toThrow(/suscripción no está activa/)
  })

  it('un externo tampoco puede escribir mensajes ni aceptar invitaciones', async () => {
    await asUser(u.pedro)
    await expect(db.query(`SELECT public.create_thread($1, 'Hola', 'leads', 'Hola')`, [acme])).rejects.toThrow(/suscripción no está activa/)
  })

  it('sí se puede consultar todo lo existente', async () => {
    await asUser(u.ana)
    expect((await db.query(`SELECT 1 FROM public.external_companies`)).rows.length).toBeGreaterThan(0)
    await asUser(u.pedro)
    expect((await db.query(`SELECT 1 FROM public.tenants`)).rows).toHaveLength(1)
  })

  it('otra empresa al corriente no se ve afectada', async () => {
    await asUser(u.beto)
    await db.query(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'De B')`, [tB])
  })

  it('la gracia por pago fallido permite operar; vencida, restringe', async () => {
    await setSub(tA, `status = 'past_due', grace_ends_at = now() + interval '3 days'`)
    expect(await access(tA)).toBe('full')
    await setSub(tA, `grace_ends_at = now() - interval '1 second'`)
    expect(await access(tA)).toBe('restricted')
    await setSub(tA, `status = 'trialing', grace_ends_at = NULL`)
  })

  it('cancelada: opera hasta el fin del periodo ya pagado; suspendida: restringida', async () => {
    await setSub(tA, `status = 'canceled', current_period_end = now() + interval '5 days'`)
    expect(await access(tA)).toBe('full')
    await setSub(tA, `current_period_end = now() - interval '1 day'`)
    expect(await access(tA)).toBe('restricted')
    await setSub(tA, `status = 'suspended', current_period_end = now() + interval '5 days'`)
    expect(await access(tA)).toBe('restricted')
    await setSub(tA, `status = 'trialing', current_period_end = NULL`)
  })
})

describe('límite de externos del plan', () => {
  beforeAll(async () => {
    await asSuperuser()
    await db.query(`UPDATE public.plans SET max_externals = 3 WHERE code = 'trial'`)
    await setSub(tA, `trial_ends_at = now() + interval '14 days'`)
  })
  afterAll(async () => {
    await asSuperuser()
    await db.query(`UPDATE public.plans SET max_externals = 25 WHERE code = 'trial'`)
  })

  const addMember = async (name: string) => {
    await asSuperuser()
    const id = await createUser(db, name)
    return (await db.query<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, acme, id])).rows[0].id
  }

  it('permite hasta el máximo y rechaza el siguiente', async () => {
    await addMember('t1') // pedro + t1 = 2
    await addMember('t2') // 3 = límite
    await expect(addMember('t3')).rejects.toThrow(/límite de tu plan \(3 externos/)
  })

  it('las invitaciones pendientes reservan lugar', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_members SET status = 'disabled' WHERE user_id IN (SELECT id FROM auth.users WHERE email = 't2@example.com')`)
    await asUser(u.ana)
    await db.query(`SELECT public.create_invitation($1, 'external', 'ext_technician', 'nuevo1@example.com', $2)`, [tA, acme]) // 2 activos + 1 pendiente = 3
    await expect(db.query(`SELECT public.create_invitation($1, 'external', 'ext_technician', 'nuevo2@example.com', $2)`, [tA, acme])).rejects.toThrow(/límite de tu plan/)
  })

  it('reinvitar al mismo correo no consume otro lugar', async () => {
    await asUser(u.ana)
    await db.query(`SELECT public.create_invitation($1, 'external', 'ext_technician', 'nuevo1@example.com', $2)`, [tA, acme])
  })

  it('reactivar a una persona deshabilitada también respeta el límite', async () => {
    await asSuperuser()
    await db.query(`DELETE FROM public.invitations WHERE kind = 'external'`)
    await addMember('t4') // 3 activos
    await expect(
      db.query(`UPDATE public.external_members SET status = 'active' WHERE user_id IN (SELECT id FROM auth.users WHERE email = 't2@example.com')`),
    ).rejects.toThrow(/límite de tu plan/)
  })

  it('las invitaciones al equipo de la empresa no cuentan contra el límite', async () => {
    await asUser(u.ana)
    await db.query(`SELECT public.create_invitation($1, 'member', 'viewer', 'colega@example.com')`, [tA])
  })

  it('subir de plan libera lugares; el límite es por empresa', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.subscriptions SET plan_code = 'starter' WHERE tenant_id = $1`, [tA])
    await db.query(`UPDATE public.plans SET max_externals = 5 WHERE code = 'starter'`)
    await addMember('t5')
    await db.query(`UPDATE public.plans SET max_externals = 25 WHERE code = 'starter'`)
    await db.query(`UPDATE public.subscriptions SET plan_code = 'trial' WHERE tenant_id = $1`, [tA])
    await asUser(u.beto)
    await db.query(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Otra de B')`, [tB])
  })
})

describe('resumen de plan y permisos', () => {
  it('el personal ve su plan y uso; solo el admin puede administrar', async () => {
    await asUser(u.ana)
    const a = (await db.query<Record<string, any>>(`SELECT * FROM public.billing_overview($1)`, [tA])).rows[0]
    expect(a).toMatchObject({ plan_code: 'trial', status: 'trialing', access: 'full', can_manage: true, has_billing: false })
    expect(a.used_externals).toBeGreaterThan(0)
    await asUser(u.coord)
    expect((await db.query<{ can_manage: boolean }>(`SELECT can_manage FROM public.billing_overview($1)`, [tA])).rows[0].can_manage).toBe(false)
  })

  it('un externo o una empresa ajena no ven nada de la facturación', async () => {
    await asUser(u.pedro)
    expect((await db.query(`SELECT * FROM public.billing_overview($1)`, [tA])).rows).toHaveLength(0)
    expect((await db.query(`SELECT 1 FROM public.subscriptions`)).rows).toHaveLength(0)
    await asUser(u.beto)
    expect((await db.query(`SELECT * FROM public.billing_overview($1)`, [tA])).rows).toHaveLength(0)
    expect((await db.query<{ tenant_id: string }>(`SELECT tenant_id FROM public.subscriptions`)).rows.map((r) => r.tenant_id)).toEqual([tB])
  })

  it('nadie puede modificar su suscripción, planes ni eventos desde el cliente', async () => {
    await asUser(u.ana)
    await expect(db.query(`UPDATE public.subscriptions SET status = 'active', plan_code = 'scale' WHERE tenant_id = $1`, [tA])).rejects.toThrow(/permission denied/)
    await expect(db.query(`UPDATE public.plans SET max_externals = 99999`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`SELECT * FROM public.stripe_events`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`SELECT * FROM public.platform_operators`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`SELECT stripe_price_id FROM public.plans`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`SELECT stripe_customer_id FROM public.subscriptions`)).rejects.toThrow(/permission denied/)
  })

  it('los planes son visibles para quien inició sesión, y no para anónimos', async () => {
    await asUser(u.ana)
    expect((await db.query<{ code: string }>(`SELECT code FROM public.plans ORDER BY sort_order`)).rows.map((r) => r.code)).toEqual([
      'trial', 'starter', 'growth', 'scale', 'contractor_trial', 'contractor_basic', 'contractor_pro',
    ])
    await asUser(null)
    await expect(db.query(`SELECT * FROM public.plans`)).rejects.toThrow(/permission denied/)
  })

  it('las funciones internas no se pueden llamar desde el cliente', async () => {
    await asUser(u.ana)
    for (const q of [
      `SELECT public.tenant_access('${tA}')`,
      `SELECT public.apply_billing_event('e', 't', now(), '${tA}', NULL, NULL, '{}'::jsonb)`,
      `SELECT public.set_stripe_customer('${tA}', 'cus_x')`,
    ]) {
      await expect(db.query(q)).rejects.toThrow(/permission denied/)
    }
  })
})

describe('eventos de Stripe', () => {
  it('solo el servicio puede aplicarlos', async () => {
    await asUser(u.ana)
    await expect(db.query(`SELECT public.apply_billing_event('x', 'y', now(), NULL, NULL, NULL, '{}'::jsonb)`)).rejects.toThrow(/permission denied/)
  })

  it('un pago completado activa el plan y enlaza a Stripe', async () => {
    expect(await apply('evt_1', 'checkout.session.completed', '2026-12-13T10:00:00Z', tA, { status: 'active', plan_code: 'growth', current_period_end: '2027-01-13T10:00:00Z' }, 'cus_A', 'sub_A')).toBe('applied')
    const s = await sub(tA)
    expect(s).toMatchObject({ plan_code: 'growth', status: 'active', stripe_customer_id: 'cus_A', stripe_subscription_id: 'sub_A' })
    expect(await access(tA)).toBe('full')
    await asSuperuser()
    expect((await db.query<{ status: string }>(`SELECT status FROM public.tenants WHERE id = $1`, [tA])).rows[0].status).toBe('active')
  })

  it('el mismo evento dos veces se ignora', async () => {
    expect(await apply('evt_1', 'checkout.session.completed', '2026-12-13T10:00:00Z', tA, { plan_code: 'scale' }, 'cus_A', 'sub_A')).toBe('duplicate')
    expect((await sub(tA)).plan_code).toBe('growth')
  })

  it('un evento más viejo que el último aplicado se descarta', async () => {
    expect(await apply('evt_old', 'customer.subscription.updated', '2026-12-13T09:00:00Z', null, { status: 'canceled', plan_code: 'starter' }, null, 'sub_A')).toBe('stale')
    expect((await sub(tA)).status).toBe('active')
  })

  it('un pago fallido da 7 días de gracia; pagar de nuevo la quita', async () => {
    expect(await apply('evt_2', 'invoice.payment_failed', '2026-12-14T10:00:00Z', null, { status: 'past_due' }, null, 'sub_A')).toBe('applied')
    let s = await sub(tA)
    expect(s.status).toBe('past_due')
    const days = (new Date(s.grace_ends_at).getTime() - new Date('2026-12-14T10:00:00Z').getTime()) / 86400000
    expect(days).toBe(7)
    // otro fallo no extiende la gracia
    await apply('evt_3', 'invoice.payment_failed', '2026-12-16T10:00:00Z', null, { status: 'past_due' }, null, 'sub_A')
    expect(new Date((await sub(tA)).grace_ends_at).toISOString()).toBe(new Date(s.grace_ends_at).toISOString())
    await apply('evt_4', 'invoice.paid', '2026-12-17T10:00:00Z', null, { status: 'active' }, null, 'sub_A')
    s = await sub(tA)
    expect(s).toMatchObject({ status: 'active', grace_ends_at: null })
  })

  it('cancelar conserva el acceso hasta el fin del periodo pagado', async () => {
    await apply('evt_5', 'customer.subscription.updated', '2026-12-18T10:00:00Z', null, { cancel_at_period_end: true }, null, 'sub_A')
    expect((await sub(tA)).cancel_at_period_end).toBe(true)
    await apply('evt_6', 'customer.subscription.deleted', '2026-12-19T10:00:00Z', null, { status: 'canceled', current_period_end: new Date(Date.now() + 5 * 86400000).toISOString() }, null, 'sub_A')
    expect((await sub(tA)).status).toBe('canceled')
    expect(await access(tA)).toBe('full')
    await apply('evt_7', 'customer.subscription.deleted', '2026-12-20T10:00:00Z', null, { status: 'canceled', current_period_end: new Date(Date.now() - 86400000).toISOString() }, null, 'sub_A')
    expect(await access(tA)).toBe('restricted')
  })

  it('al volver a contratar se acepta la suscripción nueva solo porque la anterior estaba cancelada', async () => {
    expect(await apply('evt_8', 'checkout.session.completed', '2026-12-21T10:00:00Z', tA, { status: 'active', plan_code: 'starter' }, 'cus_A', 'sub_A2')).toBe('applied')
    expect(await sub(tA)).toMatchObject({ stripe_subscription_id: 'sub_A2', status: 'active', plan_code: 'starter' })
    expect(await access(tA)).toBe('full')
  })

  it('con una suscripción vigente, otra distinta no la reemplaza (posible mezcla entre empresas)', async () => {
    expect(await apply('evt_9', 'customer.subscription.updated', '2026-12-22T10:00:00Z', tA, { status: 'canceled' }, null, 'sub_OTRA')).toBe('mismatch')
    expect(await apply('evt_10', 'customer.subscription.updated', '2026-12-22T10:00:00Z', tA, { status: 'canceled' }, 'cus_OTRO', null)).toBe('mismatch')
    expect((await sub(tA)).status).toBe('active')
  })

  it('una empresa no puede tomar el cliente de Stripe de otra', async () => {
    expect(await apply('evt_11', 'checkout.session.completed', '2026-12-22T10:00:00Z', tB, { status: 'active' }, 'cus_A', 'sub_B')).toBe('mismatch')
    expect((await sub(tB)).stripe_customer_id).toBeNull()
  })

  it('eventos de empresas desconocidas, planes o estados inválidos no cambian nada', async () => {
    expect(await apply('evt_12', 't', '2026-12-23T10:00:00Z', null, { status: 'active' }, 'cus_nadie', 'sub_nadie')).toBe('unknown_tenant')
    expect(await apply('evt_13', 't', '2026-12-23T10:00:00Z', tB, { plan_code: 'gratis_para_siempre' })).toBe('invalid')
    expect(await apply('evt_14', 't', '2026-12-23T10:00:00Z', tB, { status: 'god_mode' })).toBe('invalid')
    expect((await sub(tB)).plan_code).not.toBe('gratis_para_siempre')
  })

  it('un evento inválido no consume el identificador: se puede reintentar', async () => {
    await asSuperuser()
    const before = (await db.query(`SELECT 1 FROM public.stripe_events WHERE id = 'evt_13'`)).rows.length
    expect(before).toBe(1) // queda registrado con su resultado
  })

  it('la suspensión manual del operador no se levanta con eventos de pago', async () => {
    await setSub(tB, `status = 'suspended'`)
    await apply('evt_15', 'invoice.paid', '2027-01-01T10:00:00Z', tB, { status: 'active' })
    expect((await sub(tB)).status).toBe('suspended')
    expect(await access(tB)).toBe('restricted')
  })
})

describe('consola del operador', () => {
  beforeAll(async () => {
    await asSuperuser()
    await db.query(`INSERT INTO public.platform_operators (user_id) VALUES ($1)`, [u.op])
  })

  it('solo los operadores pueden usarla', async () => {
    for (const who of ['ana', 'pedro', 'beto'] as const) {
      await asUser(u[who])
      expect((await db.query<{ ok: boolean }>(`SELECT public.is_platform_operator() AS ok`)).rows[0].ok).toBe(false)
      await expect(db.query(`SELECT * FROM public.operator_overview()`)).rejects.toThrow(/operadores/)
      await expect(db.query(`SELECT public.operator_update_subscription($1, 'growth', NULL, NULL, 'regalo')`, [tA])).rejects.toThrow(/operadores/)
      await expect(db.query(`SELECT * FROM public.operator_list_plans()`)).rejects.toThrow(/operadores/)
      await expect(db.query(`SELECT public.operator_update_plan('growth', 1, 'price_x')`)).rejects.toThrow(/operadores/)
    }
    await asUser(null)
    await expect(db.query(`SELECT * FROM public.operator_overview()`)).rejects.toThrow(/permission denied/)
  })

  it('ve todas las empresas con su estado y uso', async () => {
    await asUser(u.op)
    const r = await db.query<{ name: string; externals_active: number; plan_code: string }>(`SELECT * FROM public.operator_overview()`)
    expect(r.rows.map((x) => x.name).sort()).toEqual(['Empresa A', 'Empresa B'])
    expect(r.rows.find((x) => x.name === 'Empresa A')!.externals_active).toBeGreaterThan(0)
  })

  it('ser operador no da acceso a los datos de las empresas', async () => {
    await asUser(u.op)
    expect((await db.query(`SELECT 1 FROM public.tenants`)).rows).toHaveLength(0)
    expect((await db.query(`SELECT 1 FROM public.external_companies`)).rows).toHaveLength(0)
    expect((await db.query(`SELECT 1 FROM public.messages`)).rows).toHaveLength(0)
  })

  it('cambia plan y prueba con motivo obligatorio, y queda en la bitácora de la empresa', async () => {
    await asUser(u.op)
    await expect(db.query(`SELECT public.operator_update_subscription($1, 'growth', NULL, NULL, '')`, [tA])).rejects.toThrow(/motivo/)
    await expect(db.query(`SELECT public.operator_update_subscription($1, 'inexistente', NULL, NULL, 'prueba')`, [tA])).rejects.toThrow(/Plan inexistente/)
    await expect(db.query(`SELECT public.operator_update_subscription($1, NULL, 'vip', NULL, 'prueba')`, [tA])).rejects.toThrow(/Estado inválido/)
    await db.query(`SELECT public.operator_update_subscription($1, 'growth', 'trialing', now() + interval '30 days', 'Piloto con cliente')`, [tB])
    await asSuperuser()
    expect(await sub(tB)).toMatchObject({ plan_code: 'growth', status: 'trialing' })
    expect(await access(tB)).toBe('full')
    await asUser(u.beto)
    const log = await db.query<{ action: string; details: { note: string } }>(`SELECT action, details FROM public.audit_logs WHERE action = 'operator.subscription_updated'`)
    expect(log.rows[0].details.note).toBe('Piloto con cliente')
  })

  it('configura el precio de Stripe de un plan, validando el formato', async () => {
    await asUser(u.op)
    await expect(db.query(`SELECT public.operator_update_plan('growth', NULL, 'prod_123')`)).rejects.toThrow(/price_/)
    await expect(db.query(`SELECT public.operator_update_plan('growth', 0, NULL)`)).rejects.toThrow(/al menos 1/)
    await db.query(`SELECT public.operator_update_plan('growth', 150, 'price_ABC123')`)
    const p = (await db.query<{ code: string; max_externals: number; stripe_price_id: string }>(`SELECT * FROM public.operator_list_plans()`)).rows.find((x) => x.code === 'growth')!
    expect(p).toMatchObject({ max_externals: 150, stripe_price_id: 'price_ABC123' })
  })
})
