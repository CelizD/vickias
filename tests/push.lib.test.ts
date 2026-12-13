import { describe, expect, it } from 'vitest'
import { buildPayload, isAllowedPushEndpoint, processPush, type PushDeps, type PushRow } from '../api/_lib/push'

const row = (o: Partial<PushRow> = {}): PushRow => ({ notification_id: 'n1', title: 'Trabajo asignado: Bomba', target: 'work', sub_id: 's1', endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: 'k', auth: 'a', ...o })

describe('destinos permitidos', () => {
  it('solo los servicios de push de los navegadores', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://web.push.apple.com/x', 'https://wns2-par02p.notify.windows.com/w/?token=x']) expect(isAllowedPushEndpoint(ok), ok).toBe(true)
    for (const bad of ['http://fcm.googleapis.com/x', 'https://169.254.169.254/x', 'https://fcm.googleapis.com.evil.com/x', 'https://evil.com/fcm.googleapis.com/', 'https://u@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8080/x', '', null, 5]) expect(isAllowedPushEndpoint(bad as unknown), String(bad)).toBe(false)
  })
})

describe('contenido', () => {
  it('lleva solo título, destino fijo y etiqueta; nunca el cuerpo', () => {
    const p = JSON.parse(buildPayload({ title: 'x'.repeat(500), target: 'messages', notification_id: 'n9' }))
    expect(p).toEqual({ title: 'x'.repeat(120), url: '/?open=messages', tag: 'n9' })
  })
  it('un destino desconocido no se convierte en URL arbitraria', () => {
    expect(JSON.parse(buildPayload({ title: 't', target: 'https://evil.com', notification_id: 'n' })).url).toBe('/?open=work')
    expect(JSON.parse(buildPayload({ title: 't', target: '../x', notification_id: 'n' })).url).toBe('/?open=work')
  })
})

describe('envío', () => {
  const mk = (rows: PushRow[], send: PushDeps['send']) => {
    const log = { results: [] as Array<[string, number]>, dropped: [] as string[], sent: [] as string[] }
    const deps: PushDeps = {
      claim: async () => rows,
      send: async (s, p) => { log.sent.push(s.endpoint); await send(s, p) },
      result: async (id, n) => void log.results.push([id, n]),
      drop: async (id) => void log.dropped.push(id),
    }
    return { deps, log }
  }
  it('entrega a todos los dispositivos de la persona y reporta una sola vez', async () => {
    const { deps, log } = mk([row(), row({ sub_id: 's2', endpoint: 'https://fcm.googleapis.com/fcm/send/def' })], async () => undefined)
    expect(await processPush(deps)).toMatchObject({ notifications: 1, delivered: 2 })
    expect(log.results).toEqual([['n1', 2]])
  })
  it('elimina suscripciones caducadas (404/410) y marca fallidos los demás errores', async () => {
    const { deps, log } = mk([row({ sub_id: 'gone', endpoint: 'https://fcm.googleapis.com/fcm/send/1' }), row({ sub_id: 'bad', endpoint: 'https://fcm.googleapis.com/fcm/send/2' })], async (s) => {
      throw Object.assign(new Error('x'), { statusCode: s.endpoint.endsWith('/1') ? 410 : 500 })
    })
    expect(await processPush(deps)).toMatchObject({ delivered: 0, dropped: 1, failed: 1 })
    expect(log.dropped).toEqual(['gone'])
    expect(log.results).toEqual([['n1', 0]])
  })
  it('sin dispositivos o con un destino no permitido no se envía nada', async () => {
    const { deps, log } = mk([row({ sub_id: null, endpoint: null, p256dh: null, auth: null }), row({ notification_id: 'n2', endpoint: 'https://169.254.169.254/x' })], async () => undefined)
    await processPush(deps)
    expect(log.sent).toEqual([])
    expect(log.results).toEqual([['n1', 0], ['n2', 0]])
  })
})
