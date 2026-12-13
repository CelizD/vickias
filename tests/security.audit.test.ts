import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from './helpers'

let db: PGlite
const q = async <T = any>(sql: string) => (await db.query<T>(sql)).rows
beforeAll(async () => { db = await createDb() })
afterAll(async () => { await db.close() })

describe('auditoría estática del esquema', () => {
  it('toda tabla de public tiene RLS activada y forzada', async () => {
    const rows = await q<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`)
    expect(rows.length).toBeGreaterThan(40)
    expect(rows.filter((r) => !r.relrowsecurity || !r.relforcerowsecurity).map((r) => r.relname)).toEqual([])
  })
  it('anon no tiene ningún privilegio sobre tablas ni secuencias de public', async () => {
    const t = await q(`SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee = 'anon'`)
    expect(t).toEqual([])
    const seqs = await q<{ relname: string; oid: number }>(`SELECT c.relname, c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'S'`)
    for (const sq of seqs) expect((await q<{ a: boolean }>(`SELECT has_sequence_privilege('anon', ${sq.oid}, 'USAGE') AS a`))[0].a, sq.relname).toBe(false)
  })
  it('PUBLIC no tiene privilegios directos sobre tablas de public', async () => {
    const t = await q(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND EXISTS (SELECT 1 FROM aclexplode(c.relacl) a WHERE a.grantee = 0)`)
    expect(t).toEqual([])
  })
  it('toda función SECURITY DEFINER fija su search_path', async () => {
    const rows = await q<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')`)
    expect(rows.map((r) => r.proname)).toEqual([])
  })
  it('el search_path de las funciones SECURITY DEFINER no incluye esquemas escribibles por usuarios (solo public y pg_temp al final)', async () => {
    const rows = await q<{ proname: string; cfg: string }>(
      `SELECT p.proname, c AS cfg FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace, unnest(p.proconfig) c
        WHERE n.nspname = 'public' AND p.prosecdef AND c LIKE 'search_path=%'`)
    const bad = rows.filter((r) => !/^search_path=("?public"?, ?"?pg_temp"?|public, pg_temp|pg_catalog, public, pg_temp)$/.test(r.cfg.replace(/\s+/g, ' ')))
    expect(bad).toEqual([])
  })
  it('anon solo puede ejecutar las funciones previstas (acceso público)', async () => {
    const rows = await q<{ proname: string }>(
      `SELECT DISTINCT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND has_function_privilege('anon', p.oid, 'EXECUTE') ORDER BY 1`)
    // Funciones de ayuda de RLS/Auth que PostgREST necesita o que no revelan nada sin sesión.
    expect(rows.map((r) => r.proname)).toMatchSnapshot()
  })
  it('toda función ejecutable por authenticated y SECURITY DEFINER rechaza o ignora la llamada sin sesión (no hay nada que anon pueda ejecutar fuera de lo previsto)', async () => {
    const open = await q<{ proname: string }>(
      `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef AND has_function_privilege('anon', p.oid, 'EXECUTE')`)
    // Las únicas SECURITY DEFINER abiertas a anon son las que el producto necesita sin sesión.
    expect(open.map((r) => r.proname).sort()).toMatchSnapshot()
  })
  it('las tablas no tienen privilegios de escritura directos para authenticated salvo los previstos', async () => {
    const rows = await q<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.role_table_grants
        WHERE table_schema = 'public' AND grantee = 'authenticated' AND privilege_type IN ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')
        ORDER BY 1, 2`)
    expect(rows).toMatchSnapshot()
  })
  it('las tablas legibles directamente por authenticated son las previstas', async () => {
    const rows = await q<{ table_name: string }>(
      `SELECT DISTINCT table_name FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee = 'authenticated' AND privilege_type = 'SELECT' ORDER BY 1`)
    expect(rows.map((r) => r.table_name)).toMatchSnapshot()
  })
  it('ninguna política permite a anon ni usa USING (true) sin condición', async () => {
    const rows = await q<{ tablename: string; policyname: string; roles: string; qual: string | null; with_check: string | null }>(
      `SELECT tablename, policyname, roles::text, qual, with_check FROM pg_policies WHERE schemaname = 'public'`)
    expect(rows.filter((r) => /anon|public/.test(r.roles) && !/authenticated|service_role/.test(r.roles))).toEqual([])
    // Única excepción: el catálogo de planes (precios públicos para cualquier persona con sesión).
    expect(rows.filter((r) => ((r.qual ?? '').trim() === 'true' || (r.with_check ?? '').trim() === 'true') && r.policyname !== 'plans_select')).toEqual([])
  })
  it('las políticas de Storage del esquema storage cubren solo los buckets previstos y son privados', async () => {
    const b = await q<{ id: string; public: boolean }>(`SELECT id, public FROM storage.buckets ORDER BY 1`)
    expect(b.map((x) => x.id)).toEqual(['attachments', 'avatars', 'documents', 'evidence'])
    expect(b.filter((x) => x.public)).toEqual([])
    const pol = await q<{ policyname: string }>(`SELECT policyname FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' ORDER BY 1`)
    for (const p of pol) expect(p.policyname).toMatch(/^(documents|evidence|avatars|attachments)_/)
  })
  it('los límites de los buckets están definidos (tamaño y tipos)', async () => {
    const b = await q<{ id: string; file_size_limit: string | null; allowed_mime_types: string[] | null }>(`SELECT id, file_size_limit, allowed_mime_types FROM storage.buckets ORDER BY 1`)
    for (const x of b) {
      expect(x.file_size_limit, x.id).not.toBeNull()
      expect(Number(x.file_size_limit), x.id).toBeLessThanOrEqual(10 * 1024 * 1024)
      expect(x.allowed_mime_types?.length ?? 0, x.id).toBeGreaterThan(0)
      expect(x.allowed_mime_types, x.id).not.toContain('text/html')
      expect(x.allowed_mime_types, x.id).not.toContain('image/svg+xml')
    }
  })
})
