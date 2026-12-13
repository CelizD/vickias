import { useCallback, useEffect, useState } from 'react'
import * as api from './api'
import { WorkQueue, defaultStore, type QueueItem } from './offlineQueue'

let queue: WorkQueue | null = null

async function execute(i: QueueItem): Promise<void> {
  switch (i.kind) {
    case 'check_in':
      return api.workCheckIn(i.workId, i.pos, i.at)
    case 'check_out':
      return api.workCheckOut(i.workId, i.pos, i.at)
    case 'evidence': {
      const e = i.evidence!
      return api.sendEvidence({ requestId: i.workId, path: e.path, name: e.name, mime: e.mime, size: e.size, caption: e.caption, body: new Blob([e.bytes], { type: e.mime }) })
    }
    case 'report': {
      const r = i.report!
      return api.submitWorkReport({ requestId: i.workId, summary: r.summary, checklist: r.checklist, signer: r.signer, signature: r.signature, clientId: r.clientId })
    }
  }
}

/** Solo para pruebas: empieza con una cola vacía. */
export const resetQueueForTests = () => {
  queue = null
}

export const getQueue = () => (queue ??= new WorkQueue(defaultStore(), execute))

export type ActionInput = Omit<QueueItem, 'id' | 'seq' | 'state' | 'error'>

/**
 * Registra una acción de campo. Siempre se guarda primero en el dispositivo (no se pierde si se cierra la app a medias)
 * y luego se intenta enviar. Devuelve 'sent' si ya llegó al servidor o 'queued' si quedó para cuando haya señal.
 * Si el servidor la rechaza, lanza el motivo y no deja nada en la cola.
 */
export async function performAction(input: ActionInput): Promise<'sent' | 'queued'> {
  const q = getQueue()
  const item = await q.enqueue(input)
  for (let i = 0; i < 2; i++) {
    const r = await q.flush(input.userId)
    const now = (await q.list(input.userId)).find((x) => x.id === item.id)
    if (!now) return 'sent'
    if (now.state === 'failed') {
      await q.discard(now.id)
      throw new Error(now.error ?? 'No se pudo completar la acción.')
    }
    if (r === 'offline') return 'queued'
  }
  return 'queued'
}

export async function clearOfflineQueue(userId?: string): Promise<void> {
  await getQueue().clearUser(userId)
}

export function useOnline(): boolean {
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

/** Cola de la persona: se reenvía sola al volver la señal, al abrir la app y cada minuto mientras haya pendientes. */
export function useWorkQueue(userId: string | undefined) {
  const [items, setItems] = useState<QueueItem[]>([])
  const online = useOnline()
  const reload = useCallback(() => {
    if (!userId) {
      setItems([])
      return
    }
    void getQueue().list(userId).then(setItems).catch(() => undefined)
  }, [userId])
  const flush = useCallback(() => {
    if (userId) void getQueue().flush(userId).catch(() => undefined)
  }, [userId])

  useEffect(() => {
    reload()
    return getQueue().subscribe(reload)
  }, [reload])
  useEffect(() => {
    if (online) flush()
  }, [online, flush])
  const hasPending = items.some((i) => i.state === 'pending')
  useEffect(() => {
    if (!hasPending) return
    const t = setInterval(flush, 60_000)
    return () => clearInterval(t)
  }, [hasPending, flush])

  return {
    items,
    online,
    flush,
    retry: (id: string) => getQueue().retry(id).then(flush),
    discard: (id: string) => getQueue().discard(id),
  }
}
