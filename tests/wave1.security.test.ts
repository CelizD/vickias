import type { PGlite } from '@electric-sql/pglite'
import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { jwtAal, verifyUserWithMfa } from '../api/_lib/auth'
import { eventToChange } from '../api/_lib/billing'
import { QssClient, handleWebhook, isBlockedIp } from '../api/_lib/qss'
import { cacheGet, cacheSet, cacheSetScope } from '../src/lib/cache'
import { WorkQueue, memoryStore } from '../src/lib/offlineQueue'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

async function asService(db: PGlite) {
  await asSuperuser(db)
  await db.exec('SET ROLE service_role')
}

function fakeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${h}.${p}.sig`
}

describe('Ola 1 — seguridad backend y cliente (unit)', () => {
  it('C4: verifyUserWithMfa rechaza aal1 si se exige 2FA y acepta aal2', async () => {
    const aal1 = fakeJwt({ sub: 'u1', aal: 'aal1' })
    const aal2 = fakeJwt({ sub: 'u1', aal: 'aal2' })
    expect(jwtAal(aal1)).toBe('aal1')
    expect(jwtAal(aal2)).toBe('aal2')

    const makeAdmin = (reqMfa: boolean, err = false) =>
      ({
        auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'u1' } }, error: null }) },
        rpc: vi.fn().mockResolvedValue(err ? { data: null, error: { code: 'XX000' } } : { data: reqMfa, error: null }),
      }) as never

    expect(await verifyUserWithMfa(makeAdmin(false), `Bearer ${aal1}`)).toEqual({ ok: true, userId: 'u1' })
    expect(await verifyUserWithMfa(makeAdmin(true), `Bearer ${aal1}`)).toMatchObject({ ok: false, status: 403 })
    expect(await verifyUserWithMfa(makeAdmin(false, true), `Bearer ${aal1}`)).toMatchObject({ ok: false, status: 403 })
    expect(await verifyUserWithMfa(makeAdmin(true), `Bearer ${aal2}`)).toEqual({ ok: true, userId: 'u1' })
    expect(await verifyUserWithMfa(makeAdmin(false), undefined)).toMatchObject({ ok: false, status: 401 })
  })

  it('C5: Stripe ignora suscripciones incomplete/paused y limpia vigencia en incomplete_expired', () => {
    const plans = { price_scale: 'scale' }
    const baseObj = {
      id: 'sub_1',
      customer: 'cus_1',
      metadata: { tenant_id: '11111111-1111-4111-8111-111111111111' },
      items: { data: [{ price: { id: 'price_scale' }, current_period_end: 1_900_000_000 }] },
      current_period_end: 1_900_000_000,
    }
    expect(eventToChange({ id: 'evt_1', type: 'customer.subscription.created', created: 100, data: { object: { ...baseObj, status: 'incomplete' } } }, plans)).toBeNull()
    expect(eventToChange({ id: 'evt_2', type: 'customer.subscription.updated', created: 101, data: { object: { ...baseObj, status: 'paused' } } }, plans)).toBeNull()

    const expired = eventToChange({ id: 'evt_3', type: 'customer.subscription.updated', created: 102, data: { object: { ...baseObj, status: 'incomplete_expired' } } }, plans)
    expect(expired?.patch).toEqual({ status: 'canceled', current_period_end: null })
  })

  it('H7: webhook de QSS rechaza cabeceras manipuladas que contradicen el cuerpo firmado', async () => {
    const secret = 'whsec_test_secret_123456'
    const now = 1_700_000_000_000
    const ts = Math.floor(now / 1000)
    const raw = JSON.stringify({ id: 'del_1', event: 'work_order.created', data: { id: 'wo1', title: 'Prueba' } })
    const sig = `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`
    const ingest = vi.fn().mockResolvedValue('applied')
    const deps = {
      findConnection: async () => ({ tenantId: 't1', secretEnc: secret, status: 'active' }),
      decrypt: (s: string) => s,
      ingest,
      nowMs: now,
    }
    const connId = '11111111-1111-4111-8111-111111111111'

    const tamperedEvent = await handleWebhook(deps, connId, raw, { 'x-qss-signature': sig, 'x-qss-event': 'work_order.completed', 'x-qss-delivery': 'del_1' })
    expect(tamperedEvent.status).toBe(400)
    const tamperedDelivery = await handleWebhook(deps, connId, raw, { 'x-qss-signature': sig, 'x-qss-event': 'work_order.created', 'x-qss-delivery': 'del_replay' })
    expect(tamperedDelivery.status).toBe(400)
    expect(ingest).not.toHaveBeenCalled()

    const ok = await handleWebhook(deps, connId, raw, { 'x-qss-signature': sig })
    expect(ok.status).toBe(200)
    expect(ingest).toHaveBeenCalledWith('t1', 'del_1', 'work_order.created', { id: 'wo1', title: 'Prueba' })
  })

  it('H8: bloquea evasiones IPv6 en SSRF y aborta respuestas streaming > 2 MB', async () => {
    for (const ip of ['0:0:0:0:0:0:0:1', '0:0:0:0:0:0:0:0', '::127.0.0.1', '::ffff:0:127.0.0.1', '64:ff9b::169.254.169.254', '2002::1', 'fec0::1', '100::1']) {
      expect(isBlockedIp(ip), ip).toBe(true)
    }
    expect(isBlockedIp('2606:4700:4700::1111')).toBe(false)

    let chunksRead = 0
    const bigStream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        chunksRead++
        ctrl.enqueue(new Uint8Array(600_000))
      },
    })
    const client = new QssClient({
      resolve: async () => ['93.184.216.34'],
      fetch: async () => ({ ok: true, status: 200, text: async () => '', body: bigStream }),
    })
    await expect(client.listOrders('https://qss.example.com', 'qss_live_1234567890')).rejects.toThrow(/demasiado grande/)
    expect(chunksRead).toBeLessThanOrEqual(5)
  })

  it('C6: caché aislada por usuario y cola offline limpiable por usuario', async () => {
    const store = new Map<string, string>()
    const prevStorage = globalThis.localStorage
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
        get length() { return store.size },
        key: (i: number) => [...store.keys()][i] ?? null,
        clear: () => store.clear(),
      },
    })
    cacheSetScope('user-a')
    cacheSet('work.t1', [{ id: 'w1' }])
    expect(cacheGet('work.t1')).toEqual([{ id: 'w1' }])
    cacheSetScope('user-b')
    expect(cacheGet('work.t1')).toBeNull()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage })

    const q = new WorkQueue(memoryStore(), async () => {})
    const a = await q.enqueue({ userId: 'uA', tenantId: 't1', companyId: 'c1', workId: 'w1', kind: 'check_in', at: '2026-01-01T00:00:00Z', pos: null })
    const b = await q.enqueue({ userId: 'uB', tenantId: 't1', companyId: 'c1', workId: 'w2', kind: 'check_in', at: '2026-01-01T00:00:00Z', pos: null })
    await q.discard(b.id, 'uA') // no borra ítem de otro usuario
    expect(await q.list('uB')).toHaveLength(1)
    await q.clearUser('uA')
    expect(await q.list('uA')).toHaveLength(0)
    expect(await q.list('uB')).toHaveLength(1)
    expect(a.userId).toBe('uA')
  })
})

describe('Ola 1 — endurecimiento SQL y Storage (PGlite)', () => {
  let db: PGlite
  const u = {} as Record<'adminA' | 'coordA' | 'extLeadA' | 'techA' | 'adminB' | 'nadie', string>
  let tA = '', tB = '', cA = '', cB = '', mTechA = ''

  const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
  const as = (who: keyof typeof u | null, aal: 'aal1' | 'aal2' = 'aal1') =>
    asUser(db, who ? u[who] : null, aal)

  beforeAll(async () => {
    db = await createDb()
    for (const k of ['adminA', 'coordA', 'extLeadA', 'techA', 'adminB', 'nadie'] as const) u[k] = await createUser(db, k)
    await as('adminA')
    tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'emp-a') AS id`))[0].id
    await as('adminB')
    tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'emp-b') AS id`))[0].id

    await asSuperuser(db)
    await q(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator')`, [tA, u.coordA])
    cA = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Prov A') RETURNING id`, [tA]))[0].id
    cB = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Prov B') RETURNING id`, [tB]))[0].id
    await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [tA, cA, u.extLeadA])
    mTechA = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, cA, u.techA]))[0].id
  })

  afterAll(async () => { await db.close() })

  it('C1: nadie fuera de la empresa puede revocar invitaciones externas ni inyectar audit_logs', async () => {
    await as('adminA')
    await q(`SELECT public.create_invitation($1, 'external', 'ext_technician', 'nuevo@ext.test', $2)`, [tA, cA])
    await q(`SELECT public.create_invitation($1, 'external', 'ext_admin', 'lead2@ext.test', $2)`, [tA, cA])
    await q(`SELECT public.create_invitation($1, 'member', 'coordinator', 'staff@emp.test', NULL)`, [tA])

    await asSuperuser(db)
    const invs = await q<{ id: string; email: string }>(`SELECT id, email FROM public.invitations WHERE tenant_id = $1`, [tA])
    const invTech = invs.find((i) => i.email === 'nuevo@ext.test')!.id
    const invLead = invs.find((i) => i.email === 'lead2@ext.test')!.id
    const invStaff = invs.find((i) => i.email === 'staff@emp.test')!.id

    for (const attacker of ['adminB', 'nadie'] as const) {
      await as(attacker)
      await expect(q(`SELECT public.revoke_invitation($1)`, [invTech])).rejects.toThrow(/Sin permiso/)
    }
    await as('coordA')
    await expect(q(`SELECT public.revoke_invitation($1)`, [invStaff])).rejects.toThrow(/Sin permiso/)
    await as('extLeadA')
    await expect(q(`SELECT public.revoke_invitation($1)`, [invLead])).rejects.toThrow(/Sin permiso/)

    await asSuperuser(db)
    const stillOpen = await q(`SELECT id FROM public.invitations WHERE id IN ($1, $2, $3) AND revoked_at IS NULL`, [invTech, invLead, invStaff])
    expect(stillOpen).toHaveLength(3)
    const forged = await q(`SELECT id FROM public.audit_logs WHERE tenant_id = $1 AND action = 'invitation.revoked'`, [tA])
    expect(forged).toHaveLength(0)
  })

  it('C2 / H1 / H2: técnico deshabilitado pierde acceso a incidentes y NO puede leer ni borrar documentos registrados', async () => {
    await asSuperuser(db)
    const docType = (await q<{ id: string }>(`INSERT INTO public.document_types (tenant_id, name, scope, requires_expiry) VALUES ($1, 'ID', 'person', false) RETURNING id`, [tA]))[0].id

    await as('techA')
    const docPath = `${tA}/${cA}/id-tech.pdf`
    await q(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('documents', $1, $2)`, [docPath, u.techA])
    await q(`SELECT public.submit_document($1, $2, $3, $4, 'id-tech.pdf', 'application/pdf', 1000, NULL, NULL)`, [cA, mTechA, docType, docPath])

    const incId = (await q<{ id: string }>(
      `SELECT public.report_incident($1, $2, NULL, 'near_miss', 'medium', 'Fuga menor', 'detalle', 'Patio', now()) AS id`,
      [tA, cA],
    ))[0].id

    // Deshabilitamos al técnico
    await asSuperuser(db)
    await q(`UPDATE public.external_members SET status = 'disabled' WHERE id = $1`, [mTechA])

    await as('techA')
    // C2: intentar borrar el archivo registrado NO debe borrar nada
    const del = await db.query(`DELETE FROM storage.objects WHERE bucket_id = 'documents' AND name = $1`, [docPath])
    expect(del.affectedRows).toBe(0)
    // H1: ya no puede ver el objeto por owner_id
    const seen = await q(`SELECT name FROM storage.objects WHERE bucket_id = 'documents' AND name = $1`, [docPath])
    expect(seen).toHaveLength(0)
    // H2: ya no puede ver ni comentar el incidente que reportó
    expect(await q(`SELECT id FROM public.list_incidents($1, NULL)`, [tA])).toEqual([])
    await expect(q(`SELECT public.incident_detail($1)`, [incId])).rejects.toThrow(/Sin acceso/)
    await expect(q(`SELECT public.add_incident_update($1, 'nota post-baja')`, [incId])).rejects.toThrow(/Sin acceso/)

    // Restauramos al técnico para siguientes pruebas
    await asSuperuser(db)
    await q(`UPDATE public.external_members SET status = 'active' WHERE id = $1`, [mTechA])
    expect((await q(`SELECT name FROM storage.objects WHERE bucket_id = 'documents' AND name = $1`, [docPath]))).toHaveLength(1)
  })

  it('H1 / C4: sesión aal1 con 2FA enrolado no accede a Storage (avatars) y user_requires_mfa lo detecta', async () => {
    await asSuperuser(db)
    await q(`INSERT INTO auth.mfa_factors (user_id, factor_type, status) VALUES ($1, 'totp', 'verified')`, [u.adminA])

    await asService(db)
    expect((await q<{ r: boolean }>(`SELECT public.user_requires_mfa($1) AS r`, [u.adminA]))[0].r).toBe(true)
    expect((await q<{ r: boolean }>(`SELECT public.user_requires_mfa($1) AS r`, [u.adminB]))[0].r).toBe(false)

    // Con aal2 sí sube su avatar; con aal1 no puede subir, leer ni borrar
    const avPath = `${u.adminA}/foto.png`
    await as('adminA', 'aal2')
    await q(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('avatars', $1, $2)`, [avPath, u.adminA])
    expect(await q(`SELECT name FROM storage.objects WHERE bucket_id = 'avatars' AND name = $1`, [avPath])).toHaveLength(1)

    await as('adminA', 'aal1')
    expect(await q(`SELECT name FROM storage.objects WHERE bucket_id = 'avatars' AND name = $1`, [avPath])).toHaveLength(0)
    await expect(q(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('avatars', $1, $2)`, [`${u.adminA}/otra.png`, u.adminA])).rejects.toThrow()
    expect((await db.query(`DELETE FROM storage.objects WHERE bucket_id = 'avatars' AND name = $1`, [avPath])).affectedRows).toBe(0)
  })

  it('H6: qss_outbox_claim filtra por p_tenant y omite conexiones pausadas', async () => {
    await asSuperuser(db)
    await q(`INSERT INTO public.qss_connections (tenant_id, base_url, api_key_enc, webhook_secret_enc, writeback, status) VALUES ($1, 'https://a.example.com', 'encA', 'secA', true, 'active'), ($2, 'https://b.example.com', 'encB', 'secB', true, 'active')`, [tA, tB])
    const oA = (await q<{ id: string }>(`INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title) VALUES ($1, 'oa1', 'FA-1', 'Orden A') RETURNING id`, [tA]))[0].id
    const oB = (await q<{ id: string }>(`INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title) VALUES ($1, 'ob1', 'FB-1', 'Orden B') RETURNING id`, [tB]))[0].id
    const wA = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title, created_by) VALUES ($1, $2, 'Trabajo A', $3) RETURNING id`, [tA, cA, u.adminA]))[0].id
    const wB = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title, created_by) VALUES ($1, $2, 'Trabajo B', $3) RETURNING id`, [tB, cB, u.adminB]))[0].id
    await q(`INSERT INTO public.qss_outbox (tenant_id, qss_order_id, work_request_id, action) VALUES ($1, $2, $3, 'start'), ($4, $5, $6, 'start')`, [tA, oA, wA, tB, oB, wB])

    await asService(db)
    const claimedA = await q<{ tenant_id: string }>(`SELECT tenant_id FROM public.qss_outbox_claim(20, $1)`, [tA])
    expect(claimedA.map((r) => r.tenant_id)).toEqual([tA])

    // Pausamos B y verificamos que no se reclama ni se devuelve en poll_targets
    await asSuperuser(db)
    await q(`UPDATE public.qss_connections SET status = 'paused' WHERE tenant_id = $1`, [tB])
    await asService(db)
    expect(await q(`SELECT tenant_id FROM public.qss_outbox_claim(20, $1)`, [tB])).toEqual([])
    expect(await q(`SELECT tenant_id FROM public.qss_poll_targets($1)`, [tB])).toEqual([])
  })
})
