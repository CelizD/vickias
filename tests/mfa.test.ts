import type { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'pedro' | 'tecnico' | 'beto' | 'solo' | 'oper' | 'both'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, beta: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null, aal: 'aal1' | 'aal2' = 'aal1') => asUser(db, w ? u[w] : null, aal)
const factor = async (who: Who, status = 'verified') => { await asSuperuser(db); await q(`INSERT INTO auth.mfa_factors (user_id, status) VALUES ($1,$2)`, [u[who], status]) }
const clearFactors = async () => { await asSuperuser(db); await q(`DELETE FROM auth.mfa_factors`) }
const setRequire = async (t: string, v: boolean) => { await asSuperuser(db); await q(`UPDATE public.tenants SET require_2fa = $2 WHERE id = $1`, [t, v]) }
const isMember = async (who: Who, t: string, aal: 'aal1' | 'aal2' = 'aal1') => { await as(who, aal); return (await q<{ v: boolean }>(`SELECT public.is_tenant_member($1) AS v`, [t]))[0].v }
const state = async (who: Who, aal: 'aal1' | 'aal2' = 'aal1') => { await as(who, aal); return (await q<{ s: any }>(`SELECT public.my_mfa_state() AS s`))[0].s }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'pedro', 'tecnico', 'beto', 'solo', 'oper', 'both'] as const) u[n] = await createUser(db, n)
  await as('ana')
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('beto')
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  await q(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'coordinator'), ($3,$4,'viewer')`, [tA, u.coord, tB, u.both])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Beta') RETURNING id`, [tB]))[0].id
  await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,'ext_admin'), ($1,$2,$4,'ext_technician'), ($5,$6,$7,'ext_technician')`, [tA, acme, u.pedro, u.tecnico, tB, beta, u.both])
  await q(`INSERT INTO public.platform_operators (user_id) VALUES ($1)`, [u.oper])
})
afterAll(async () => { await db.close() })

describe('sin 2FA exigido ni activado todo sigue igual', () => {
  it('sesión aal1 normal', async () => {
    expect(await isMember('ana', tA)).toBe(true)
    expect(await state('ana')).toEqual({ ok: true, required: false, enrolled: false, aal: 'aal1' })
    await as('pedro')
    expect((await q(`SELECT public.external_role($1) AS r`, [acme]))[0].r).toBe('ext_admin')
  })
})

describe('quien activó 2FA debe verificar el código', () => {
  it('aal1 queda fuera de los datos de la empresa; aal2 entra', async () => {
    await clearFactors(); await factor('ana')
    expect(await isMember('ana', tA)).toBe(false)
    await as('ana')
    expect((await q(`SELECT public.has_tenant_role($1, ARRAY['admin']) AS v`, [tA]))[0].v).toBe(false)
    expect(await q(`SELECT * FROM public.tenant_members`)).toEqual([]) // RLS
    expect(await q(`SELECT * FROM public.tenants`)).toEqual([])
    expect(await isMember('ana', tA, 'aal2')).toBe(true)
    await as('ana', 'aal2')
    expect((await q(`SELECT * FROM public.tenants`)).length).toBe(1)
  })
  it('un factor sin verificar no cuenta', async () => {
    await clearFactors(); await factor('ana', 'unverified')
    expect(await isMember('ana', tA)).toBe(true)
    expect(await state('ana')).toMatchObject({ required: false, enrolled: false })
  })
  it('el factor de una persona no afecta a otra', async () => {
    await clearFactors(); await factor('ana')
    expect(await isMember('coord', tA)).toBe(true)
  })
  it('estado: ok falso en aal1, verdadero en aal2', async () => {
    await clearFactors(); await factor('ana')
    expect(await state('ana')).toEqual({ ok: false, required: true, enrolled: true, aal: 'aal1' })
    expect(await state('ana', 'aal2')).toEqual({ ok: true, required: true, enrolled: true, aal: 'aal2' })
  })
  it('las funciones que usan los ayudantes también se bloquean en aal1', async () => {
    await clearFactors(); await factor('ana')
    await as('ana')
    await expect(q(`SELECT * FROM public.list_contracts($1)`, [tA])).resolves.toEqual([]) // lista vacía, no datos
    await expect(q(`SELECT public.create_contract($1,$2,'','Contrato X',current_date,current_date,NULL,'MXN','')`, [tA, acme])).rejects.toThrow('permiso')
    await as('ana', 'aal2')
    await q(`SELECT public.create_contract($1,$2,'','Contrato X',current_date,current_date,NULL,'MXN','')`, [tA, acme])
  })
  it('operador de plataforma con 2FA activo también debe verificar', async () => {
    await clearFactors()
    await as('oper')
    expect((await q(`SELECT public.is_platform_operator() AS v`))[0].v).toBe(true)
    await factor('oper')
    await as('oper')
    expect((await q(`SELECT public.is_platform_operator() AS v`))[0].v).toBe(false)
    await as('oper', 'aal2')
    expect((await q(`SELECT public.is_platform_operator() AS v`))[0].v).toBe(true)
  })
})

describe('empresa que exige 2FA', () => {
  it('alcanza al personal y a los externos de esa empresa aunque no tengan factor', async () => {
    await clearFactors(); await setRequire(tA, true)
    for (const who of ['ana', 'coord'] as const) { expect(await isMember(who, tA)).toBe(false); expect(await isMember(who, tA, 'aal2')).toBe(true) }
    await as('pedro')
    expect((await q(`SELECT public.external_role($1) AS r`, [acme]))[0].r).toBeNull()
    expect((await q(`SELECT public.is_external_of_tenant($1) AS v`, [tA]))[0].v).toBe(false)
    await as('pedro', 'aal2')
    expect((await q(`SELECT public.external_role($1) AS r`, [acme]))[0].r).toBe('ext_admin')
    expect(await state('tecnico')).toMatchObject({ ok: false, required: true, enrolled: false })
  })
  it('no afecta a otras empresas ni a quien no pertenece', async () => {
    expect(await isMember('beto', tB)).toBe(true)
    expect(await state('solo')).toMatchObject({ ok: true, required: false })
  })
  it('quien está en ambas empresas queda bloqueado en las dos', async () => {
    await setRequire(tA, true)
    await asSuperuser(db)
    await q(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'viewer') ON CONFLICT DO NOTHING`, [tA, u.both])
    expect(await isMember('both', tB)).toBe(false)
    expect(await isMember('both', tB, 'aal2')).toBe(true)
    await asSuperuser(db)
    await q(`DELETE FROM public.tenant_members WHERE tenant_id = $1 AND user_id = $2`, [tA, u.both])
  })
  it('un externo deshabilitado ya no cuenta para la exigencia', async () => {
    await asSuperuser(db)
    await q(`UPDATE public.external_members SET status = 'disabled' WHERE user_id = $1`, [u.tecnico])
    expect(await state('tecnico')).toMatchObject({ required: false })
    await asSuperuser(db)
    await q(`UPDATE public.external_members SET status = 'active' WHERE user_id = $1`, [u.tecnico])
  })
  it('al dejar de exigirlo vuelve a la normalidad', async () => {
    await setRequire(tA, false)
    expect(await isMember('ana', tA)).toBe(true)
  })
})

describe('exigirlo desde la empresa', () => {
  it('solo un administrador, y solo si él ya lo tiene activo', async () => {
    await clearFactors(); await setRequire(tA, false)
    await as('coord')
    await expect(q(`SELECT public.set_tenant_2fa_required($1, true)`, [tA])).rejects.toThrow('administrador')
    await as('pedro')
    await expect(q(`SELECT public.set_tenant_2fa_required($1, true)`, [tA])).rejects.toThrow('administrador')
    await as('ana')
    await expect(q(`SELECT public.set_tenant_2fa_required($1, true)`, [tA])).rejects.toThrow('Activa primero')
    await expect(q(`SELECT public.set_tenant_2fa_required($1, NULL)`, [tA])).rejects.toThrow()
    await as('beto')
    await expect(q(`SELECT public.set_tenant_2fa_required($1, false)`, [tA])).rejects.toThrow('administrador')
    await as(null)
    await expect(q(`SELECT public.set_tenant_2fa_required($1, true)`, [tA])).rejects.toThrow()
  })
  it('lo activa y desactiva, deja bitácora y lo muestra con conteos', async () => {
    await clearFactors(); await factor('ana'); await factor('pedro')
    await as('ana', 'aal2')
    await q(`SELECT public.set_tenant_2fa_required($1, true)`, [tA])
    const s = (await q<{ s: any }>(`SELECT public.tenant_2fa_status($1) AS s`, [tA]))[0].s
    expect(s).toEqual({ required: true, staff_total: 2, staff_enrolled: 1, externals_total: 2, externals_enrolled: 1 })
    await q(`SELECT public.set_tenant_2fa_required($1, false)`, [tA])
    expect((await q<{ s: any }>(`SELECT public.tenant_2fa_status($1) AS s`, [tA]))[0].s.required).toBe(false)
    await asSuperuser(db)
    expect((await q(`SELECT action FROM public.audit_logs WHERE action LIKE 'security.2fa%' ORDER BY created_at, action`)).map((r) => r.action)).toEqual(['security.2fa_required', 'security.2fa_optional'])
  })
  it('el estado de 2FA solo lo ve un administrador de esa empresa', async () => {
    for (const who of ['coord', 'pedro', 'beto'] as const) { await as(who); await expect(q(`SELECT public.tenant_2fa_status($1)`, [tA])).rejects.toThrow('administrador') }
  })
  it('un admin con la sesión sin verificar tampoco puede cambiarlo', async () => {
    await clearFactors(); await factor('ana')
    await as('ana', 'aal1')
    await expect(q(`SELECT public.set_tenant_2fa_required($1, true)`, [tA])).rejects.toThrow('administrador')
  })
})

describe('petición directa a las tablas de la empresa', () => {
  it('no se puede cambiar la exigencia ni el estado de la cuenta, sí el nombre', async () => {
    await clearFactors(); await setRequire(tA, false)
    await as('ana')
    await expect(q(`UPDATE public.tenants SET require_2fa = true WHERE id = $1`, [tA])).rejects.toThrow()
    await expect(q(`UPDATE public.tenants SET status = 'active' WHERE id = $1`, [tA])).rejects.toThrow()
    await q(`UPDATE public.tenants SET name = 'Empresa A2' WHERE id = $1`, [tA])
    await asSuperuser(db)
    expect((await q(`SELECT name, require_2fa FROM public.tenants WHERE id = $1`, [tA]))[0]).toEqual({ name: 'Empresa A2', require_2fa: false })
  })
})

describe('pre-request de PostgREST', () => {
  const enforce = async (who: Who | null, path: string | null, aal: 'aal1' | 'aal2' = 'aal1') => {
    await as(who, aal)
    await q(`SELECT set_config('request.path', $1, false)`, [path ?? ''])
    return q(`SELECT public.enforce_mfa()`)
  }
  it('rechaza con 403 (PT403) a quien debe verificar y no lo ha hecho', async () => {
    await clearFactors(); await factor('ana')
    await expect(enforce('ana', '/rpc/report_incident')).rejects.toMatchObject({ code: 'PT403', message: expect.stringContaining('dos pasos') })
    await expect(enforce('ana', '/tenant_members')).rejects.toMatchObject({ code: 'PT403' })
    await expect(enforce('ana', null)).rejects.toMatchObject({ code: 'PT403' })
  })
  it('deja pasar my_mfa_state (para mostrar el código), y solo esa ruta exacta', async () => {
    await enforce('ana', '/rpc/my_mfa_state')
    await expect(enforce('ana', '/rpc/my_mfa_state_x')).rejects.toMatchObject({ code: 'PT403' })
    await expect(enforce('ana', '/rpc/other?x=/rpc/my_mfa_state')).rejects.toMatchObject({ code: 'PT403' })
  })
  it('deja pasar la sesión verificada, a quien no se le exige y a anónimos', async () => {
    await enforce('ana', '/rpc/report_incident', 'aal2')
    await enforce('coord', '/rpc/report_incident')
    await enforce(null, '/rpc/report_incident')
  })
  it('también cubre a quien la empresa le exige 2FA sin tener factor', async () => {
    await clearFactors(); await setRequire(tA, true)
    await expect(enforce('tecnico', '/rpc/report_incident')).rejects.toMatchObject({ code: 'PT403' })
    await enforce('tecnico', '/rpc/report_incident', 'aal2')
    await setRequire(tA, false)
  })
  it('cubre las funciones que consultan los miembros directamente (que los ayudantes no protegen)', async () => {
    // report_incident consulta external_members sin usar los ayudantes: con aal1 el ayudante no la frena, el pre-request sí.
    await clearFactors(); await factor('tecnico')
    await as('tecnico')
    await expect(enforce('tecnico', '/rpc/report_incident')).rejects.toMatchObject({ code: 'PT403' })
  })
})

describe('instalación', () => {
  it('la lista de funciones ejecutables sin sesión es exactamente la esperada (la misma que verificar.sql)', async () => {
    await asSuperuser(db)
    const r = await q<{ proname: string }>(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prokind = 'f' and has_function_privilege('anon', p.oid, 'EXECUTE') order by 1`)
    expect(r.map((x) => x.proname)).toEqual(['enforce_mfa', 'handle_new_user', 'has_tenant_role', 'invitation_preview', 'is_tenant_member', 'protect_last_admin', 'touch_updated_at'])
    expect(readFileSync(join(__dirname, '..', 'supabase', 'verificar.sql'), 'utf8')).toContain('enforce_mfa')
  })
  const sql = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261213000019_mfa.sql'), 'utf8')
  it('la migración activa el pre-request en el rol authenticator y avisa si no puede', () => {
    expect(sql).toContain("ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.enforce_mfa'")
    expect(sql).toContain('insufficient_privilege')
  })
  it('las funciones internas no son llamables por el cliente; las públicas sí', async () => {
    await as('ana', 'aal2')
    for (const f of ['public.mfa_enrolled($1)', 'public.mfa_required()', 'public.mfa_ok()']) await expect(q(`SELECT ${f}`, f.includes('$1') ? [u.ana] : [])).rejects.toThrow()
    await q(`SELECT public.my_mfa_state()`)
    await as(null)
    await expect(q(`SELECT public.my_mfa_state()`)).rejects.toThrow()
    await q(`SELECT public.enforce_mfa()`)
  })
})
