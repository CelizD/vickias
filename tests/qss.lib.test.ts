import { createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret, parseKey } from '../api/_lib/crypto'
import { QssClient, assertPublicHost, handleWebhook, isBlockedIp, normalizeOrders, pollConnections, processOutbox, validateBaseUrl, verifySignature, type SyncDeps } from '../api/_lib/qss'

// Misma fórmula que usa QSS al firmar: HMAC-SHA256 de "<t>.<cuerpo>" con el secreto whsec_.
const sign = (body: string, secret: string, t = Math.floor(Date.now() / 1000)) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`
const SECRET = 'whsec_' + 'a'.repeat(48)

describe('cifrado de secretos', () => {
  const key = parseKey(randomBytes(32).toString('hex'))!
  it('cifra y descifra; cada cifrado es distinto; no sale el texto plano', () => {
    const a = encryptSecret('qss_live_secreto', key)
    expect(a).not.toContain('qss_live_secreto')
    expect(a).not.toBe(encryptSecret('qss_live_secreto', key))
    expect(decryptSecret(a, key)).toBe('qss_live_secreto')
  })
  it('detecta manipulación y claves equivocadas', () => {
    const a = encryptSecret('x', key)
    const parts = a.split(':')
    parts[3] = Buffer.from('zzzz').toString('base64')
    expect(() => decryptSecret(parts.join(':'), key)).toThrow()
    expect(() => decryptSecret(a, parseKey(randomBytes(32).toString('hex'))!)).toThrow()
    expect(() => decryptSecret('basura', key)).toThrow()
  })
  it('exige una clave de 32 bytes', () => {
    expect(parseKey(undefined)).toBeNull()
    expect(parseKey('corta')).toBeNull()
    expect(parseKey(randomBytes(32).toString('base64'))).not.toBeNull()
  })
})

describe('firma del webhook', () => {
  const body = '{"id":"whd-1","event":"work_order.created"}'
  it('acepta una firma válida', () => expect(verifySignature(body, sign(body, SECRET), SECRET)).toBe(true))
  it('rechaza cuerpo alterado, secreto distinto o encabezado ausente/mal formado', () => {
    expect(verifySignature(body + ' ', sign(body, SECRET), SECRET)).toBe(false)
    expect(verifySignature(body, sign(body, SECRET), 'whsec_otro')).toBe(false)
    expect(verifySignature(body, undefined, SECRET)).toBe(false)
    expect(verifySignature(body, 't=abc,v1=xyz', SECRET)).toBe(false)
    expect(verifySignature(body, `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(63)}`, SECRET)).toBe(false)
  })
  it('rechaza firmas viejas o del futuro (anti-repetición, 5 min)', () => {
    const now = Math.floor(Date.now() / 1000)
    expect(verifySignature(body, sign(body, SECRET, now - 301), SECRET)).toBe(false)
    expect(verifySignature(body, sign(body, SECRET, now + 301), SECRET)).toBe(false)
    expect(verifySignature(body, sign(body, SECRET, now - 299), SECRET)).toBe(true)
  })
})

describe('dirección de QSS (anti-SSRF)', () => {
  it('acepta solo https público, sin rutas ni credenciales', () => {
    expect(validateBaseUrl('https://qss.miempresa.com')).toEqual({ ok: true, origin: 'https://qss.miempresa.com' })
    expect(validateBaseUrl('https://qss.miempresa.com/')).toMatchObject({ ok: true })
    for (const bad of [
      'http://qss.miempresa.com', 'https://localhost', 'https://127.0.0.1', 'https://10.0.0.5', 'https://192.168.1.1', 'https://169.254.169.254',
      'https://[::1]', 'https://servidor', 'https://a.local', 'https://x.internal', 'https://user:pw@qss.miempresa.com', 'https://qss.miempresa.com/api',
      'https://qss.miempresa.com?x=1', 'ftp://x.com', 'no es url', '', 5, null,
    ]) {
      expect(validateBaseUrl(bad as unknown).ok, String(bad)).toBe(false)
    }
  })
  it('bloquea rangos privados, mapeados IPv4 y no-IP', () => {
    for (const ip of ['10.1.1.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', 'abc']) {
      expect(isBlockedIp(ip), ip).toBe(true)
    }
    for (const ip of ['8.8.8.8', '172.32.0.1', '2606:4700:4700::1111']) expect(isBlockedIp(ip), ip).toBe(false)
  })
  it('un nombre que resuelve a una IP privada (rebinding) se rechaza', async () => {
    await expect(assertPublicHost('qss.evil.com', async () => ['10.0.0.1'])).rejects.toThrow(/pública/)
    await expect(assertPublicHost('qss.evil.com', async () => ['8.8.8.8', '127.0.0.1'])).rejects.toThrow(/pública/)
    await expect(assertPublicHost('qss.evil.com', async () => [])).rejects.toThrow()
    await expect(assertPublicHost('qss.ok.com', async () => ['8.8.8.8'])).resolves.toBeUndefined()
  })
})

describe('cliente de QSS', () => {
  const mk = (res: { ok?: boolean; status?: number; text?: string }, log: Array<{ url: string; init: any }> = []) =>
    new QssClient({
      resolve: async () => ['8.8.8.8'],
      fetch: async (url, init) => {
        log.push({ url, init })
        return { ok: res.ok ?? true, status: res.status ?? 200, text: async () => res.text ?? '[]' }
      },
    })
  it('lista OT con la clave en el encabezado, sin seguir redirecciones', async () => {
    const log: Array<{ url: string; init: any }> = []
    const orders = await mk({ text: JSON.stringify([{ id: 'wo-1', folio: 'OT-1', title: 'Bomba', status: 'approved', priority: 'high', equipmentCode: 'B1', equipmentName: 'Bomba', orderType: 'corrective' }, { sin: 'id' }]) }, log).listOrders('https://qss.x.com', 'qss_live_abc')
    expect(orders).toHaveLength(1)
    expect(orders[0]).toMatchObject({ orderId: 'wo-1', folio: 'OT-1', status: 'approved' })
    expect(log[0].url).toBe('https://qss.x.com/api/work-orders')
    expect(log[0].init.headers.Authorization).toBe('Bearer qss_live_abc')
    expect(log[0].init.redirect).toBe('error')
  })
  it('actualiza el estado con PUT y codifica el identificador', async () => {
    const log: Array<{ url: string; init: any }> = []
    await mk({ text: '{}' }, log).setStatus('https://qss.x.com', 'k', 'wo/1?x', 'completed')
    expect(log[0].url).toBe('https://qss.x.com/api/work-orders/wo%2F1%3Fx')
    expect(log[0].init).toMatchObject({ method: 'PUT', body: '{"status":"completed"}' })
  })
  it('mensajes claros para clave rechazada, error HTTP y respuesta que no es JSON', async () => {
    await expect(mk({ ok: false, status: 401 }).listOrders('https://qss.x.com', 'k')).rejects.toThrow(/rechazó la clave/)
    await expect(mk({ ok: false, status: 500 }).listOrders('https://qss.x.com', 'k')).rejects.toThrow(/HTTP 500/)
    await expect(mk({ text: '<html>' }).listOrders('https://qss.x.com', 'k')).rejects.toThrow(/no es JSON/)
  })
  it('no sale a direcciones privadas aunque se las den', async () => {
    const c = new QssClient({ resolve: async () => ['127.0.0.1'], fetch: async () => { throw new Error('no debió llamarse') } })
    await expect(c.listOrders('https://qss.x.com', 'k')).rejects.toThrow(/pública/)
    await expect(mk({}).listOrders('http://qss.x.com', 'k')).rejects.toThrow(/https/)
  })
  it('limita lo que acepta de QSS', () => {
    const many = Array.from({ length: 700 }, (_, i) => ({ id: `wo-${i}`, title: 'x'.repeat(1000) }))
    const r = normalizeOrders(many)
    expect(r).toHaveLength(500)
    expect(r[0].title.length).toBe(200)
    expect(normalizeOrders({ data: [{ id: 5 }] })[0].orderId).toBe('5')
    expect(normalizeOrders('basura')).toEqual([])
  })
})

describe('receptor del webhook', () => {
  const CONN = '11111111-1111-4111-8111-111111111111'
  const calls: unknown[][] = []
  const deps = (status = 'active') => ({
    findConnection: async (id: string) => (id === CONN ? { tenantId: 'T', secretEnc: 'enc', status } : null),
    decrypt: () => SECRET,
    ingest: async (...a: any[]) => (calls.push(a), 'applied'),
  })
  const body = JSON.stringify({ id: 'whd-9', event: 'work_order.created', data: { orderId: 'wo-9', folio: 'OT-9' } })
  const hdr = (b: string, extra: Record<string, string> = {}) => ({ 'x-qss-signature': sign(b, SECRET), 'x-qss-event': 'work_order.created', 'x-qss-delivery': 'whd-9', ...extra })

  it('acepta un evento firmado y lo entrega con su identificador', async () => {
    calls.length = 0
    const r = await handleWebhook(deps(), CONN, body, hdr(body))
    expect(r).toEqual({ status: 200, body: { outcome: 'applied' } })
    expect(calls[0]).toEqual(['T', 'whd-9', 'work_order.created', { orderId: 'wo-9', folio: 'OT-9' }])
  })
  it('sin firma válida responde 401 y no procesa nada', async () => {
    calls.length = 0
    expect((await handleWebhook(deps(), CONN, body, { ...hdr(body), 'x-qss-signature': sign(body, 'whsec_ajeno') })).status).toBe(401)
    expect((await handleWebhook(deps(), CONN, body, { 'x-qss-event': 'x' })).status).toBe(401)
    expect((await handleWebhook(deps(), CONN, body + 'x', hdr(body))).status).toBe(401)
    expect(calls).toHaveLength(0)
  })
  it('conexiones inexistentes o identificadores raros dan 404', async () => {
    expect((await handleWebhook(deps(), '22222222-2222-4222-8222-222222222222', body, hdr(body))).status).toBe(404)
    expect((await handleWebhook(deps(), "x'; drop", body, hdr(body))).status).toBe(404)
    expect((await handleWebhook(deps(), undefined, body, hdr(body))).status).toBe(404)
  })
  it('el evento de prueba responde bien sin guardar; en pausa no procesa', async () => {
    calls.length = 0
    const t = JSON.stringify({ id: 'w', event: 'webhook.test', data: {} })
    expect((await handleWebhook(deps(), CONN, t, hdr(t, { 'x-qss-event': 'webhook.test' }))).body).toEqual({ ok: true })
    expect((await handleWebhook(deps('paused'), CONN, body, hdr(body))).body).toEqual({ ignored: 'paused' })
    expect(calls).toHaveLength(0)
  })
  it('cuerpo firmado pero incompleto o roto da 400', async () => {
    const bad = '{"id":"x"}'
    expect((await handleWebhook(deps(), CONN, bad, { 'x-qss-signature': sign(bad, SECRET), 'x-qss-event': 'work_order.created' })).status).toBe(400)
    expect((await handleWebhook(deps(), CONN, 'no-json', { 'x-qss-signature': sign('no-json', SECRET) })).status).toBe(400)
  })
  it('un secreto que no se puede descifrar no deja pasar nada', async () => {
    const d = { ...deps(), decrypt: () => { throw new Error('mal') } }
    expect((await handleWebhook(d, CONN, body, hdr(body))).status).toBe(500)
  })
})

describe('sincronización', () => {
  const base = (over: Partial<SyncDeps> = {}) => {
    const log = { ingest: [] as string[], poll: [] as Array<[string, string | null]>, outbox: [] as Array<[string, string | null]>, status: [] as string[] }
    const deps: SyncDeps = {
      client: {
        listOrders: async (_u, k) => {
          if (k === 'bad') throw new Error('QSS rechazó la clave')
          return [{ orderId: 'a', folio: 'A', title: '', orderType: '', priority: '', status: 'completed', equipmentCode: '', equipmentName: '', completedAt: null }, { orderId: 'b', folio: 'B', title: '', orderType: '', priority: '', status: 'approved', equipmentCode: '', equipmentName: '', completedAt: null }]
        },
        setStatus: async (_u, k, id, s) => {
          if (k === 'bad') throw new Error('HTTP 500')
          log.status.push(`${id}:${s}`)
        },
      },
      decrypt: (b) => b,
      pollTargets: async () => [{ tenantId: 'T1', baseUrl: 'https://x.com', apiKeyEnc: 'ok' }, { tenantId: 'T2', baseUrl: 'https://y.com', apiKeyEnc: 'bad' }],
      pollResult: async (t, e) => void log.poll.push([t, e]),
      ingest: async (t, d) => (log.ingest.push(`${t}|${d}`), 'applied'),
      claim: async () => [
        { id: 'o1', action: 'start', qssOrderId: 'wo-1', baseUrl: 'https://x.com', apiKeyEnc: 'ok' },
        { id: 'o2', action: 'complete', qssOrderId: 'wo-2', baseUrl: 'https://x.com', apiKeyEnc: 'ok' },
        { id: 'o3', action: 'complete', qssOrderId: 'wo-3', baseUrl: 'https://y.com', apiKeyEnc: 'bad' },
      ],
      outboxResult: async (id, e) => void log.outbox.push([id, e]),
      ...over,
    }
    return { deps, log }
  }
  it('el barrido identifica cada entrega por orden + estado y una empresa con error no frena a las demás', async () => {
    const { deps, log } = base()
    const r = await pollConnections(deps)
    expect(r).toEqual({ polled: 1, failed: 1, applied: 2 })
    expect(log.ingest).toEqual(['T1|poll:a:completed', 'T1|poll:b:open'])
    expect(log.poll).toEqual([['T1', null], ['T2', 'QSS rechazó la clave']])
  })
  it('respeta el presupuesto de tiempo', async () => {
    let t = 0
    const { deps } = base({ now: () => (t += 30_000) })
    expect((await pollConnections(deps, undefined, 40_000)).polled).toBeLessThanOrEqual(1)
  })
  it('el envío manda "iniciar" y "completar" con el estado correcto y reporta fallos sin perder los demás', async () => {
    const { deps, log } = base()
    expect(await processOutbox(deps)).toEqual({ sent: 2, failed: 1 })
    expect(log.status).toEqual(['wo-1:in_progress', 'wo-2:completed'])
    expect(log.outbox).toEqual([['o1', null], ['o2', null], ['o3', 'HTTP 500']])
  })
})
