import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { WorkQueue, applyPending, idbStore, isNetworkError, memoryStore, type Executor, type QueueItem, type QueueStore } from '../src/lib/offlineQueue'
import type { WorkRequest } from '../src/lib/types'

const base = { userId: 'u1', workId: 'w1', tenantId: 't', companyId: 'c', at: '2026-12-13T10:00:00.000Z', pos: null }
const work = (o: Partial<WorkRequest> = {}): WorkRequest => ({
  id: 'w1', external_company_id: 'c', company_name: 'Acme', title: 'x', description: '', location: '', priority: 'normal', due_on: null, checklist: [], requires_evidence: true,
  external_ref: null, status: 'assigned', assigned_member_id: 'm', assignee_name: 'Yo', check_in_at: null, check_out_at: null, permit_kinds: [], created_at: '', ...o,
})

for (const [name, mk] of [['memoria', memoryStore], ['IndexedDB', () => idbStore(`test-${Math.random()}`)]] as Array<[string, () => QueueStore]>) {
  describe(`almacenamiento (${name})`, () => {
    it('guarda, lista y borra, incluyendo archivos', async () => {
      const s = mk()
      const bytes = new Uint8Array([1, 2, 3]).buffer
      const item: QueueItem = { ...base, id: 'a', seq: 1, kind: 'evidence', state: 'pending', error: null, evidence: { path: 'p', name: 'f.jpg', mime: 'image/jpeg', size: 3, caption: '', bytes } }
      await s.put(item)
      const [got] = await s.all()
      expect(got.id).toBe('a')
      expect(new Uint8Array(got.evidence!.bytes)).toEqual(new Uint8Array([1, 2, 3]))
      await s.put({ ...item, state: 'failed', error: 'x' })
      expect((await s.all())[0]).toMatchObject({ state: 'failed', error: 'x' })
      await s.remove('a')
      expect(await s.all()).toHaveLength(0)
    })
  })
}

describe('cola', () => {
  const mk = (execute: Executor) => new WorkQueue(memoryStore(), execute)

  it('envía en el orden en que se hicieron las acciones y vacía la cola', async () => {
    const order: string[] = []
    const q = mk(async (i) => void order.push(i.kind))
    await q.enqueue({ ...base, kind: 'check_in' })
    await q.enqueue({ ...base, kind: 'check_out' })
    await q.enqueue({ ...base, kind: 'report' })
    expect(await q.flush('u1')).toBe('done')
    expect(order).toEqual(['check_in', 'check_out', 'report'])
    expect(await q.list('u1')).toHaveLength(0)
  })

  it('sin señal se detiene y conserva todo para después', async () => {
    let online = false
    const q = mk(async () => { if (!online) throw new Error('TypeError: Failed to fetch') })
    await q.enqueue({ ...base, kind: 'check_in' })
    await q.enqueue({ ...base, workId: 'w2', kind: 'check_in' })
    expect(await q.flush('u1')).toBe('offline')
    expect(await q.list('u1')).toHaveLength(2)
    expect((await q.list('u1')).every((i) => i.state === 'pending')).toBe(true)
    online = true
    expect(await q.flush('u1')).toBe('done')
    expect(await q.list('u1')).toHaveLength(0)
  })

  it('un rechazo del servidor marca esa acción y frena solo las siguientes del mismo trabajo', async () => {
    const done: string[] = []
    const q = mk(async (i) => {
      if (i.workId === 'w1' && i.kind === 'check_in') throw new Error('No eres Apto')
      done.push(`${i.workId}:${i.kind}`)
    })
    await q.enqueue({ ...base, kind: 'check_in' })
    await q.enqueue({ ...base, kind: 'check_out' })
    await q.enqueue({ ...base, workId: 'w2', kind: 'check_in' })
    await q.flush('u1')
    expect(done).toEqual(['w2:check_in'])
    const left = await q.list('u1')
    expect(left.map((i) => [i.kind, i.state, i.error])).toEqual([['check_in', 'failed', 'No eres Apto'], ['check_out', 'pending', null]])
    // Mientras haya una acción rechazada, las siguientes de ese trabajo no se envían en otra pasada.
    await q.flush('u1')
    expect(done).toEqual(['w2:check_in'])
  })

  it('reintentar o descartar una acción rechazada destraba el resto', async () => {
    let reject = true
    const sent: string[] = []
    const q = mk(async (i) => { if (reject && i.kind === 'check_in') throw new Error('No eres Apto'); sent.push(i.kind) })
    const a = await q.enqueue({ ...base, kind: 'check_in' })
    await q.enqueue({ ...base, kind: 'check_out' })
    await q.flush('u1')
    reject = false
    await q.retry(a.id)
    await q.flush('u1')
    expect(sent).toEqual(['check_in', 'check_out'])
    const b = await q.enqueue({ ...base, kind: 'report' })
    reject = true
    await q.discard(b.id)
    expect(await q.list('u1')).toHaveLength(0)
  })

  it('cada persona ve y envía solo su propia cola (teléfono compartido)', async () => {
    const sent: string[] = []
    const q = mk(async (i) => void sent.push(i.userId))
    await q.enqueue({ ...base, kind: 'check_in' })
    await q.enqueue({ ...base, userId: 'u2', kind: 'check_in' })
    expect(await q.list('u1')).toHaveLength(1)
    await q.flush('u1')
    expect(sent).toEqual(['u1'])
    expect(await q.list('u2')).toHaveLength(1)
  })

  it('dos sincronizaciones a la vez no envían dos veces', async () => {
    let calls = 0
    const q = mk(async () => { calls += 1; await new Promise((r) => setTimeout(r, 10)) })
    await q.enqueue({ ...base, kind: 'check_in' })
    await Promise.all([q.flush('u1'), q.flush('u1'), q.flush('u1')])
    expect(calls).toBe(1)
  })

  it('avisa a quien escucha cuando cambia la cola', async () => {
    const q = mk(async () => undefined)
    let n = 0
    const off = q.subscribe(() => (n += 1))
    await q.enqueue({ ...base, kind: 'check_in' })
    await q.flush('u1')
    expect(n).toBeGreaterThanOrEqual(2)
    off()
    const before = n
    await q.enqueue({ ...base, kind: 'check_in' })
    expect(n).toBe(before)
  })
})

describe('vista previa de lo pendiente', () => {
  const item = (kind: QueueItem['kind'], o: Partial<QueueItem> = {}): QueueItem => ({ ...base, id: kind, seq: 1, kind, state: 'pending', error: null, ...o })
  it('permite seguir al siguiente paso sin señal', () => {
    let v = applyPending(work(), [item('check_in')])
    expect(v.work).toMatchObject({ status: 'in_progress', check_in_at: base.at, check_out_at: null })
    v = applyPending(work(), [item('check_in'), item('check_out', { at: '2026-12-13T11:00:00.000Z' })])
    expect(v.work.check_out_at).toBe('2026-12-13T11:00:00.000Z')
    v = applyPending(work(), [item('check_in'), item('check_out'), item('report')])
    expect(v.work.status).toBe('submitted')
  })
  it('ignora lo de otros trabajos, y separa las rechazadas', () => {
    const v = applyPending(work(), [item('check_in', { workId: 'otro' }), item('check_in', { state: 'failed', error: 'x' })])
    expect(v.work.status).toBe('assigned')
    expect(v.pending).toHaveLength(0)
    expect(v.failed).toHaveLength(1)
  })
  it('no avanza un estado que no corresponde', () => {
    expect(applyPending(work({ status: 'completed' }), [item('check_in')]).work.status).toBe('completed')
  })
})

describe('errores de red', () => {
  it('distingue falta de señal de un rechazo del servidor', () => {
    for (const m of ['TypeError: Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'Network request failed']) expect(isNetworkError(new Error(m)), m).toBe(true)
    for (const m of ['No eres Apto', 'Solicitud no encontrada', 'permission denied']) expect(isNetworkError(new Error(m)), m).toBe(false)
  })
})
