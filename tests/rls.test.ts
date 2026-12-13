import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations')

// Emula lo mínimo del esquema `auth` de Supabase.
const AUTH_STUB = `
  CREATE ROLE anon NOLOGIN;
  CREATE ROLE authenticated NOLOGIN;
  CREATE SCHEMA auth;
  CREATE TABLE auth.users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb DEFAULT '{}'::jsonb
  );
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  GRANT USAGE ON SCHEMA auth, public TO anon, authenticated;
  GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;
`

let db: PGlite
const ids = {} as Record<'ana' | 'beto' | 'carla' | 'dani', string>
let tenantA: string
let tenantB: string

async function asUser(userId: string | null) {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userId ?? ''])
  await db.exec(userId ? 'SET ROLE authenticated' : 'SET ROLE anon')
}

async function asSuperuser() {
  await db.exec('RESET ROLE')
  await db.query(`SELECT set_config('request.jwt.claim.sub', '', false)`)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(AUTH_STUB)
  for (const file of readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'))
  }
  for (const name of ['ana', 'beto', 'carla', 'dani'] as const) {
    const r = await db.query<{ id: string }>(
      `INSERT INTO auth.users (email, raw_user_meta_data) VALUES ($1, $2) RETURNING id`,
      [`${name}@example.com`, JSON.stringify({ full_name: name })],
    )
    ids[name] = r.rows[0].id
  }
  await asUser(ids.ana)
  tenantA = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`)).rows[0].id
  await asUser(ids.beto)
  tenantB = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`)).rows[0].id
})

afterAll(async () => {
  await db.close()
})

describe('perfiles', () => {
  it('se crean automáticamente al registrarse un usuario', async () => {
    await asSuperuser()
    const r = await db.query(`SELECT count(*)::int AS n FROM public.profiles`)
    expect((r.rows[0] as { n: number }).n).toBe(4)
  })
})

describe('aislamiento entre empresas', () => {
  it('cada usuario ve solo su empresa', async () => {
    await asUser(ids.ana)
    const a = await db.query<{ id: string }>(`SELECT id FROM public.tenants`)
    expect(a.rows.map((r) => r.id)).toEqual([tenantA])
    await asUser(ids.beto)
    const b = await db.query<{ id: string }>(`SELECT id FROM public.tenants`)
    expect(b.rows.map((r) => r.id)).toEqual([tenantB])
  })

  it('no ve miembros ni perfiles de otra empresa', async () => {
    await asUser(ids.ana)
    const members = await db.query(`SELECT user_id FROM public.tenant_members WHERE tenant_id = $1`, [tenantB])
    expect(members.rows).toHaveLength(0)
    const profiles = await db.query<{ id: string }>(`SELECT id FROM public.profiles`)
    expect(profiles.rows.map((r) => r.id)).toEqual([ids.ana])
  })

  it('no puede editar una empresa ajena', async () => {
    await asUser(ids.ana)
    const r = await db.query(`UPDATE public.tenants SET name = 'Hackeada' WHERE id = $1`, [tenantB])
    expect(r.affectedRows).toBe(0)
  })

  it('no puede insertarse como miembro de otra empresa', async () => {
    await asUser(ids.ana)
    await expect(
      db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'admin')`, [tenantB, ids.ana]),
    ).rejects.toThrow()
  })
})

describe('roles dentro de la empresa', () => {
  it('un admin agrega miembros; un viewer no puede', async () => {
    await asUser(ids.ana)
    await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'viewer')`, [tenantA, ids.carla])
    await asUser(ids.carla)
    await expect(
      db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'viewer')`, [tenantA, ids.dani]),
    ).rejects.toThrow()
  })

  it('un viewer no puede subirse a admin', async () => {
    await asUser(ids.carla)
    const r = await db.query(`UPDATE public.tenant_members SET role = 'admin' WHERE user_id = $1`, [ids.carla])
    expect(r.affectedRows).toBe(0)
  })

  it('un viewer ve a su equipo pero no la bitácora', async () => {
    await asUser(ids.carla)
    const members = await db.query(`SELECT user_id FROM public.tenant_members WHERE tenant_id = $1`, [tenantA])
    expect(members.rows).toHaveLength(2)
    const audit = await db.query(`SELECT id FROM public.audit_logs`)
    expect(audit.rows).toHaveLength(0)
  })

  it('no se puede quitar ni degradar al último administrador', async () => {
    await asUser(ids.ana)
    await expect(
      db.query(`UPDATE public.tenant_members SET role = 'viewer' WHERE user_id = $1 AND tenant_id = $2`, [ids.ana, tenantA]),
    ).rejects.toThrow(/al menos un administrador/)
    await expect(
      db.query(`DELETE FROM public.tenant_members WHERE user_id = $1 AND tenant_id = $2`, [ids.ana, tenantA]),
    ).rejects.toThrow(/al menos un administrador/)
  })

  it('eliminar la empresa completa sí es posible (cascada)', async () => {
    await asSuperuser()
    const t = (await db.query<{ id: string }>(
      `INSERT INTO public.tenants (name, slug) VALUES ('Temporal', 'temporal') RETURNING id`,
    )).rows[0].id
    await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'admin')`, [t, ids.dani])
    await db.query(`DELETE FROM public.tenants WHERE id = $1`, [t])
    const left = await db.query(`SELECT 1 FROM public.tenant_members WHERE tenant_id = $1`, [t])
    expect(left.rows).toHaveLength(0)
  })
})

describe('bitácora inmutable', () => {
  it('el admin la lee y no puede modificarla ni borrarla', async () => {
    await asUser(ids.ana)
    const logs = await db.query(`SELECT action FROM public.audit_logs`)
    expect(logs.rows.length).toBeGreaterThan(0)
    await expect(db.query(`UPDATE public.audit_logs SET action = 'x'`)).rejects.toThrow()
    await expect(db.query(`DELETE FROM public.audit_logs`)).rejects.toThrow()
  })

  it('no se puede registrar a nombre de otro usuario ni en otra empresa', async () => {
    await asUser(ids.ana)
    await expect(
      db.query(`INSERT INTO public.audit_logs (tenant_id, actor_id, action) VALUES ($1, $2, 'falso')`, [tenantA, ids.beto]),
    ).rejects.toThrow()
    await expect(
      db.query(`INSERT INTO public.audit_logs (tenant_id, actor_id, action) VALUES ($1, $2, 'falso')`, [tenantB, ids.ana]),
    ).rejects.toThrow()
  })
})

describe('acceso anónimo y alta de empresa', () => {
  it('anon no puede leer ninguna tabla', async () => {
    await asUser(null)
    for (const table of ['profiles', 'tenants', 'tenant_members', 'audit_logs']) {
      await expect(db.query(`SELECT * FROM public.${table}`)).rejects.toThrow(/permission denied/)
    }
  })

  it('anon no puede crear empresas', async () => {
    await asUser(null)
    await expect(db.query(`SELECT public.create_tenant('Anon', 'anon-co')`)).rejects.toThrow(/permission denied/)
  })

  it('el slug inválido se rechaza', async () => {
    await asUser(ids.dani)
    await expect(db.query(`SELECT public.create_tenant('Mala', 'Mala Empresa!')`)).rejects.toThrow()
  })

  it('no se puede insertar un tenant directamente', async () => {
    await asUser(ids.dani)
    await expect(db.query(`INSERT INTO public.tenants (name, slug) VALUES ('Directo', 'directo-co')`)).rejects.toThrow()
  })
})
