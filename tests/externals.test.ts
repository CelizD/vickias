import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

let db: PGlite
const u = {} as Record<'ana' | 'beto' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'otro' | 'intruso', string>
let tenantA: string
let tenantB: string
let acme: string // empresa externa de A
let globex: string // empresa externa de A (otra)
let acmeB: string // empresa externa de B

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)

async function token(p: Promise<{ rows: Array<Record<string, unknown>> }>): Promise<string> {
  const r = await p
  return Object.values(r.rows[0])[0] as string
}

const invite = (tenant: string, kind: string, role: string, email: string, company: string | null = null) =>
  db.query<{ t: string }>(`SELECT public.create_invitation($1, $2, $3, $4, $5) AS t`, [tenant, kind, role, email, company])

beforeAll(async () => {
  db = await createDb()
  for (const name of ['ana', 'beto', 'coord', 'viewer', 'pedro', 'tecnico', 'otro', 'intruso'] as const) {
    u[name] = await createUser(db, name)
  }

  await asUser(u.ana)
  tenantA = await token(db.query(`SELECT public.create_tenant('Empresa A', 'empresa-a')`))
  await asUser(u.beto)
  tenantB = await token(db.query(`SELECT public.create_tenant('Empresa B', 'empresa-b')`))

  // Ana arma su equipo por invitación.
  await asUser(u.ana)
  for (const [name, role] of [['coord', 'coordinator'], ['viewer', 'viewer']] as const) {
    const t = (await invite(tenantA, 'member', role, `${name}@example.com`)).rows[0].t
    await asUser(u[name])
    await db.query(`SELECT public.accept_invitation($1)`, [t])
    await asUser(u.ana)
  }

  acme = (await db.query<{ id: string }>(
    `INSERT INTO public.external_companies (tenant_id, name, kind) VALUES ($1, 'Acme Mecánica', 'contractor') RETURNING id`, [tenantA],
  )).rows[0].id
  globex = (await db.query<{ id: string }>(
    `INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Globex Refacciones') RETURNING id`, [tenantA],
  )).rows[0].id
  await asUser(u.beto)
  acmeB = (await db.query<{ id: string }>(
    `INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Acme B') RETURNING id`, [tenantB],
  )).rows[0].id
})

afterAll(async () => {
  await db.close()
})

describe('empresas externas', () => {
  it('admin y coordinador crean; viewer no', async () => {
    await asUser(u.coord)
    await db.query(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Taller Coord')`, [tenantA])
    await asUser(u.viewer)
    await expect(
      db.query(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Taller Viewer')`, [tenantA]),
    ).rejects.toThrow()
  })

  it('no se puede crear una empresa externa en otro tenant', async () => {
    await asUser(u.ana)
    await expect(
      db.query(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Intrusa')`, [tenantB]),
    ).rejects.toThrow()
  })

  it('no se puede suplantar created_by', async () => {
    await asUser(u.ana)
    await expect(
      db.query(`INSERT INTO public.external_companies (tenant_id, name, created_by) VALUES ($1, 'Falsa', $2)`, [tenantA, u.beto]),
    ).rejects.toThrow()
  })

  it('cada tenant ve solo las suyas', async () => {
    await asUser(u.ana)
    const a = await db.query<{ id: string }>(`SELECT id FROM public.external_companies`)
    expect(a.rows.map((r) => r.id)).not.toContain(acmeB)
    await asUser(u.beto)
    const b = await db.query<{ id: string }>(`SELECT id FROM public.external_companies`)
    expect(b.rows.map((r) => r.id)).toEqual([acmeB])
  })

  it('no se puede mover una empresa a otro tenant (columna protegida)', async () => {
    await asUser(u.ana)
    await expect(
      db.query(`UPDATE public.external_companies SET tenant_id = $1 WHERE id = $2`, [tenantB, acme]),
    ).rejects.toThrow(/permission denied/)
  })
})

describe('invitaciones', () => {
  it('el token no se guarda en claro ni se expone al cliente', async () => {
    await asUser(u.ana)
    const t = (await invite(tenantA, 'external', 'ext_admin', 'pedro@example.com', acme)).rows[0].t
    await expect(db.query(`SELECT token_hash FROM public.invitations`)).rejects.toThrow(/permission denied/)
    const rows = await db.query(`SELECT * FROM public.invitations`).catch(() => null)
    expect(rows).toBeNull() // SELECT * incluye token_hash: denegado
    await asSuperuser()
    const stored = await db.query<{ token_hash: string }>(`SELECT token_hash FROM public.invitations WHERE email = 'pedro@example.com' AND revoked_at IS NULL`)
    expect(stored.rows[0].token_hash).not.toBe(t)
    expect(t.length).toBeGreaterThanOrEqual(60)
  })

  it('un viewer o un coordinador no pueden invitar al equipo', async () => {
    await asUser(u.viewer)
    await expect(invite(tenantA, 'member', 'viewer', 'x@example.com')).rejects.toThrow(/administrador/)
    await asUser(u.coord)
    await expect(invite(tenantA, 'member', 'admin', 'x@example.com')).rejects.toThrow(/administrador/)
  })

  it('un viewer no puede invitar externos', async () => {
    await asUser(u.viewer)
    await expect(invite(tenantA, 'external', 'ext_technician', 'x@example.com', acme)).rejects.toThrow(/permiso/)
  })

  it('no se puede invitar a una empresa externa de otro tenant', async () => {
    await asUser(u.ana)
    await expect(invite(tenantA, 'external', 'ext_technician', 'x@example.com', acmeB)).rejects.toThrow(/no pertenece/)
  })

  it('flujo completo: responsable externo acepta y queda activo', async () => {
    await asUser(u.ana)
    const t = (await invite(tenantA, 'external', 'ext_admin', 'pedro@example.com', acme)).rows[0].t
    await asUser(null)
    const prev = await db.query<{ tenant_name: string; company_name: string; email: string }>(`SELECT * FROM public.invitation_preview($1)`, [t])
    expect(prev.rows[0]).toMatchObject({ tenant_name: 'Empresa A', company_name: 'Acme Mecánica', email: 'pedro@example.com' })
    await asUser(u.pedro)
    const res = await db.query<{ r: { kind: string; role: string } }>(`SELECT public.accept_invitation($1) AS r`, [t])
    expect(res.rows[0].r).toMatchObject({ kind: 'external', role: 'ext_admin' })
    const me = await db.query(`SELECT role, status FROM public.external_members WHERE user_id = $1`, [u.pedro])
    expect(me.rows[0]).toMatchObject({ role: 'ext_admin', status: 'active' })
  })

  it('un token es de un solo uso', async () => {
    await asUser(u.ana)
    const t = (await invite(tenantA, 'external', 'ext_viewer', 'otro@example.com', globex)).rows[0].t
    await asUser(u.otro)
    await db.query(`SELECT public.accept_invitation($1)`, [t])
    await expect(db.query(`SELECT public.accept_invitation($1)`, [t])).rejects.toThrow(/inválida o vencida/)
  })

  it('otro usuario no puede usar una invitación ajena', async () => {
    await asUser(u.ana)
    const t = (await invite(tenantA, 'external', 'ext_technician', 'tecnico@example.com', acme)).rows[0].t
    await asUser(u.intruso)
    await expect(db.query(`SELECT public.accept_invitation($1)`, [t])).rejects.toThrow(/otro correo/)
    const r = await db.query(`SELECT 1 FROM public.external_members WHERE user_id = $1`, [u.intruso])
    expect(r.rows).toHaveLength(0)
  })

  it('invitación vencida o revocada no sirve', async () => {
    await asUser(u.ana)
    const t1 = (await invite(tenantA, 'external', 'ext_technician', 'intruso@example.com', acme)).rows[0].t
    await asSuperuser()
    await db.query(`UPDATE public.invitations SET expires_at = now() - interval '1 minute' WHERE email = 'intruso@example.com'`)
    await asUser(u.intruso)
    await expect(db.query(`SELECT public.accept_invitation($1)`, [t1])).rejects.toThrow(/inválida o vencida/)

    await asUser(u.ana)
    const t2 = (await invite(tenantA, 'external', 'ext_technician', 'intruso@example.com', acme)).rows[0].t
    const inv = await db.query<{ id: string }>(`SELECT id FROM public.invitations WHERE email = 'intruso@example.com' AND revoked_at IS NULL AND accepted_at IS NULL`)
    await db.query(`SELECT public.revoke_invitation($1)`, [inv.rows[0].id])
    await asUser(u.intruso)
    await expect(db.query(`SELECT public.accept_invitation($1)`, [t2])).rejects.toThrow(/inválida o vencida/)
  })

  it('reinvitar al mismo correo revoca la anterior', async () => {
    await asUser(u.ana)
    const t1 = (await invite(tenantA, 'external', 'ext_technician', 'tecnico@example.com', globex)).rows[0].t
    const t2 = (await invite(tenantA, 'external', 'ext_technician', 'tecnico@example.com', globex)).rows[0].t
    await asUser(u.tecnico)
    await expect(db.query(`SELECT public.accept_invitation($1)`, [t1])).rejects.toThrow(/inválida o vencida/)
    await db.query(`SELECT public.accept_invitation($1)`, [t2])
  })

  it('vista previa: token inexistente no devuelve nada', async () => {
    await asUser(null)
    const r = await db.query(`SELECT * FROM public.invitation_preview('nada')`)
    expect(r.rows).toHaveLength(0)
  })
})

describe('permisos del responsable externo (ext_admin)', () => {
  it('invita técnicos de su empresa, pero no a otro responsable ni a otra empresa', async () => {
    await asUser(u.pedro)
    await invite(tenantA, 'external', 'ext_technician', 'nuevo@example.com', acme)
    await expect(invite(tenantA, 'external', 'ext_admin', 'nuevo2@example.com', acme)).rejects.toThrow(/permiso/)
    await expect(invite(tenantA, 'external', 'ext_technician', 'nuevo3@example.com', globex)).rejects.toThrow(/permiso/)
    await expect(invite(tenantA, 'member', 'viewer', 'nuevo4@example.com')).rejects.toThrow(/administrador/)
  })

  it('ve a su equipo e invitaciones, pero no otras empresas externas', async () => {
    await asUser(u.pedro)
    const companies = await db.query<{ id: string }>(`SELECT id FROM public.external_companies`)
    expect(companies.rows.map((r) => r.id)).toEqual([acme])
    const inv = await db.query<{ external_company_id: string }>(`SELECT external_company_id FROM public.invitations`)
    expect(inv.rows.every((r) => r.external_company_id === acme)).toBe(true)
  })

  it('no puede deshabilitar a sí mismo ni a personas de otra empresa externa', async () => {
    await asUser(u.pedro)
    const me = await db.query<{ id: string }>(`SELECT id FROM public.external_members WHERE user_id = $1`, [u.pedro])
    await expect(db.query(`SELECT public.set_external_member_status($1, 'disabled')`, [me.rows[0].id])).rejects.toThrow(/permiso/)
    // 'otro' pertenece a Globex: Pedro (Acme) no lo ve ni puede tocarlo.
    await asSuperuser()
    const other = await db.query<{ id: string }>(`SELECT id FROM public.external_members WHERE user_id = $1`, [u.otro])
    await asUser(u.pedro)
    await expect(db.query(`SELECT public.set_external_member_status($1, 'disabled')`, [other.rows[0].id])).rejects.toThrow(/permiso/)
  })

  it('un técnico no puede editar a otros ni cambiar su propio rol', async () => {
    await asUser(u.ana)
    const t = (await invite(tenantA, 'external', 'ext_technician', 'intruso@example.com', acme)).rows[0].t
    await asUser(u.intruso)
    await db.query(`SELECT public.accept_invitation($1)`, [t])
    const r = await db.query(`UPDATE public.external_members SET role = 'ext_admin' WHERE user_id = $1`, [u.intruso])
    expect(r.affectedRows).toBe(0)
    await expect(invite(tenantA, 'external', 'ext_viewer', 'z@example.com', acme)).rejects.toThrow(/permiso/)
  })

  it('el responsable deshabilita y reactiva a un técnico de su empresa', async () => {
    await asUser(u.pedro)
    const tec = await db.query<{ id: string }>(`SELECT id FROM public.external_members WHERE user_id = $1`, [u.intruso])
    await db.query(`SELECT public.set_external_member_status($1, 'disabled')`, [tec.rows[0].id])
    await asUser(u.intruso)
    expect((await db.query(`SELECT 1 FROM public.tenants`)).rows).toHaveLength(0)
    await asUser(u.pedro)
    await db.query(`SELECT public.set_external_member_status($1, 'active')`, [tec.rows[0].id])
    await asUser(u.intruso)
    expect((await db.query(`SELECT 1 FROM public.tenants`)).rows).toHaveLength(1)
  })
})

describe('aislamiento de las personas externas', () => {
  it('un técnico de Acme no ve datos internos de la empresa', async () => {
    await asUser(u.intruso)
    for (const table of ['tenant_members', 'audit_logs', 'invitations']) {
      const r = await db.query(`SELECT 1 FROM public.${table}`).catch(() => ({ rows: [] }))
      expect(r.rows).toHaveLength(0)
    }
    const tenants = await db.query<{ name: string }>(`SELECT name FROM public.tenants`)
    expect(tenants.rows.map((r) => r.name)).toEqual(['Empresa A'])
  })

  it('un técnico solo ve su empresa externa, no las demás de su cliente', async () => {
    await asUser(u.intruso)
    const c = await db.query<{ id: string }>(`SELECT id FROM public.external_companies`)
    expect(c.rows.map((r) => r.id)).toEqual([acme])
  })

  it('un externo no ve nada de otro tenant', async () => {
    await asUser(u.pedro)
    const c = await db.query(`SELECT 1 FROM public.external_companies WHERE tenant_id = $1`, [tenantB])
    expect(c.rows).toHaveLength(0)
  })

  it('al suspender la empresa externa, sus personas pierden el acceso', async () => {
    await asUser(u.ana)
    await db.query(`UPDATE public.external_companies SET status = 'suspended' WHERE id = $1`, [acme])
    await asUser(u.intruso)
    expect((await db.query(`SELECT 1 FROM public.external_companies`)).rows).toHaveLength(0)
    expect((await db.query(`SELECT 1 FROM public.tenants`)).rows).toHaveLength(0)
    await asUser(u.ana)
    await db.query(`UPDATE public.external_companies SET status = 'active' WHERE id = $1`, [acme])
  })

  it('el personal puede deshabilitar a una persona y esta pierde el acceso', async () => {
    await asUser(u.coord)
    const m = await db.query<{ id: string }>(`SELECT id FROM public.external_members WHERE user_id = $1`, [u.intruso])
    await db.query(`SELECT public.set_external_member_status($1, 'disabled')`, [m.rows[0].id])
    await asUser(u.intruso)
    expect((await db.query(`SELECT 1 FROM public.tenants`)).rows).toHaveLength(0)
  })

  it('perfiles: el personal ve a sus externos; un técnico no ve a otras personas', async () => {
    await asUser(u.coord)
    const staff = await db.query<{ id: string }>(`SELECT id FROM public.profiles`)
    expect(staff.rows.map((r) => r.id)).toContain(u.pedro)
    expect(staff.rows.map((r) => r.id)).not.toContain(u.beto)
    await asUser(u.pedro)
    const ext = await db.query<{ id: string }>(`SELECT id FROM public.profiles`)
    expect(ext.rows.map((r) => r.id)).toContain(u.intruso) // su propio técnico
    expect(ext.rows.map((r) => r.id)).not.toContain(u.ana)
    expect(ext.rows.map((r) => r.id)).not.toContain(u.otro) // de Globex
    await asUser(u.intruso)
    const tec = await db.query<{ id: string }>(`SELECT id FROM public.profiles`)
    expect(tec.rows.map((r) => r.id)).toEqual([u.intruso])
  })

  it('anon no puede aceptar invitaciones ni leer tablas nuevas', async () => {
    await asUser(null)
    await expect(db.query(`SELECT public.accept_invitation('x')`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`SELECT * FROM public.external_companies`)).rejects.toThrow(/permission denied/)
  })
})
