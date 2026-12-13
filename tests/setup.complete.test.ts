import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { describe, expect, it } from 'vitest'

// setup_completo.sql debe seguir al día con las migraciones: es lo que el usuario pega en Supabase.
describe('supabase/setup_completo.sql', () => {
  it('contiene todas las migraciones en orden y corre desde cero', async () => {
    const dir = join(__dirname, '..', 'supabase', 'migrations')
    const { readdirSync } = await import('node:fs')
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
    const setup = readFileSync(join(__dirname, '..', 'supabase', 'setup_completo.sql'), 'utf8')
    let last = -1
    for (const f of files) {
      const i = setup.indexOf(`-- ===== ${f} =====`)
      expect(i, `falta ${f}`).toBeGreaterThan(last)
      last = i
      expect(setup).toContain(readFileSync(join(dir, f), 'utf8'))
    }
    expect(setup).toContain(`migraciones 1 a ${files.length} en orden`)
    const { AUTH_STUB } = await import('./helpers')
    const db = new PGlite()
    await db.exec(AUTH_STUB)
    await db.exec(setup)
    const t = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'`)
    expect(t.rows[0].n).toBe(39)
    const noRls = await db.query(`SELECT 1 FROM pg_tables WHERE schemaname='public' AND NOT rowsecurity`)
    expect(noRls.rows).toHaveLength(0)
    await db.close()
  })
})
