import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { bridgePoster, sendSupportRequest, signBridge, supportAction, syncSupportRequests, type SupportDeps, type SupportRequestRow } from '../api/_lib/support'

const ID = '11111111-1111-4111-8111-111111111111'
const row: SupportRequestRow = { id: ID, tenant_name: 'Empresa A', requester_name: 'Ana', requester_email: 'ana@a.mx', requester_role: 'Personal (admin)', module: 'otro', subject: 'Asunto', description: 'Detalle del problema', qss_folio: null }
const mk = (o: Partial<SupportDeps> = {}): SupportDeps & Record<string, any> => ({
  getUserId: vi.fn(async (jwt: string) => (jwt === 'bueno' ? 'u1' : null)),
  loadRequest: vi.fn(async (user: string, id: string) => (user === 'u1' && id === ID ? row : null)),
  markSent: vi.fn(async () => {}),
  markFailed: vi.fn(async () => {}),
  toSync: vi.fn(async () => [ID]),
  applySync: vi.fn(async () => {}),
  post: vi.fn(async () => ({ status: 201, json: { folio: 'TKT-0001', status: 'new' } })),
  ...o,
})
const auth = 'Bearer bueno'

describe('enviar reporte al soporte de QSS', () => {
  it('sin sesión o con sesión inválida → 401 y no toca nada', async () => {
    const d = mk()
    for (const h of [undefined, 'Bearer malo', 'Basic x', 'Bearer ']) expect((await sendSupportRequest(d, h, ID)).status).toBe(401)
    expect(d.loadRequest).not.toHaveBeenCalled(); expect(d.post).not.toHaveBeenCalled()
  })
  it('id inválido → 400; reporte ajeno o inexistente → 404 (sin enviar)', async () => {
    const d = mk()
    for (const bad of [undefined, 5, 'x', '../etc']) expect((await sendSupportRequest(d, auth, bad)).status).toBe(400)
    expect((await sendSupportRequest(d, auth, '22222222-2222-4222-8222-222222222222')).status).toBe(404)
    expect(d.post).not.toHaveBeenCalled()
  })
  it('envía los datos de la base (no del cliente) a QSS y guarda el folio', async () => {
    const d = mk()
    const r = await sendSupportRequest(d, auth, ID)
    expect(r).toEqual({ status: 200, body: { folio: 'TKT-0001' } })
    expect(d.post).toHaveBeenCalledWith('/support-tickets', { ref: ID, tenantName: 'Empresa A', requesterName: 'Ana', requesterEmail: 'ana@a.mx', requesterRole: 'Personal (admin)', module: 'otro', subject: 'Asunto', description: 'Detalle del problema' })
    expect(d.markSent).toHaveBeenCalledWith(ID, 'TKT-0001', 'new')
  })
  it('si ya tiene folio no lo vuelve a enviar', async () => {
    const d = mk({ loadRequest: vi.fn(async () => ({ ...row, qss_folio: 'TKT-0009' })) })
    expect(await sendSupportRequest(d, auth, ID)).toEqual({ status: 200, body: { folio: 'TKT-0009', already: true } })
    expect(d.post).not.toHaveBeenCalled()
  })
  it('puente sin configurar → 503 y el reporte queda guardado', async () => {
    const d = mk({ post: null })
    expect((await sendSupportRequest(d, auth, ID)).status).toBe(503)
    expect(d.markSent).not.toHaveBeenCalled()
  })
  it('si QSS falla (500, respuesta rara o error de red) → 502 y se cuenta el intento', async () => {
    for (const post of [vi.fn(async () => ({ status: 500, json: null })), vi.fn(async () => ({ status: 201, json: { nada: 1 } })), vi.fn(async () => { throw new Error('red') })]) {
      const d = mk({ post })
      expect((await sendSupportRequest(d, auth, ID)).status).toBe(502)
      expect(d.markFailed).toHaveBeenCalledWith(ID); expect(d.markSent).not.toHaveBeenCalled()
    }
  })
})

describe('traer respuestas del soporte', () => {
  const t = (o = {}) => ({ ref: ID, folio: 'TKT-0001', status: 'in_progress', messages: [{ author: 'you', body: 'hola', at: '2026-12-13T10:00:00Z' }, { author: 'staff', body: 'revisamos', at: '2026-12-13T11:00:00Z' }], ...o })
  it('exige sesión', async () => { expect((await syncSupportRequests(mk(), undefined)).status).toBe(401) })
  it('sin reportes abiertos no consulta a QSS', async () => {
    const d = mk({ toSync: vi.fn(async () => []) })
    expect(await syncSupportRequests(d, auth)).toEqual({ status: 200, body: { updated: 0 } })
    expect(d.post).not.toHaveBeenCalled()
  })
  it('consulta solo los reportes de la persona y aplica estado y mensajes', async () => {
    const d = mk({ post: vi.fn(async () => ({ status: 200, json: { tickets: [t()] } })) })
    expect(await syncSupportRequests(d, auth)).toEqual({ status: 200, body: { updated: 1 } })
    expect(d.post).toHaveBeenCalledWith('/support-tickets/lookup', { refs: [ID] })
    expect(d.applySync).toHaveBeenCalledWith(ID, 'in_progress', t().messages)
  })
  it('ignora tickets que no pidió (aunque QSS los devuelva) y mensajes con autor o forma inválidos', async () => {
    const d = mk({ post: vi.fn(async () => ({ status: 200, json: { tickets: [t({ ref: '99999999-9999-4999-8999-999999999999' }), t({ messages: [{ author: 'admin', body: 'x', at: 'y' }, { author: 'staff', body: 5, at: 'y' }, { author: 'staff', body: 'ok', at: 'z' }] })] } })) })
    expect(await syncSupportRequests(d, auth)).toEqual({ status: 200, body: { updated: 1 } })
    expect(d.applySync).toHaveBeenCalledTimes(1)
    expect(d.applySync).toHaveBeenCalledWith(ID, 'in_progress', [{ author: 'staff', body: 'ok', at: 'z' }])
  })
  it('recorta textos largos y lista a 100', async () => {
    const msgs = Array.from({ length: 150 }, () => ({ author: 'staff', body: 'x'.repeat(5000), at: 'z' }))
    const d = mk({ post: vi.fn(async () => ({ status: 200, json: { tickets: [t({ messages: msgs })] } })) })
    await syncSupportRequests(d, auth)
    const sent = (d.applySync as any).mock.calls[0][2]
    expect(sent).toHaveLength(100); expect(sent[0].body).toHaveLength(4000)
  })
  it('si QSS responde mal → 502 sin modificar nada', async () => {
    for (const post of [vi.fn(async () => ({ status: 500, json: null })), vi.fn(async () => ({ status: 200, json: { tickets: 'x' } })), vi.fn(async () => { throw new Error('red') })]) {
      const d = mk({ post })
      expect((await syncSupportRequests(d, auth)).status).toBe(502)
      expect(d.applySync).not.toHaveBeenCalled()
    }
  })
  it('sin puente configurado no falla: no actualiza nada', async () => {
    expect(await syncSupportRequests(mk({ post: null }), auth)).toEqual({ status: 200, body: { updated: 0 } })
  })
})

describe('firma y cliente del puente', () => {
  const secret = 's'.repeat(40)
  it('la firma es HMAC-SHA256 de "timestamp.cuerpo"', () => {
    const h = signBridge(secret, '{"a":1}', 1_700_000_000_000)
    expect(h['x-qssc-timestamp']).toBe('1700000000000')
    expect(h['x-qssc-signature']).toBe(createHmac('sha256', secret).update('1700000000000.{"a":1}').digest('hex'))
  })
  it('exige https, secreto largo y URL; manda cuerpo firmado sin seguir redirecciones', async () => {
    expect(bridgePoster(undefined, secret)).toBeNull()
    expect(bridgePoster('http://qss.example', secret)).toBeNull()
    expect(bridgePoster('https://qss.example', 'corto')).toBeNull()
    expect(bridgePoster('https://qss.example', undefined)).toBeNull()
    const f = vi.fn(async () => new Response(JSON.stringify({ ok: 1 }), { status: 200 }))
    const post = bridgePoster('https://qss.example/', secret, f as never)!
    expect(await post('/support-tickets', { a: 1 })).toEqual({ status: 200, json: { ok: 1 } })
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }]
    expect(url).toBe('https://qss.example/api/public/communication/support-tickets')
    expect(init.redirect).toBe('error')
    expect(init.body).toBe('{"a":1}')
    const ts = init.headers['x-qssc-timestamp']
    expect(init.headers['x-qssc-signature']).toBe(createHmac('sha256', secret).update(`${ts}.{"a":1}`).digest('hex'))
  })
})

describe('acción de la ruta /api/support/<acción>', () => {
  it('usa el parámetro de la ruta, o la dirección si no llega', () => {
    expect(supportAction({ action: 'send' }, '/api/support/send')).toBe('send')
    expect(supportAction({ action: ['sync'] }, undefined)).toBe('sync')
    expect(supportAction({}, '/api/support/send')).toBe('send')
    expect(supportAction({}, '/api/support/sync?x=1')).toBe('sync')
    expect(supportAction({}, '/api/support/sync/')).toBe('sync')
  })
  it('rechaza cualquier otra acción', () => {
    expect(supportAction({}, '/api/support/otra')).toBeNull()
    expect(supportAction({ action: 'borrar' }, '/api/support/send')).toBeNull()
    expect(supportAction({}, undefined)).toBeNull()
    expect(supportAction({}, '/api/support/')).toBeNull()
  })
})
