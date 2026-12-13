// Regenera supabase/setup_completo.sql con todas las migraciones, en orden.
// Uso: node scripts/build-setup.mjs
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(import.meta.dirname, '..', 'supabase', 'migrations')
const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()
let out = `-- QSS Communication: instalación completa (migraciones 1 a ${files.length} en orden).
-- Pégalo ENTERO en Supabase → SQL Editor → New query → Run, en un proyecto NUEVO y vacío.
-- Si ya aplicaste migraciones con la CLI (supabase db push), NO lo ejecutes: volvería a crear lo existente.
`
for (const f of files) out += `\n-- ===== ${f} =====\n${readFileSync(join(dir, f), 'utf8')}`
writeFileSync(join(import.meta.dirname, '..', 'supabase', 'setup_completo.sql'), out)
console.log(`setup_completo.sql: ${files.length} migraciones`)
