import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '..')
const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'))

function functionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.name.startsWith('_') ? [] : e.isDirectory() ? functionFiles(join(dir, e.name)) : /\.(ts|js)$/.test(e.name) ? [join(dir, e.name)] : [],
  )
}

function allTs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? allTs(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  )
}

describe('configuración de despliegue', () => {
  it('los imports relativos de api/ llevan .js (con "type": "module" Node falla sin la extensión y la función da 500)', () => {
    const bad: string[] = []
    for (const f of allTs(join(root, 'api'))) {
      for (const m of readFileSync(f, 'utf8').matchAll(/from '(\.{1,2}\/[^']*)'/g)) {
        if (!m[1].endsWith('.js')) bad.push(`${f}: ${m[1]}`)
      }
    }
    expect(bad).toEqual([])
  })

  it('no pasa de 12 funciones (límite del plan Hobby de Vercel)', () => {
    const files = functionFiles(join(root, 'api'))
    expect(files.length, files.join('\n')).toBeLessThanOrEqual(12)
  })
  it('las 5 tareas están registradas en el despachador y rechazan nombres desconocidos', async () => {
    const mod = await import('../api/cron/[task]')
    expect(Object.keys(mod.TASKS).sort()).toEqual(['document-alerts', 'qss-sync', 'retention', 'send-notifications', 'send-push'])
    const res = (() => {
      const r: any = { headers: {} as Record<string, string>, code: 0, body: null as unknown }
      r.setHeader = (k: string, v: string) => (r.headers[k] = v)
      r.status = (c: number) => ((r.code = c), r)
      r.json = (b: unknown) => ((r.body = b), r)
      return r
    })()
    for (const bad of ['__proto__', 'constructor', 'toString', 'nada', undefined]) {
      const r = (() => ({ ...res, code: 0, body: null }))()
      r.status = (c: number) => ((r.code = c), r)
      r.json = (b: unknown) => ((r.body = b), r)
      r.setHeader = () => {}
      await mod.default({ query: { task: bad }, headers: {} } as never, r as never)
      expect(r.code, String(bad)).toBe(404)
    }
  })
  it('cada cron apunta a una función que existe y las rutas no se repiten', () => {
    const paths = vercel.crons.map((c: { path: string }) => c.path)
    expect(new Set(paths).size).toBe(paths.length)
    expect(existsSync(join(root, 'api/cron/[task].ts'))).toBe(true)
    for (const p of paths) expect(existsSync(join(root, `api/_lib/tasks/${p.split('/').pop()}.ts`)), p).toBe(true)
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
      expect(existsSync(join(root, `api/_lib/tasks/${task}.ts`))).toBe(true)
    }
    expect(wf).toContain('secrets.CRON_SECRET')
    expect(wf).not.toMatch(/CRON_SECRET\s*[:=]\s*['"]?[A-Za-z0-9]{16,}/) // nunca el valor en claro
  })
  it('una tarea válida sin el secreto responde 401 (no se ejecuta)', async () => {
    const mod = await import('../api/cron/[task]')
    for (const name of Object.keys(mod.TASKS)) {
      let code = 0
      const r: any = { setHeader() {}, status: (c: number) => ((code = c), r), json: () => r, end: () => r }
      await mod.default({ query: { task: name }, headers: {} } as never, r)
      expect(code, name).toBe(401)
    }
  })
  it('todas las funciones de cron exigen CRON_SECRET', () => {
    for (const c of vercel.crons as Array<{ path: string }>) {
      expect(readFileSync(join(root, `api/_lib/tasks/${c.path.split('/').pop()}.ts`), 'utf8'), c.path).toContain('isAuthorizedCron')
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
