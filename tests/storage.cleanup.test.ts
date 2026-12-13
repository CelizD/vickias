import { describe, expect, it, vi } from 'vitest'
import { purgeOrphanFiles } from '../api/_lib/storageCleanup'

const fake = (rows: unknown, rpcError: string | null = null, failBucket = '') => {
  const remove = vi.fn(async (names: string[]) => ({ data: names, error: null }))
  const from = vi.fn((b: string) => ({ remove: (n: string[]) => (b === failBucket ? Promise.resolve({ data: null, error: { message: 'boom' } }) : remove(n)) }))
  const rpc = vi.fn(async () => ({ data: rows, error: rpcError ? { message: rpcError } : null }))
  return { admin: { rpc, storage: { from } } as any, rpc, from, remove }
}

describe('limpieza de archivos huérfanos', () => {
  it('pide la lista a la base de datos y borra por cubeta', async () => {
    const f = fake([{ bucket_id: 'documents', name: 'a' }, { bucket_id: 'documents', name: 'b' }, { bucket_id: 'evidence', name: 'c' }])
    const r = await purgeOrphanFiles(f.admin)
    expect(f.rpc).toHaveBeenCalledWith('orphan_storage_objects', { p_min_age: '3 days', p_limit: 200 })
    expect(f.from.mock.calls.map((c) => c[0])).toEqual(['documents', 'evidence'])
    expect(f.remove.mock.calls.map((c) => c[0])).toEqual([['a', 'b'], ['c']])
    expect(r).toEqual({ found: 3, removed: 3, failed: 0 })
  })
  it('sin huérfanos no borra nada', async () => {
    const f = fake([])
    expect(await purgeOrphanFiles(f.admin)).toEqual({ found: 0, removed: 0, failed: 0 })
    expect(f.from).not.toHaveBeenCalled()
    expect(await purgeOrphanFiles(fake(null).admin)).toEqual({ found: 0, removed: 0, failed: 0 })
  })
  it('si falla una cubeta cuenta los fallidos y sigue con las demás', async () => {
    const f = fake([{ bucket_id: 'documents', name: 'a' }, { bucket_id: 'evidence', name: 'c' }], null, 'documents')
    expect(await purgeOrphanFiles(f.admin)).toEqual({ found: 2, removed: 1, failed: 1 })
  })
  it('si la base de datos falla, lanza el error y no borra', async () => {
    const f = fake(null, 'no existe la función')
    await expect(purgeOrphanFiles(f.admin)).rejects.toThrow(/no existe/)
    expect(f.from).not.toHaveBeenCalled()
  })
  it('respeta el límite indicado', async () => {
    const f = fake([])
    await purgeOrphanFiles(f.admin, 50)
    expect(f.rpc).toHaveBeenCalledWith('orphan_storage_objects', { p_min_age: '3 days', p_limit: 50 })
  })
})
