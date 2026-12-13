import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { allow, clientIp, LIMITS } from '../api/_lib/rateLimit'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

let db: PGlite
let ana: string
let beto: string
let tA: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const svc = async <T = any>(sql: string, p: unknown[] = []) => {
  await superuser(db)
  await db.exec('SET ROLE service_role')
  try {
    return await q<T>(sql, p)
  } finally {
    await db.exec('RESET ROLE')
  }
}

beforeAll(async () => {
  db = await createDb()
  ana = await createUser(db, 'ana')
  beto = await createUser(db, 'beto')
  await actAs(db, ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
})
afterAll(async () => {
  await db.close()
})

describe('límite de peticiones', () => {
  it('permite hasta el límite y bloquea el siguiente; cada clave cuenta aparte', async () => {
    const hit = async (k: string) => (await svc<{ ok: boolean }>(`SELECT public.rate_limit_hit($1, 3, 3600) AS ok`, [k]))[0].ok
    expect([await hit('a'), await hit('a'), await hit('a'), await hit('a'), await hit('a')]).toEqual([true, true, true, false, false])
    expect(await hit('b')).toBe(true)
  })
  it('la ventana se reinicia', async () => {
    await svc(`SELECT public.rate_limit_hit('w', 1, 60)`)
    expect((await svc(`SELECT public.rate_limit_hit('w', 1, 60) AS ok`))[0].ok).toBe(false)
    await superuser(db)
    await db.exec(`UPDATE public.rate_limits SET window_start = window_start - interval '2 minutes' WHERE key = 'w'`)
    expect((await svc(`SELECT public.rate_limit_hit('w', 1, 60) AS ok`))[0].ok).toBe(true)
  })
  it('rechaza parámetros inválidos', async () => {
    await expect(svc(`SELECT public.rate_limit_hit('x', 0, 60)`)).rejects.toThrow()
    await expect(svc(`SELECT public.rate_limit_hit('x', 5, 0)`)).rejects.toThrow()
  })
  it('un cliente de la app (authenticated/anon) no puede llamarla ni leer la tabla', async () => {
    for (const who of [ana, null]) {
      await actAs(db, who)
      await expect(q(`SELECT public.rate_limit_hit('z', 1000, 60)`)).rejects.toThrow()
      await expect(q(`SELECT * FROM public.rate_limits`)).rejects.toThrow()
    }
  })
})

describe('retención', () => {
  it('borra lo viejo y conserva lo reciente, la bitácora y las invitaciones aceptadas', async () => {
    await superuser(db)
    await db.query(
      `INSERT INTO public.notifications (tenant_id, user_id, kind, title, target, created_at) VALUES
        ($1, $2, 'message', 'vieja', 'messages', now() - interval '400 days'),
        ($1, $2, 'message', 'leida-vieja', 'messages', now() - interval '10 days'),
        ($1, $2, 'message', 'reciente', 'messages', now())`,
      [tA, ana],
    )
    await db.query(`UPDATE public.notifications SET read_at = now() - interval '200 days' WHERE title = 'leida-vieja'`)
    await db.query(
      `INSERT INTO public.invitations (tenant_id, kind, role, email, token_hash, expires_at, accepted_at, created_by) VALUES
        ($1, 'member', 'viewer', 'a@x.com', 'h1', now() - interval '200 days', NULL, $2),
        ($1, 'member', 'viewer', 'b@x.com', 'h2', now() - interval '200 days', now() - interval '199 days', $2),
        ($1, 'member', 'viewer', 'c@x.com', 'h3', now() + interval '3 days', NULL, $2)`,
      [tA, ana],
    )
    await db.query(`INSERT INTO public.rate_limits (key, window_start, hits) VALUES ('old', now() - interval '3 days', 1)`)
    await db.query(
      `INSERT INTO public.access_events (tenant_id, user_id, kind, created_at) VALUES
        ($1, $2, 'entry', now() - interval '400 days'), ($1, $2, 'entry', now() - interval '2 days'),
        ($1, NULL, 'invalid', now() - interval '40 days'), ($1, NULL, 'invalid', now() - interval '1 day')`,
      [tA, ana],
    )
    const audit = (await q(`SELECT count(*)::int AS n FROM public.audit_logs`))[0].n
    const r = (await svc<{ r: Record<string, number> }>(`SELECT public.retention_cleanup() AS r`))[0].r
    expect(r.notifications).toBe(2)
    expect(r.invitations).toBe(1)
    expect(r.access_events).toBe(2)
    expect(r.rate_limits).toBeGreaterThanOrEqual(1)
    await superuser(db)
    expect((await q(`SELECT title FROM public.notifications`)).map((x: any) => x.title)).toEqual(['reciente'])
    expect((await q(`SELECT email FROM public.invitations ORDER BY email`)).map((x: any) => x.email)).toEqual(['b@x.com', 'c@x.com'])
    expect((await q(`SELECT kind FROM public.access_events ORDER BY created_at`)).map((x: any) => x.kind)).toEqual(['entry', 'invalid'])
    expect((await q(`SELECT count(*)::int AS n FROM public.audit_logs`))[0].n).toBe(audit)
  })
  it('solo el servidor puede ejecutarla', async () => {
    await actAs(db, ana)
    await expect(q(`SELECT public.retention_cleanup()`)).rejects.toThrow()
  })
})

describe('exportación de datos personales', () => {
  it('devuelve solo lo de quien llama', async () => {
    await superuser(db)
    await db.query(`INSERT INTO public.notifications (tenant_id, user_id, kind, title, target) VALUES ($1, $2, 'message', 'para-ana', 'messages')`, [tA, ana])
    await actAs(db, ana)
    const mine = (await q<{ d: any }>(`SELECT public.export_my_data() AS d`))[0].d
    expect(mine.profile.email).toBe('ana@example.com')
    expect(mine.staff_memberships).toHaveLength(1)
    expect(mine.notifications.map((n: any) => n.title)).toContain('para-ana')
    expect(JSON.stringify(mine)).not.toContain('beto@example.com')

    await actAs(db, beto)
    const other = (await q<{ d: any }>(`SELECT public.export_my_data() AS d`))[0].d
    expect(other.profile.email).toBe('beto@example.com')
    expect(other.staff_memberships).toEqual([])
    expect(other.notifications).toEqual([])
    expect(JSON.stringify(other)).not.toContain('para-ana')
  })
  it('exige sesión', async () => {
    await actAs(db, null)
    await expect(q(`SELECT public.export_my_data()`)).rejects.toThrow()
  })
})

describe('ayudas del servidor', () => {
  it('clientIp toma el primer valor de x-forwarded-for y limita su largo', () => {
    expect(clientIp({ 'x-forwarded-for': '1.2.3.4, 10.0.0.1' })).toBe('1.2.3.4')
    expect(clientIp({ 'x-real-ip': '5.6.7.8' })).toBe('5.6.7.8')
    expect(clientIp({})).toBe('unknown')
    expect(clientIp({ 'x-forwarded-for': 'x'.repeat(500) })).toHaveLength(64)
  })
  it('allow: deja pasar si el límite lo permite, bloquea si no y no tumba el servicio si la base falla', async () => {
    const rpc = vi.fn()
    rpc.mockResolvedValueOnce({ data: true, error: null })
    expect(await allow({ rpc } as any, LIMITS.webhook, 'ip')).toBe(true)
    expect(rpc).toHaveBeenCalledWith('rate_limit_hit', { p_key: 'qss-webhook:ip', p_limit: 120, p_window_seconds: 60 })
    rpc.mockResolvedValueOnce({ data: false, error: null })
    expect(await allow({ rpc } as any, LIMITS.webhook, 'ip')).toBe(false)
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'down' } })
    expect(await allow({ rpc } as any, LIMITS.webhook, 'ip')).toBe(true)
    spy.mockRestore()
  })
})
