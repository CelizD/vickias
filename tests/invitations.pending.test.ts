import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

let db: PGlite
const u = {} as Record<'admin' | 'pedro' | 'eve' | 'sin', string>
let tA = '', tB = '', acme = ''
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: keyof typeof u | null) => asUser(db, w ? u[w] : null)
const invite = async (who: 'admin', email: string, kind = 'external', role = 'ext_admin', company: string | null = acme, tenant = tA) => {
  await as(who)
  await q(`SELECT public.create_invitation($1,$2,$3,$4,$5)`, [tenant, kind, role, email, company])
  await asSuperuser(db)
  return (await q<{ id: string }>(`SELECT id FROM public.invitations WHERE email = $1 ORDER BY created_at DESC LIMIT 1`, [email]))[0].id
}
const pending = async (w: keyof typeof u | null) => { await as(w); return q<any>(`SELECT * FROM public.my_pending_invitations()`) }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['admin', 'pedro', 'eve', 'sin'] as const) u[n] = await createUser(db, n)
  await as('admin'); tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('eve'); tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
})
afterAll(async () => { await db.close() })

describe('invitaciones pendientes (aviso)', () => {
  it('cada persona ve solo las invitaciones de su correo, con empresa y proveedor', async () => {
    await invite('admin', 'pedro@example.com')
    const p = await pending('pedro')
    expect(p).toHaveLength(1)
    expect(p[0]).toMatchObject({ tenant_name: 'Empresa A', kind: 'external', role: 'ext_admin', company_name: 'Acme' })
    expect(await pending('sin')).toHaveLength(0)
    expect(await pending('eve')).toHaveLength(0)
    await as(null)
    await expect(q(`SELECT * FROM public.my_pending_invitations()`)).rejects.toThrow()
  })
  it('sin correo confirmado no se ve nada ni se puede aceptar (nadie acepta con un correo ajeno)', async () => {
    const id = (await asSuperuser(db), (await q<{ id: string }>(`SELECT id FROM public.invitations WHERE email = 'pedro@example.com'`))[0].id)
    await q(`UPDATE auth.users SET email_confirmed_at = NULL WHERE id = $1`, [u.pedro])
    expect(await pending('pedro')).toHaveLength(0)
    await as('pedro')
    await expect(q(`SELECT public.accept_my_invitation($1)`, [id])).rejects.toThrow(/Confirma tu correo/)
    await asSuperuser(db); await q(`UPDATE auth.users SET email_confirmed_at = now() WHERE id = $1`, [u.pedro])
  })
  it('aceptar crea la membresía, marca la invitación y deja registro de auditoría', async () => {
    const id = (await pending('pedro'))[0].id
    await as('pedro')
    const r = (await q<any>(`SELECT public.accept_my_invitation($1) AS r`, [id]))[0].r
    expect(r).toMatchObject({ tenant_id: tA, kind: 'external', role: 'ext_admin', external_company_id: acme })
    await asSuperuser(db)
    expect(await q(`SELECT 1 FROM public.external_members WHERE user_id = $1 AND external_company_id = $2 AND role = 'ext_admin'`, [u.pedro, acme])).toHaveLength(1)
    expect(await q(`SELECT 1 FROM public.invitations WHERE id = $1 AND accepted_at IS NOT NULL AND accepted_by = $2`, [id, u.pedro])).toHaveLength(1)
    expect((await q<any>(`SELECT details FROM public.audit_logs WHERE action = 'invitation.accepted' AND entity_id = $1`, [id]))[0].details.via).toBe('pending_notice')
    expect(await pending('pedro')).toHaveLength(0)
  })
  it('no se acepta dos veces, ni la de otro correo, ni inexistente, ni revocada, ni vencida', async () => {
    const mine = await invite('admin', 'eve@example.com', 'member', 'viewer', null)
    await as('pedro')
    await expect(q(`SELECT public.accept_my_invitation($1)`, [mine])).rejects.toThrow(/inválida o vencida/) // es de eve
    await expect(q(`SELECT public.accept_my_invitation($1)`, [crypto.randomUUID()])).rejects.toThrow(/inválida o vencida/)
    await as('eve'); await q(`SELECT public.accept_my_invitation($1)`, [mine])
    await expect(q(`SELECT public.accept_my_invitation($1)`, [mine])).rejects.toThrow(/inválida o vencida/)
    const revoked = await invite('admin', 'sin@example.com', 'member', 'coordinator', null)
    await asSuperuser(db); await q(`UPDATE public.invitations SET revoked_at = now() WHERE id = $1`, [revoked])
    expect(await pending('sin')).toHaveLength(0)
    await as('sin'); await expect(q(`SELECT public.accept_my_invitation($1)`, [revoked])).rejects.toThrow(/inválida o vencida/)
    const old = await invite('admin', 'sin@example.com', 'member', 'viewer', null)
    await asSuperuser(db); await q(`UPDATE public.invitations SET expires_at = now() - interval '1 day' WHERE id = $1`, [old])
    expect(await pending('sin')).toHaveLength(0)
    await as('sin'); await expect(q(`SELECT public.accept_my_invitation($1)`, [old])).rejects.toThrow(/inválida o vencida/)
  })
  it('invitación de personal: acepta como miembro de la empresa con el rol invitado', async () => {
    const id = await invite('admin', 'sin@example.com', 'member', 'coordinator', null)
    await as('sin')
    await q(`SELECT public.accept_my_invitation($1)`, [id])
    await asSuperuser(db)
    expect((await q<any>(`SELECT role FROM public.tenant_members WHERE tenant_id = $1 AND user_id = $2`, [tA, u.sin]))[0].role).toBe('coordinator')
  })
  it('anónimos no pueden llamar a ninguna de las dos', async () => {
    await as(null)
    await expect(q(`SELECT * FROM public.my_pending_invitations()`)).rejects.toThrow(/permission denied/)
    await expect(q(`SELECT public.accept_my_invitation($1)`, [crypto.randomUUID()])).rejects.toThrow(/permission denied/)
    expect(tB).toBeTruthy()
  })
})
