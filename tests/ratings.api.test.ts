import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]>, result: {} as Record<string, { data: unknown; error: { message: string } | null }> }))
vi.mock('../src/lib/supabase', () => ({
  supabase: { rpc: async (n: string, a: unknown) => { h.calls.push([n, a]); return h.result[n] ?? { data: null, error: null } } },
}))
import { checkRating, listWorkRatings, ratingSummary, rateWork, unratedWork } from '../src/lib/api'

const ok = { quality: 4, punctuality: 5, safety: 3, comment: 'Bien' }
beforeEach(() => { h.calls.length = 0; h.result = {} })

describe('evaluaciones (api)', () => {
  it('valida 1 a 5 enteros y el comentario', () => {
    expect(checkRating(ok)).toBeNull()
    expect(checkRating({ ...ok, quality: 1, punctuality: 1, safety: 1 })).toBeNull()
    expect(checkRating({ ...ok, quality: 5, punctuality: 5, safety: 5 })).toBeNull()
    for (const bad of [0, 6, 2.5, -1, NaN]) {
      expect(checkRating({ ...ok, quality: bad })).toContain('1 a 5')
      expect(checkRating({ ...ok, punctuality: bad })).toContain('1 a 5')
      expect(checkRating({ ...ok, safety: bad })).toContain('1 a 5')
    }
    expect(checkRating({ ...ok, comment: 'x'.repeat(1000) })).toBeNull()
    expect(checkRating({ ...ok, comment: 'x'.repeat(1001) })).toContain('1000')
  })
  it('envía la evaluación con los nombres del servidor', async () => {
    await rateWork('w1', ok)
    expect(h.calls).toEqual([['rate_work', { p_request: 'w1', p_quality: 4, p_punctuality: 5, p_safety: 3, p_comment: 'Bien' }]])
  })
  it('no llama al servidor con datos inválidos; propaga errores', async () => {
    await expect(rateWork('w1', { ...ok, quality: 0 })).rejects.toThrow('1 a 5')
    expect(h.calls).toHaveLength(0)
    h.result.rate_work = { data: null, error: { message: 'Solo se evalúan trabajos completados' } }
    await expect(rateWork('w1', ok)).rejects.toThrow('completados')
  })
  it('convierte los promedios a número', async () => {
    h.result.rating_summary = { data: [{ company_id: 'c', company_name: 'Acme', ratings: 2, quality: '4.50', punctuality: '4.00', safety: '5.00', overall: '4.50' }], error: null }
    expect(await ratingSummary('t1')).toEqual([{ company_id: 'c', company_name: 'Acme', ratings: 2, quality: 4.5, punctuality: 4, safety: 5, overall: 4.5 }])
  })
  it('lista pendientes e historial (con y sin filtro de proveedor)', async () => {
    h.result.unrated_work = { data: [{ request_id: 'w' }], error: null }
    expect(await unratedWork('t1')).toHaveLength(1)
    expect(await listWorkRatings('t1')).toEqual([])
    await listWorkRatings('t1', 'c1')
    expect(h.calls.filter((c) => c[0] === 'list_work_ratings').map((c) => c[1])).toEqual([{ p_tenant: 't1', p_company: null }, { p_tenant: 't1', p_company: 'c1' }])
  })
})
