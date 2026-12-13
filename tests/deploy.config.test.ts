import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'))

describe('configuración de despliegue', () => {
  it('cada cron apunta a una función que existe y las rutas no se repiten', () => {
    const paths = vercel.crons.map((c: { path: string }) => c.path)
    expect(new Set(paths).size).toBe(paths.length)
    for (const p of paths) expect(existsSync(join(root, `${p}.ts`)), p).toBe(true)
  })
  it('el plan Hobby de Vercel solo admite crons diarios: ninguno corre más de una vez al día', () => {
    for (const c of vercel.crons as Array<{ path: string; schedule: string }>) {
      const [min, hour, dom] = c.schedule.split(' ')
      expect(/^\d+$/.test(min), `${c.path} minuto`).toBe(true)
      expect(/^\d+$/.test(hour), `${c.path} hora`).toBe(true)
      expect(dom === '*' || /^\d+$/.test(dom)).toBe(true)
    }
  })
  it('las tareas frecuentes corren desde GitHub Actions y exigen el secreto', () => {
    const wf = readFileSync(join(root, '.github/workflows/cron.yml'), 'utf8')
    for (const task of ['send-notifications', 'qss-sync', 'send-push']) {
      expect(wf).toContain(task)
      expect(existsSync(join(root, `api/cron/${task}.ts`))).toBe(true)
    }
    expect(wf).toContain('secrets.CRON_SECRET')
    expect(wf).not.toMatch(/CRON_SECRET\s*[:=]\s*['"]?[A-Za-z0-9]{16,}/) // nunca el valor en claro
  })
  it('todas las funciones de cron exigen CRON_SECRET', () => {
    for (const c of vercel.crons as Array<{ path: string }>) {
      expect(readFileSync(join(root, `${c.path}.ts`), 'utf8'), c.path).toContain('isAuthorizedCron')
    }
  })
  it('la política de seguridad no permite scripts en línea ni de otros orígenes', () => {
    const csp = vercel.headers[0].headers.find((h: { key: string }) => h.key === 'Content-Security-Policy').value as string
    expect(csp).toMatch(/script-src 'self';/)
    expect(csp).not.toMatch(/script-src[^;]*unsafe/)
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
  })
  it('las rutas /api no caen en el rewrite de la aplicación', () => {
    expect(vercel.rewrites[0].source).toContain('(?!api/)')
  })
  it('.env.example documenta todas las variables que lee el servidor', () => {
    const example = readFileSync(join(root, '.env.example'), 'utf8')
    for (const v of ['SUPABASE_SERVICE_ROLE_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'INTEGRATION_ENCRYPTION_KEY', 'CRON_SECRET', 'RESEND_API_KEY', 'APP_URL', 'VAPID_PRIVATE_KEY']) {
      expect(example, v).toContain(`${v}=`)
    }
  })
})
