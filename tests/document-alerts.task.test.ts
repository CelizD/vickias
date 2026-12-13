import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as string[], results: {} as Record<string, { data: unknown; error: { message: string } | null }> }))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ rpc: async (n: string) => { h.calls.push(n); return h.results[n] ?? { data: 0, error: null } } }),
}))
import handler from '../api/_lib/tasks/document-alerts'

const SECRET = 'a-long-enough-cron-secret'
const res = () => {
  const r = { code: 0, body: undefined as unknown, setHeader: vi.fn(), status(c: number) { r.code = c; return r }, json(b: unknown) { r.body = b; return r } }
  return r
}
const call = async (auth?: string) => {
  const r = res()
  await handler({ headers: { authorization: auth } } as never, r as never)
  return r
}

beforeEach(() => {
  h.calls.length = 0; h.results = {}
  process.env.CRON_SECRET = SECRET
  process.env.SUPABASE_URL = 'https://x.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'sb_secret_test'
})
afterEach(() => { delete process.env.CRON_SECRET; delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SERVICE_ROLE_KEY })

describe('cron de avisos de vencimiento', () => {
  it('sin secreto correcto no genera nada', async () => {
    expect((await call()).code).toBe(401)
    expect((await call('Bearer otra-cosa-larga-xxxxxxxxx')).code).toBe(401)
    expect(h.calls).toEqual([])
  })
  it('genera avisos de documentos, cursos y contratos y devuelve los tres conteos', async () => {
    h.results.generate_document_alerts = { data: 3, error: null }
    h.results.generate_course_alerts = { data: 2, error: null }
    h.results.generate_contract_alerts = { data: 1, error: null }
    const r = await call(`Bearer ${SECRET}`)
    expect(r.code).toBe(200)
    expect(r.body).toEqual({ ok: true, created: 3, courses: 2, contracts: 1 })
    expect(h.calls).toEqual(['generate_document_alerts', 'generate_course_alerts', 'generate_contract_alerts'])
  })
  it('si fallan los cursos, los documentos igual se generaron y responde 500', async () => {
    h.results.generate_course_alerts = { data: null, error: { message: 'no existe la función' } }
    const r = await call(`Bearer ${SECRET}`)
    expect(r.code).toBe(500)
    expect(h.calls).toEqual(['generate_document_alerts', 'generate_course_alerts', 'generate_contract_alerts'])
    expect(JSON.stringify(r.body)).not.toContain('no existe')
  })
  it('si fallan los documentos, igual intenta los cursos y responde 500', async () => {
    h.results.generate_document_alerts = { data: null, error: { message: 'boom' } }
    const r = await call(`Bearer ${SECRET}`)
    expect(r.code).toBe(500)
    expect(h.calls).toContain('generate_course_alerts')
  })
  it('si fallan los contratos, responde 500 sin ocultar el resto', async () => {
    h.results.generate_contract_alerts = { data: null, error: { message: 'boom' } }
    const r = await call(`Bearer ${SECRET}`)
    expect(r.code).toBe(500)
    expect(h.calls).toEqual(['generate_document_alerts', 'generate_course_alerts', 'generate_contract_alerts'])
  })
  it('sin Supabase configurado responde 500 sin llamar a nada', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY
    expect((await call(`Bearer ${SECRET}`)).code).toBe(500)
    expect(h.calls).toEqual([])
  })
})
