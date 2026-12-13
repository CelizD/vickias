/** Envío de notificaciones push. Sin red ni SDK: las dependencias se inyectan y se prueban. */

export interface PushRow {
  notification_id: string
  title: string
  target: string
  sub_id: string | null
  endpoint: string | null
  p256dh: string | null
  auth: string | null
}

// Mismo criterio que la base de datos: el servidor solo envía a los servicios de push de los navegadores.
const ENDPOINT = /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)\/[^\s]+$/

export const isAllowedPushEndpoint = (e: unknown): e is string => typeof e === 'string' && e.length <= 1000 && ENDPOINT.test(e)

const TARGETS = new Set(['messages', 'announcements', 'documents', 'work'])

/** Contenido mínimo: el texto pasa por el servicio de push del navegador, así que no se envía el cuerpo del aviso. */
export function buildPayload(row: Pick<PushRow, 'title' | 'target' | 'notification_id'>): string {
  const target = TARGETS.has(row.target) ? row.target : 'work'
  return JSON.stringify({ title: row.title.slice(0, 120), url: `/?open=${target}`, tag: row.notification_id })
}

export interface PushDeps {
  claim(limit: number): Promise<PushRow[]>
  send(sub: { endpoint: string; p256dh: string; auth: string }, payload: string): Promise<void>
  result(notificationId: string, delivered: number): Promise<void>
  drop(subId: string): Promise<void>
}

export async function processPush(deps: PushDeps, limit = 50): Promise<{ notifications: number; delivered: number; dropped: number; failed: number }> {
  const byNotification = new Map<string, PushRow[]>()
  for (const r of await deps.claim(limit)) byNotification.set(r.notification_id, [...(byNotification.get(r.notification_id) ?? []), r])
  let delivered = 0, dropped = 0, failed = 0
  for (const [id, rows] of byNotification) {
    const payload = buildPayload(rows[0])
    let ok = 0
    for (const r of rows) {
      if (!r.sub_id || !r.endpoint || !r.p256dh || !r.auth || !isAllowedPushEndpoint(r.endpoint)) continue
      try {
        await deps.send({ endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }, payload)
        ok += 1
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode
        // 404/410: el navegador ya no existe o se dio de baja; se elimina para no insistir.
        if (status === 404 || status === 410) {
          await deps.drop(r.sub_id)
          dropped += 1
        } else failed += 1
      }
    }
    await deps.result(id, ok)
    delivered += ok
  }
  return { notifications: byNotification.size, delivered, dropped, failed }
}
