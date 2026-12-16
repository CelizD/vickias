import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { syncProviders, type SyncDeps } from '../api/_lib/qss'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

let db: PGlite
let ana: string
let beto: string
let tA: string
let tB: string
let acme: string
let sur: string
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const snap = async (tenant: string) => {
  await asSuperuser(db)
  await db.exec('SET ROLE service_role')
  try {
    return (await q<{ s: any[] }>(`SELECT public.qss_provider_snapshot($1) AS s`, [tenant]))[0].s
  } finally {
    await db.exec('RESET ROLE')
  }
}

beforeAll(async () => {
  db = await createDb()
  ana = await createUser(db, 'ana')
  beto = await createUser(db, 'beto')
  const pedro = await createUser(db, 'pedro')
  const luis = await createUser(db, 'luis')
  await asUser(db, ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await asUser(db, beto)
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name, kind, tax_id, contact_name, contact_email, contact_phone) VALUES ($1, 'Acme', 'contractor', 'ACM010101AAA', 'Ana', 'a@acme.mx', '555') RETURNING id`, [tA]))[0].id
  sur = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name, kind, status) VALUES ($1, 'Eléctrica Sur', 'technician', 'suspended') RETURNING id`, [tA]))[0].id
  await q(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Ajena de B')`, [tB])
  await q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin'), ($1, $2, $4, 'ext_technician')`, [tA, acme, pedro, luis])
  const w = await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title, status) VALUES ($1, $2, 'Abierto', 'open'), ($1, $2, 'Hecho', 'completed') RETURNING id`, [tA, acme])
  await q(`INSERT INTO public.work_ratings (tenant_id, external_company_id, work_request_id, quality, punctuality, safety) VALUES ($1, $2, $3, 5, 4, 4)`, [tA, acme, w[1].id])
})
afterAll(async () => { await db.close() })

describe('foto de proveedores para el directorio de QSS', () => {
  it('trae los datos, los conteos y la calificación solo de la empresa pedida', async () => {
    const s = await snap(tA)
    expect(s.map((p) => p.name)).toEqual(['Acme', 'Eléctrica Sur'])
    expect(s[0]).toMatchObject({ ref: acme, kind: 'company', taxId: 'ACM010101AAA', contactEmail: 'a@acme.mx', status: 'active', peopleActive: 2, openWorks: 1, ratingsCount: 1 })
    expect(Number(s[0].rating)).toBeCloseTo(4.33, 2)
    expect(s[1]).toMatchObject({ ref: sur, kind: 'individual', status: 'inactive', peopleActive: 0, rating: null })
    expect((await snap(tB)).map((p) => p.name)).toEqual(['Ajena de B'])
  })

  it('solo el servidor la puede pedir (no el personal ni usuarios sin sesión)', async () => {
    for (const who of [ana, null]) {
      await asUser(db, who)
      await expect(q(`SELECT public.qss_provider_snapshot($1)`, [tA])).rejects.toThrow(/permission denied/)
    }
  })
})

describe('envío del directorio a QSS', () => {
  const deps = (over: Partial<SyncDeps> = {}, calls: unknown[] = []): SyncDeps => ({
    client: { listOrders: async () => [], setStatus: async () => {}, syncProviders: async (_b, key, p) => { calls.push({ key, n: p.length }) } },
    decrypt: (b) => `dec:${b}`,
    pollTargets: async () => [{ tenantId: 't1', baseUrl: 'https://qss.example.com', apiKeyEnc: 'k1' }, { tenantId: 't2', baseUrl: 'https://qss.example.com', apiKeyEnc: 'k2' }],
    pollResult: async () => {},
    ingest: async () => 'applied',
    claim: async () => [],
    outboxResult: async () => {},
    providerSnapshot: async (t) => (t === 't1' ? [{ ref: 'a' }, { ref: 'b' }] : [{ ref: 'c' }]),
    ...over,
  })
  it('envía la foto de cada empresa con su propia clave', async () => {
    const calls: unknown[] = []
    expect(await syncProviders(deps({}, calls))).toEqual({ synced: 2, failed: 0 })
    expect(calls).toEqual([{ key: 'dec:k1', n: 2 }, { key: 'dec:k2', n: 1 }])
  })
  it('si una empresa falla (QSS sin directorio o clave de lectura) se sigue con las demás', async () => {
    let n = 0
    const d = deps({ client: { listOrders: async () => [], setStatus: async () => {}, syncProviders: async () => { if (n++ === 0) throw new Error('QSS respondió HTTP 404.') } } })
    expect(await syncProviders(d)).toEqual({ synced: 1, failed: 1 })
  })
  it('sin la función de foto no hace nada', async () => {
    expect(await syncProviders(deps({ providerSnapshot: undefined }))).toEqual({ synced: 0, failed: 0 })
  })
})

describe('envío de comentarios a QSS', () => {
  const base = (over: Partial<SyncDeps>, sent: unknown[], results: unknown[]): SyncDeps => ({
    client: { listOrders: async () => [], setStatus: async () => {}, postComment: async (_u, key, id, body) => { sent.push({ key, id, body }) } },
    decrypt: (b) => `dec:${b}`,
    pollTargets: async () => [],
    pollResult: async () => {},
    ingest: async () => 'applied',
    claim: async () => [{ id: 'o1', action: 'comment:11111111-1111-1111-1111-111111111111', qssOrderId: '55', baseUrl: 'https://qss.example.com', apiKeyEnc: 'k', payload: { body: ' Ya llegué ', author: 'Luis Gómez' } }],
    outboxResult: async (id, error) => { results.push({ id, error }) },
    ...over,
  })
  it('publica el comentario en la orden con el autor al inicio y lo marca enviado', async () => {
    const { processOutbox } = await import('../api/_lib/qss')
    const sent: unknown[] = []
    const results: unknown[] = []
    expect(await processOutbox(base({}, sent, results))).toEqual({ sent: 1, failed: 0 })
    expect(sent).toEqual([{ key: 'dec:k', id: '55', body: '[QSS Communication · Luis Gómez] Ya llegué' }])
    expect(results).toEqual([{ id: 'o1', error: null }])
  })
  it('si QSS rechaza el comentario, queda para reintentar con el motivo', async () => {
    const { processOutbox } = await import('../api/_lib/qss')
    const results: any[] = []
    const d = base({}, [], results)
    d.client = { listOrders: async () => [], setStatus: async () => {}, postComment: async () => { throw new Error('QSS respondió HTTP 500.') } }
    expect(await processOutbox(d)).toEqual({ sent: 0, failed: 1 })
    expect(results[0]).toEqual({ id: 'o1', error: 'QSS respondió HTTP 500.' })
  })
})
