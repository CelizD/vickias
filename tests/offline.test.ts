import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'pedro' | 'tecnico' | 'tecnico2' | 'beto'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string
let acme: string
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
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
const H = 3600_000
const PNG = 'data:image/png;base64,iVBORw0KGgo='

const newWork = async (backdateDays = 0) => {
  await asUser(u.coord)
  const w = (await q<{ id: string }>(`SELECT public.create_work_request($1, 'Trabajo', '', '', 'normal', NULL, ARRAY['Paso 1'], '') AS id`, [acme]))[0].id
  await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
  if (backdateDays) {
    await asSuperuser()
    await db.query(`UPDATE public.work_requests SET assigned_at = now() - ($2 || ' days')::interval WHERE id = $1`, [w, String(backdateDays)])
  }
  return w
}
const work = async (id: string) => {
  await asSuperuser()
  return (await q(`SELECT status, check_in_at, check_out_at, assigned_at FROM public.work_requests WHERE id = $1`, [id]))[0]
}

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'pedro', 'tecnico', 'tecnico2', 'beto'] as const) u[n] = await createUser(db, n)
  await asUser(u.ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator')`, [tA, u.coord])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Acme') RETURNING id`, [tA]))[0].id
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [tA, acme, u.pedro])
  mTec = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, acme, u.tecnico]))[0].id
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician')`, [tA, acme, u.tecnico2])
})

afterAll(async () => {
  await db.close()
})

describe('acciones guardadas sin conexión: hora real y reintentos', () => {
  it('conserva la hora en que ocurrió la entrada y la salida', async () => {
    const w = await newWork(1)
    await asUser(u.tecnico)
    const inAt = ago(3 * 60_000)
    const outAt = ago(60_000)
    await q(`SELECT public.work_check_in($1, 19.4, -99.1, $2)`, [w, inAt])
    await q(`SELECT public.work_check_out($1, NULL, NULL, $2)`, [w, outAt])
    const r = await work(w)
    expect(Math.abs(new Date(r.check_in_at).getTime() - new Date(inAt).getTime())).toBeLessThan(2)
    expect(Math.abs(new Date(r.check_out_at).getTime() - new Date(outAt).getTime())).toBeLessThan(2)
    expect((await q(`SELECT client_at FROM public.work_events WHERE request_id = $1 AND kind = 'check_in'`, [w]))[0].client_at).not.toBeNull()
  })

  it('una hora en el futuro o de hace más de 7 días se reemplaza por la del servidor', async () => {
    for (const bad of [new Date(Date.now() + 2 * H).toISOString(), ago(8 * 24 * H)]) {
      const w = await newWork()
      await asUser(u.tecnico)
      await q(`SELECT public.work_check_in($1, NULL, NULL, $2)`, [w, bad])
      expect(Math.abs(new Date((await work(w)).check_in_at).getTime() - Date.now())).toBeLessThan(60_000)
    }
  })

  it('no se puede declarar una entrada anterior a la asignación ni una salida anterior a la entrada', async () => {
    const w = await newWork(2)
    await asUser(u.tecnico)
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL, $2)`, [w, ago(6 * 24 * H)])
    let r = await work(w)
    expect(new Date(r.check_in_at).getTime()).toBeGreaterThanOrEqual(new Date(r.assigned_at).getTime())
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_out($1, NULL, NULL, $2)`, [w, ago(5 * 24 * H)])
    r = await work(w)
    expect(new Date(r.check_out_at).getTime()).toBeGreaterThanOrEqual(new Date(r.check_in_at).getTime())
  })

  it('repetir entrada o salida no cambia nada ni duplica el historial', async () => {
    const w = await newWork()
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    const first = await work(w)
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL, $2)`, [w, ago(1000)])
    await q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])
    const out = await work(w)
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])
    expect((await work(w)).check_in_at).toEqual(first.check_in_at)
    expect((await work(w)).check_out_at).toEqual(out.check_out_at)
    expect(await q(`SELECT 1 FROM public.work_events WHERE request_id = $1 AND kind IN ('check_in', 'check_out')`, [w])).toHaveLength(2)
  })

  it('el reintento no abre la puerta a quien no es la persona asignada', async () => {
    const w = await newWork()
    await asUser(u.tecnico2)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL, NULL)`, [w])).rejects.toThrow(/no encontrada/)
    await asUser(u.pedro)
    await expect(q(`SELECT public.work_check_out($1, NULL, NULL, NULL)`, [w])).rejects.toThrow(/no encontrada/)
  })

  it('evidencia y reporte se pueden reenviar sin duplicarse', async () => {
    const w = await newWork()
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    await asSuperuser()
    const path = `${tA}/${acme}/e-${w}.jpg`
    await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [path, u.tecnico])
    await asUser(u.tecnico)
    const a = (await q<{ id: string }>(`SELECT public.work_add_evidence($1, $2, 'f.jpg', 'image/jpeg', 100, '') AS id`, [w, path]))[0].id
    const b = (await q<{ id: string }>(`SELECT public.work_add_evidence($1, $2, 'f.jpg', 'image/jpeg', 100, '') AS id`, [w, path]))[0].id
    expect(b).toBe(a)
    await q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])
    const cid = '11111111-1111-4111-8111-111111111111'
    const send = (c: string | null) => q(`SELECT public.submit_work_report($1, 'Trabajo terminado sin novedad', '[{"done":true}]'::jsonb, 'Luis', $2, $3)`, [w, PNG, c])
    await send(cid)
    await send(cid)
    expect(await q(`SELECT 1 FROM public.work_reports WHERE request_id = $1`, [w])).toHaveLength(1)
    // Otro envío distinto después de enviado sigue sin poder hacerse.
    await expect(send('22222222-2222-4222-8222-222222222222')).rejects.toThrow(/salida/)
    await expect(send(null)).rejects.toThrow(/salida/)
    expect((await work(w)).status).toBe('submitted')
  })
})

describe('suscripciones push', () => {
  const EP = 'https://fcm.googleapis.com/fcm/send/abc123'
  const KEY = 'B'.repeat(65)
  const AUTH = 'a'.repeat(22)

  it('cada persona registra y ve solo sus propias suscripciones', async () => {
    await asUser(u.tecnico)
    await q(`SELECT public.register_push_subscription($1, $2, $3)`, [EP, KEY, AUTH])
    await q(`SELECT public.register_push_subscription($1, $2, $3)`, [EP, KEY, AUTH]) // idempotente
    expect((await q(`SELECT endpoint FROM public.my_push_endpoints()`)).map((r) => r.endpoint)).toEqual([EP])
    await asUser(u.pedro)
    expect(await q(`SELECT endpoint FROM public.my_push_endpoints()`)).toHaveLength(0)
  })

  it('las llaves no se pueden leer ni escribir directamente', async () => {
    await asUser(u.tecnico)
    await expect(q(`SELECT * FROM public.push_subscriptions`)).rejects.toThrow(/permission denied/)
    await expect(q(`INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://x.com/a', $2, $3)`, [u.tecnico, KEY, AUTH])).rejects.toThrow(/permission denied/)
    await asUser(null)
    await expect(q(`SELECT public.register_push_subscription($1, $2, $3)`, [EP, KEY, AUTH])).rejects.toThrow(/permission denied/)
  })

  it('rechaza direcciones que no son https o datos absurdos', async () => {
    await asUser(u.tecnico)
    await expect(q(`SELECT public.register_push_subscription('http://fcm.googleapis.com/a', $1, $2)`, [KEY, AUTH])).rejects.toThrow()
    for (const bad of ['https://169.254.169.254/latest', 'https://internal.example.com/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/?https://fcm.googleapis.com/x', 'https://user@fcm.googleapis.com/x', 'https://fcm.googleapis.com@evil.com/x']) {
      await expect(q(`SELECT public.register_push_subscription($1, $2, $3)`, [bad, KEY, AUTH]), bad).rejects.toThrow()
    }
    for (const good of ['https://web.push.apple.com/abc', 'https://wns2-par02p.notify.windows.com/w/?token=x']) {
      await q(`SELECT public.register_push_subscription($1, $2, $3)`, [good, KEY, AUTH])
      await q(`SELECT public.remove_push_subscription($1)`, [good])
    }
    await expect(q(`SELECT public.register_push_subscription('https://x.com/a', 'corta', $1)`, [AUTH])).rejects.toThrow()
  })

  it('solo se puede quitar la suscripción propia', async () => {
    await asUser(u.pedro)
    await q(`SELECT public.remove_push_subscription($1)`, [EP])
    await asUser(u.tecnico)
    expect(await q(`SELECT endpoint FROM public.my_push_endpoints()`)).toHaveLength(1)
    await q(`SELECT public.remove_push_subscription($1)`, [EP])
    expect(await q(`SELECT endpoint FROM public.my_push_endpoints()`)).toHaveLength(0)
  })

  it('si el mismo navegador cambia de cuenta, la suscripción pasa a la nueva', async () => {
    await asUser(u.tecnico)
    await q(`SELECT public.register_push_subscription($1, $2, $3)`, [EP, KEY, AUTH])
    await asUser(u.pedro)
    await q(`SELECT public.register_push_subscription($1, $2, $3)`, [EP, KEY, AUTH])
    await asUser(u.tecnico)
    expect(await q(`SELECT endpoint FROM public.my_push_endpoints()`)).toHaveLength(0)
    await asUser(u.pedro)
    expect(await q(`SELECT endpoint FROM public.my_push_endpoints()`)).toHaveLength(1)
    await q(`SELECT public.remove_push_subscription($1)`, [EP])
  })
})

describe('envío de push', () => {
  const EP = 'https://updates.push.services.mozilla.com/wpush/v2/xyz'
  let sub: string
  const states = async () => {
    await asSuperuser()
    return q<{ title: string; push_state: string }>(`SELECT title, push_state FROM public.notifications ORDER BY created_at, title`)
  }

  it('solo se encolan avisos para quien tiene un dispositivo suscrito', async () => {
    await asUser(u.tecnico)
    await q(`SELECT public.register_push_subscription($1, $2, $3)`, [EP, 'B'.repeat(65), 'a'.repeat(22)])
    await asSuperuser()
    sub = (await q<{ id: string }>(`SELECT id FROM public.push_subscriptions`))[0].id
    await db.query(`UPDATE public.notifications SET push_state = 'skipped'`)
    await newWork() // avisa al técnico (suscrito)
    const s = await states()
    expect(s.filter((n) => n.title.startsWith('Trabajo asignado')).pop()!.push_state).toBe('pending')
    expect(s.filter((n) => n.title.startsWith('Nueva solicitud')).every((n) => n.push_state === 'skipped')).toBe(true) // el responsable no está suscrito
  })

  it('solo el servidor reclama; devuelve la suscripción y no entrega dos veces', async () => {
    await asUser(u.tecnico)
    await expect(q(`SELECT * FROM public.push_claim(10)`)).rejects.toThrow(/permission denied/)
    await expect(q(`SELECT public.push_result(gen_random_uuid(), 1)`)).rejects.toThrow(/permission denied/)
    await expect(q(`SELECT public.push_drop($1)`, [sub])).rejects.toThrow(/permission denied/)
    const first = await svc(`SELECT * FROM public.push_claim(10)`)
    expect(first).toHaveLength(1)
    expect(first[0]).toMatchObject({ endpoint: EP, target: 'work', sub_id: sub })
    expect(await svc(`SELECT * FROM public.push_claim(10)`)).toHaveLength(0)
    await svc(`SELECT public.push_result($1, 1)`, [first[0].notification_id])
    expect((await states()).filter((n) => n.title.startsWith('Trabajo asignado')).pop()!.push_state).toBe('sent')
  })

  it('un envío atascado se retoma; los avisos de hace más de una hora se descartan', async () => {
    await newWork()
    const [c] = await svc(`SELECT * FROM public.push_claim(10)`)
    await asSuperuser()
    await db.query(`UPDATE public.notifications SET push_claimed_at = now() - interval '10 minutes' WHERE id = $1`, [c.notification_id])
    expect(await svc(`SELECT * FROM public.push_claim(10)`)).toHaveLength(1)
    await asSuperuser()
    await db.query(`UPDATE public.notifications SET created_at = now() - interval '2 hours' WHERE id = $1`, [c.notification_id])
    expect(await svc(`SELECT * FROM public.push_claim(10)`)).toHaveLength(0)
    expect((await q(`SELECT push_state FROM public.notifications WHERE id = $1`, [c.notification_id]))[0].push_state).toBe('skipped')
  })

  it('una suscripción caducada se elimina', async () => {
    await svc(`SELECT public.push_drop($1)`, [sub])
    await asUser(u.tecnico)
    expect(await q(`SELECT endpoint FROM public.my_push_endpoints()`)).toHaveLength(0)
  })

  it('un aviso sin entregas se marca fallido', async () => {
    await asUser(u.tecnico)
    await q(`SELECT public.register_push_subscription($1, $2, $3)`, [EP, 'B'.repeat(65), 'a'.repeat(22)])
    await newWork()
    const [c] = await svc(`SELECT * FROM public.push_claim(10)`)
    await svc(`SELECT public.push_result($1, 0)`, [c.notification_id])
    await asSuperuser()
    expect((await q(`SELECT push_state FROM public.notifications WHERE id = $1`, [c.notification_id]))[0].push_state).toBe('failed')
  })
})
