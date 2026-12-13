import { createHmac } from 'node:crypto'

/** Puente de soporte con QSS: envía el reporte firmado y trae de vuelta estado y respuestas públicas. */
export interface SupportRequestRow {
  id: string
  tenant_name: string
  requester_name: string
  requester_email: string
  requester_role: string
  module: string
  subject: string
  description: string
  qss_folio: string | null
}
export interface LookupItem {
  ref: string
  folio: string
  status: string
  messages: { author: 'staff' | 'you'; body: string; at: string }[]
}
export interface HandlerResult { status: number; body: Record<string, unknown> }

export interface SupportDeps {
  getUserId(jwt: string): Promise<string | null>
  loadRequest(userId: string, id: string): Promise<SupportRequestRow | null>
  markSent(id: string, folio: string, status: string): Promise<void>
  markFailed(id: string): Promise<void>
  toSync(userId: string): Promise<string[]>
  applySync(id: string, status: string, replies: LookupItem['messages']): Promise<void>
  /** POST firmado al soporte de QSS; null = puente sin configurar. */
  post: ((path: string, body: unknown) => Promise<{ status: number; json: unknown }>) | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function signBridge(secret: string, rawBody: string, now = Date.now()) {
  const ts = String(now)
  return { 'x-qssc-timestamp': ts, 'x-qssc-signature': createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex') }
}

/** Cliente HTTP firmado. La URL base sale solo de la configuración del servidor y debe ser https. */
export function bridgePoster(baseUrl: string | undefined, secret: string | undefined, fetcher: typeof fetch = fetch) {
  if (!baseUrl || !secret || secret.length < 32 || !/^https:\/\//.test(baseUrl)) return null
  const base = baseUrl.replace(/\/+$/, '')
  return async (path: string, body: unknown) => {
    const raw = JSON.stringify(body)
    const res = await fetcher(`${base}/api/public/communication${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...signBridge(secret, raw) },
      body: raw,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
}

const auth = async (deps: SupportDeps, header: string | undefined) => {
  const jwt = /^Bearer (.+)$/.exec(header ?? '')?.[1]
  return jwt ? deps.getUserId(jwt) : null
}

/** Envía (o reintenta) un reporte propio a QSS. Idempotente: QSS no duplica por `ref`. */
export async function sendSupportRequest(deps: SupportDeps, authHeader: string | undefined, id: unknown): Promise<HandlerResult> {
  const userId = await auth(deps, authHeader)
  if (!userId) return { status: 401, body: { error: 'No autorizado' } }
  if (typeof id !== 'string' || !UUID.test(id)) return { status: 400, body: { error: 'Reporte inválido' } }
  const row = await deps.loadRequest(userId, id)
  if (!row) return { status: 404, body: { error: 'Reporte no encontrado' } }
  if (row.qss_folio) return { status: 200, body: { folio: row.qss_folio, already: true } }
  if (!deps.post) return { status: 503, body: { error: 'El soporte aún no está conectado. Tu reporte quedó guardado.' } }
  try {
    const res = await deps.post('/support-tickets', {
      ref: row.id,
      tenantName: row.tenant_name,
      requesterName: row.requester_name,
      requesterEmail: row.requester_email,
      requesterRole: row.requester_role,
      module: row.module,
      subject: row.subject,
      description: row.description,
    })
    const j = res.json as { folio?: unknown; status?: unknown } | null
    if ((res.status === 200 || res.status === 201) && j && typeof j.folio === 'string') {
      await deps.markSent(row.id, j.folio, typeof j.status === 'string' ? j.status : 'new')
      return { status: 200, body: { folio: j.folio } }
    }
  } catch {
    /* se trata abajo como fallo de envío */
  }
  await deps.markFailed(row.id)
  return { status: 502, body: { error: 'No se pudo enviar al soporte. Tu reporte quedó guardado; reintenta en unos minutos.' } }
}

/** Trae estado y respuestas públicas de los reportes abiertos de la persona. */
export async function syncSupportRequests(deps: SupportDeps, authHeader: string | undefined): Promise<HandlerResult> {
  const userId = await auth(deps, authHeader)
  if (!userId) return { status: 401, body: { error: 'No autorizado' } }
  if (!deps.post) return { status: 200, body: { updated: 0 } }
  const ids = await deps.toSync(userId)
  if (ids.length === 0) return { status: 200, body: { updated: 0 } }
  try {
    const res = await deps.post('/support-tickets/lookup', { refs: ids })
    const items = (res.json as { tickets?: LookupItem[] } | null)?.tickets
    if (res.status !== 200 || !Array.isArray(items)) return { status: 502, body: { error: 'No se pudo consultar el soporte' } }
    let updated = 0
    for (const it of items) {
      // Solo se aplican respuestas de reportes que SÍ son de esta persona.
      if (!ids.includes(it.ref) || typeof it.status !== 'string' || !Array.isArray(it.messages)) continue
      const clean = it.messages
        .filter((m) => (m.author === 'staff' || m.author === 'you') && typeof m.body === 'string' && typeof m.at === 'string')
        .slice(0, 100)
        .map((m) => ({ author: m.author, body: m.body.slice(0, 4000), at: m.at }))
      await deps.applySync(it.ref, it.status, clean)
      updated++
    }
    return { status: 200, body: { updated } }
  } catch {
    return { status: 502, body: { error: 'No se pudo consultar el soporte' } }
  }
}

/** Acción pedida (`send` o `sync`): del parámetro de la ruta o, si no llega, del último tramo de la dirección. */
export function supportAction(query: Record<string, string | string[] | undefined>, url: string | undefined): 'send' | 'sync' | null {
  const q = Array.isArray(query.action) ? query.action[0] : query.action
  const fromUrl = (url ?? '').split('?')[0].replace(/\/+$/, '').split('/').pop()
  const a = q || fromUrl
  return a === 'send' || a === 'sync' ? a : null
}
