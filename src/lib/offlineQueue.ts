/**
 * Cola de acciones de campo para trabajar sin señal. Cada acción se guarda en el teléfono (IndexedDB) y se
 * reenvía en orden cuando vuelve la conexión. Las acciones son repetibles sin riesgo en el servidor.
 */
import type { WorkRequest } from './types'

export type QueueKind = 'check_in' | 'check_out' | 'evidence' | 'report'

export interface EvidenceData { path: string; name: string; mime: string; size: number; caption: string; bytes: ArrayBuffer }
export interface ReportData { summary: string; checklist: boolean[]; signer: string; signature: string; clientId: string }

export interface QueueItem {
  id: string
  seq: number
  userId: string
  workId: string
  tenantId: string
  companyId: string
  kind: QueueKind
  /** Hora real en que la persona hizo la acción (el servidor la acota). */
  at: string
  pos: { lat: number; lng: number } | null
  state: 'pending' | 'failed'
  error: string | null
  evidence?: EvidenceData
  report?: ReportData
}

export interface QueueStore {
  all(): Promise<QueueItem[]>
  put(item: QueueItem): Promise<void>
  remove(id: string): Promise<void>
}

export function memoryStore(): QueueStore {
  const m = new Map<string, QueueItem>()
  return {
    all: async () => [...m.values()].map((x) => structuredClone(x)),
    put: async (i) => void m.set(i.id, structuredClone(i)),
    remove: async (id) => void m.delete(id),
  }
}

export function idbStore(dbName = 'qss-comm'): QueueStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(dbName, 1)
      req.onupgradeneeded = () => req.result.createObjectStore('queue', { keyPath: 'id' })
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  const run = async <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open()
    try {
      return await new Promise<T>((resolve, reject) => {
        const tx = db.transaction('queue', mode)
        const r = fn(tx.objectStore('queue'))
        tx.oncomplete = () => resolve(r.result)
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      })
    } finally {
      db.close()
    }
  }
  return {
    all: () => run<QueueItem[]>('readonly', (s) => s.getAll()),
    put: async (i) => void (await run('readwrite', (s) => s.put(i))),
    remove: async (id) => void (await run('readwrite', (s) => s.delete(id))),
  }
}

export const defaultStore = (): QueueStore => (typeof indexedDB !== 'undefined' ? idbStore() : memoryStore())

/** ¿El fallo es de red (sin señal) y no una respuesta del servidor? */
export function isNetworkError(e: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const msg = e instanceof Error ? e.message : String(e)
  return /failed to fetch|networkerror|network request failed|load failed|fetch failed|network error|timeout|timed out/i.test(msg)
}

let counter = 0
const nextSeq = () => Date.now() * 1000 + (counter = (counter + 1) % 1000)

export type Executor = (item: QueueItem) => Promise<void>

export class WorkQueue {
  private listeners = new Set<() => void>()
  private flushing = new Map<string, Promise<'done' | 'offline'>>()

  constructor(private store: QueueStore, private execute: Executor) {}

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  private emit() {
    this.listeners.forEach((f) => f())
  }

  async list(userId: string): Promise<QueueItem[]> {
    return (await this.store.all()).filter((i) => i.userId === userId).sort((a, b) => a.seq - b.seq)
  }

  async enqueue(input: Omit<QueueItem, 'id' | 'seq' | 'state' | 'error'>): Promise<QueueItem> {
    const item: QueueItem = { ...input, id: crypto.randomUUID(), seq: nextSeq(), state: 'pending', error: null }
    await this.store.put(item)
    this.emit()
    return item
  }

  async retry(id: string, userId?: string): Promise<void> {
    const item = (await this.store.all()).find((i) => i.id === id)
    if (item && (!userId || item.userId === userId)) await this.store.put({ ...item, state: 'pending', error: null })
    this.emit()
  }

  async discard(id: string, userId?: string): Promise<void> {
    if (userId) {
      const item = (await this.store.all()).find((i) => i.id === id)
      if (!item || item.userId !== userId) return
    }
    await this.store.remove(id)
    this.emit()
  }

  async clearUser(userId?: string): Promise<void> {
    const all = await this.store.all()
    for (const item of all) {
      if (!userId || item.userId === userId) await this.store.remove(item.id)
    }
    this.emit()
  }

  /** Envía lo pendiente en orden. Un rechazo del servidor detiene solo ese trabajo; la falta de señal detiene todo. */
  flush(userId: string): Promise<'done' | 'offline'> {
    const active = this.flushing.get(userId)
    if (active) return active
    const run = (async () => {
      const blocked = new Set<string>()
      try {
        for (const item of await this.list(userId)) {
          if (item.state === 'failed') blocked.add(item.workId)
          if (item.state !== 'pending' || blocked.has(item.workId)) continue
          try {
            await this.execute(item)
            await this.store.remove(item.id)
          } catch (e) {
            if (isNetworkError(e)) return 'offline' as const
            blocked.add(item.workId)
            await this.store.put({ ...item, state: 'failed', error: e instanceof Error ? e.message : 'Error' })
          } finally {
            this.emit()
          }
        }
        return 'done' as const
      } finally {
        this.flushing.delete(userId)
      }
    })()
    this.flushing.set(userId, run)
    return run
  }
}

/** Muestra el trabajo como quedará cuando se sincronice, para poder seguir al siguiente paso sin señal. */
export function applyPending(work: WorkRequest, items: QueueItem[]): { work: WorkRequest; pending: QueueItem[]; failed: QueueItem[] } {
  const mine = items.filter((i) => i.workId === work.id)
  const pending = mine.filter((i) => i.state === 'pending')
  let w = work
  for (const i of pending) {
    if (i.kind === 'check_in' && w.status === 'assigned') w = { ...w, status: 'in_progress', check_in_at: i.at }
    else if (i.kind === 'check_out' && w.status === 'in_progress') w = { ...w, check_out_at: i.at }
    else if (i.kind === 'report') w = { ...w, status: 'submitted' }
  }
  return { work: w, pending, failed: mine.filter((i) => i.state === 'failed') }
}
