import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
const apiFiles = walk(join(ROOT, 'api')).filter((f) => f.endsWith('.ts'))
const rel = (f: string) => relative(ROOT, f).replaceAll('\\', '/')
const handlers = apiFiles.filter((f) => !rel(f).startsWith('api/_lib/'))
const src = (f: string) => readFileSync(f, 'utf8')

describe('seguridad de las rutas /api', () => {
  it('hay rutas que revisar (no se vació la carpeta)', () => {
    expect(handlers.map(rel).sort()).toEqual([
      'api/billing/checkout.ts', 'api/billing/portal.ts', 'api/cron/[task].ts', 'api/health.ts',
      'api/qss/connect.ts', 'api/qss/sync.ts', 'api/qss/webhook.ts', 'api/send-invitation.ts', 'api/stripe-webhook.ts', 'api/support/[action].ts',
    ])
  })

  it('toda ruta que actúa (no es cron ni health) valida el método HTTP', () => {
    for (const f of handlers.filter((h) => !/cron|health/.test(rel(h)))) expect(src(f), rel(f)).toMatch(/req\.method !== ['"](POST|GET)['"]/)
  })

  it('toda ruta pública con sesión o sin firma limita la frecuencia (rate limit)', () => {
    // El webhook de Stripe se protege con firma; cron con secreto; health no actúa.
    for (const f of handlers.filter((h) => !/cron|health|stripe-webhook/.test(rel(h)))) {
      expect(src(f), rel(f)).toMatch(/allow\(admin, LIMITS\.\w+/)
    }
  })

  it('las rutas con sesión comprueban el rol y 2FA (aal2) del llamante en el servidor, no confían en el cuerpo', () => {
    for (const f of ['api/qss/connect.ts', 'api/qss/sync.ts']) expect(src(join(ROOT, f)), f).toContain('requireTenantAdmin(')
    expect(src(join(ROOT, 'api/_lib/qssRuntime.ts'))).toContain('verifyUserWithMfa(')
    for (const f of ['api/billing/checkout.ts', 'api/billing/portal.ts', 'api/send-invitation.ts', 'api/support/[action].ts']) {
      expect(src(join(ROOT, f)), f).toContain('verifyUserWithMfa(')
      expect(src(join(ROOT, f)), f).toContain('req.headers.authorization')
    }
  })

  it('los webhooks verifican firma antes de actuar y el cron valida su secreto', () => {
    expect(src(join(ROOT, 'api/stripe-webhook.ts'))).toContain('constructEvent(')
    expect(src(join(ROOT, 'api/_lib/qss.ts'))).toContain('timingSafeEqual')
    expect(src(join(ROOT, 'api/_lib/cron.ts'))).toContain('timingSafeEqual')
    const tasks = walk(join(ROOT, 'api/_lib/tasks')).filter((f) => f.endsWith('.ts'))
    expect(tasks.length).toBeGreaterThan(3)
    for (const f of tasks) expect(src(f), rel(f)).toContain('isAuthorizedCron(')
  })

  it('nunca se registran secretos ni el cuerpo completo en los logs', () => {
    for (const f of apiFiles) {
      for (const line of src(f).split('\n').filter((l) => /console\.(log|error|warn|info)/.test(l))) {
        expect(line, `${rel(f)}: ${line.trim()}`).not.toMatch(/req\.body|req\.headers|process\.env|SECRET|KEY|token|authorization/i)
      }
    }
  })

  it('el código del servidor no contiene claves incrustadas', () => {
    for (const f of [...apiFiles, ...walk(join(ROOT, 'src')).filter((x) => /\.(ts|tsx)$/.test(x))]) {
      const s = src(f)
      expect(s, rel(f)).not.toMatch(/sk_(live|test)_[A-Za-z0-9]{10,}/)
      expect(s, rel(f)).not.toMatch(/whsec_[A-Za-z0-9]{10,}/)
      expect(s, rel(f)).not.toMatch(/re_[A-Za-z0-9]{20,}/)
      expect(s, rel(f)).not.toMatch(/eyJ[A-Za-z0-9_-]{30,}\.[A-Za-z0-9_-]{30,}\./) // JWT (incluye service_role)
    }
  })

  it('el cliente no lee variables privadas: solo VITE_ públicas', () => {
    for (const f of walk(join(ROOT, 'src')).filter((x) => /\.(ts|tsx)$/.test(x))) {
      expect(src(f), rel(f)).not.toMatch(/process\.env|SERVICE_ROLE|STRIPE_SECRET|RESEND_API|INTEGRATION_ENCRYPTION_KEY|CRON_SECRET/)
    }
    const vars = new Set<string>()
    for (const f of walk(join(ROOT, 'src')).filter((x) => /\.(ts|tsx)$/.test(x))) for (const m of src(f).matchAll(/import\.meta\.env\.(\w+)/g)) vars.add(m[1])
    for (const v of vars) expect(v, v).toMatch(/^(VITE_[A-Z_]+|DEV|PROD|MODE|BASE_URL|SSR)$/)
    for (const v of vars) expect(v, v).not.toMatch(/SECRET|SERVICE|PRIVATE|PASSWORD/i)
  })

  it('las cabeceras de seguridad de vercel.json siguen presentes', () => {
    const cfg = JSON.parse(src(join(ROOT, 'vercel.json')))
    const all = Object.fromEntries(cfg.headers[0].headers.map((h: { key: string; value: string }) => [h.key, h.value]))
    expect(all['X-Content-Type-Options']).toBe('nosniff')
    expect(all['X-Frame-Options']).toBe('DENY')
    expect(all['Strict-Transport-Security']).toMatch(/max-age=\d{7,}/)
    const csp = all['Content-Security-Policy'] as string
    expect(csp).toContain("default-src 'self'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toMatch(/script-src 'self'(;| $)/) // sin 'unsafe-inline' ni 'unsafe-eval' en scripts
    expect(csp.match(/script-src[^;]*/)![0]).not.toMatch(/unsafe/)
  })
})
