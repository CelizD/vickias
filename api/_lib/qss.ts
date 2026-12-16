import { createHmac, timingSafeEqual } from 'node:crypto'
import net from 'node:net'

// ---------------------------------------------------------------------------
// Firma de webhooks de QSS: X-QSS-Signature: t=<segundos>,v1=<hmac_sha256("t.cuerpo")>
// ---------------------------------------------------------------------------
export function verifySignature(rawBody: string, header: string | undefined, secret: string, nowMs = Date.now(), toleranceSec = 300): boolean {
  if (!header || !secret) return false
  const parts: Record<string, string> = {}
  for (const p of header.split(',')) {
    const i = p.indexOf('=')
    if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim()
  }
  const ts = Number(parts.t)
  const given = parts.v1
  if (!Number.isFinite(ts) || !given || !/^[0-9a-f]{64}$/i.test(given)) return false
  if (Math.abs(Math.floor(nowMs / 1000) - ts) > toleranceSec) return false
  const expected = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex')
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given.toLowerCase()))
}

// ---------------------------------------------------------------------------
// Protección contra SSRF: solo https hacia direcciones públicas.
// ---------------------------------------------------------------------------
function isBlockedIpv4(a: number, b: number, c: number): boolean {
  return (
    a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224
  )
}

function parseIpv6(ip: string): Uint8Array | null {
  let norm = ip.toLowerCase()
  const lastColon = norm.lastIndexOf(':')
  if (lastColon !== -1 && norm.slice(lastColon + 1).includes('.')) {
    const v4 = norm.slice(lastColon + 1).split('.').map(Number)
    if (v4.length !== 4 || v4.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null
    const hi = ((v4[0] << 8) | v4[1]).toString(16)
    const lo = ((v4[2] << 8) | v4[3]).toString(16)
    norm = `${norm.slice(0, lastColon)}:${hi}:${lo}`
  }
  const halves = norm.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - (left.length + right.length)
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 0)) return null
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right]
  if (groups.length !== 8) return null
  const out = new Uint8Array(16)
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null
    const val = parseInt(groups[i], 16)
    out[i * 2] = val >> 8
    out[i * 2 + 1] = val & 0xff
  }
  return out
}

const isZeroSlice = (b: Uint8Array, start: number, end: number): boolean => {
  for (let i = start; i < end; i++) if (b[i] !== 0) return false
  return true
}

export function isBlockedIp(ip: string): boolean {
  const v = net.isIP(ip)
  if (v === 4) {
    const [a, b, c] = ip.split('.').map(Number)
    return isBlockedIpv4(a, b, c)
  }
  if (v === 6) {
    const b = parseIpv6(ip)
    if (!b) return true
    // ::/128 (unspecified), ::1/128 (loopback), ::/96 (IPv4-compatible)
    if (isZeroSlice(b, 0, 12)) return true
    // ::ffff:0:0/96 (IPv4-mapped)
    if (isZeroSlice(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return isBlockedIpv4(b[12], b[13], b[14])
    // ::ffff:0:0:0/96 (IPv4-translated)
    if (isZeroSlice(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return true
    // 64:ff9b::/96 y 64:ff9b:1::/48 (NAT64)
    if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) {
      if (isZeroSlice(b, 4, 12) || (b[4] === 0x00 && b[5] === 0x01)) return true
    }
    // 100::/64 (discard)
    if (b[0] === 0x01 && b[1] === 0x00 && isZeroSlice(b, 2, 8)) return true
    // 2001::/32 (Teredo), 2001:2::/48 (benchmark), 2001:db8::/32 (documentación)
    if (b[0] === 0x20 && b[1] === 0x01) {
      if (b[2] === 0x00 && b[3] === 0x00) return true
      if (b[2] === 0x00 && b[3] === 0x02 && b[4] === 0x00 && b[5] === 0x00) return true
      if (b[2] === 0x0d && b[3] === 0xb8) return true
    }
    // 2002::/16 (6to4)
    if (b[0] === 0x20 && b[1] === 0x02) return true
    // fc00::/7 (ULA), fe80::/10 (link-local), fec0::/10 (site-local), ff00::/8 (multicast)
    return (b[0] & 0xfe) === 0xfc || (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) || (b[0] === 0xfe && (b[1] & 0xc0) === 0xc0) || b[0] === 0xff
  }
  return true // no es una IP válida
}

export function validateBaseUrl(input: unknown): { ok: true; origin: string } | { ok: false; error: string } {
  if (typeof input !== 'string' || input.length > 200) return { ok: false, error: 'Dirección de QSS inválida.' }
  let u: URL
  try {
    u = new URL(input.trim())
  } catch {
    return { ok: false, error: 'Dirección de QSS inválida.' }
  }
  if (u.protocol !== 'https:') return { ok: false, error: 'La dirección de QSS debe empezar con https://' }
  if (u.username || u.password) return { ok: false, error: 'La dirección no debe incluir usuario ni contraseña.' }
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return { ok: false, error: 'Usa solo el dominio de QSS, sin rutas (por ejemplo https://qss.miempresa.com).' }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || (net.isIP(host) && isBlockedIp(host))) {
    return { ok: false, error: 'Esa dirección no es pública.' }
  }
  if (!net.isIP(host) && !host.includes('.')) return { ok: false, error: 'Esa dirección no es pública.' }
  return { ok: true, origin: u.origin }
}

export type Resolver = (hostname: string) => Promise<string[]>

export async function assertPublicHost(hostname: string, resolve: Resolver): Promise<void> {
  const h = hostname.replace(/^\[|\]$/g, '')
  const addrs = net.isIP(h) ? [h] : await resolve(h)
  if (addrs.length === 0 || addrs.some(isBlockedIp)) throw new Error('La dirección de QSS no es pública.')
}

// ---------------------------------------------------------------------------
// Cliente mínimo de la API REST de QSS
// ---------------------------------------------------------------------------
export interface QssOrderRecord {
  orderId: string
  folio: string
  title: string
  orderType: string
  priority: string
  status: string
  equipmentCode: string
  equipmentName: string
  completedAt: string | null
}

export interface QssResponseLike {
  ok: boolean
  status: number
  text(): Promise<string>
  body?: ReadableStream<Uint8Array> | null
}

export interface QssClientDeps {
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body?: string; redirect: 'error'; signal: AbortSignal }) => Promise<QssResponseLike>
  resolve: Resolver
  timeoutMs?: number
}

const MAX_BODY = 2_000_000
const str = (v: unknown, max: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '')

async function readBoundedText(res: QssResponseLike, maxBytes: number): Promise<string> {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        total += value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new Error('QSS devolvió una respuesta demasiado grande.')
        }
        chunks.push(value)
      }
    } finally {
      reader.releaseLock()
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  const text = await res.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('QSS devolvió una respuesta demasiado grande.')
  return text
}

export function normalizeOrders(payload: unknown, limit = 500): QssOrderRecord[] {
  const arr = Array.isArray(payload) ? payload : Array.isArray((payload as any)?.items) ? (payload as any).items : Array.isArray((payload as any)?.data) ? (payload as any).data : []
  const out: QssOrderRecord[] = []
  for (const o of arr as Array<Record<string, unknown>>) {
    const id = str(o?.id, 120)
    if (!id) continue
    out.push({
      orderId: id, folio: str(o.folio, 60), title: str(o.title, 200), orderType: str(o.orderType, 40), priority: str(o.priority, 40),
      status: str(o.status, 40), equipmentCode: str(o.equipmentCode, 60), equipmentName: str(o.equipmentName, 200),
      completedAt: typeof o.completedAt === 'string' ? o.completedAt : null,
    })
    if (out.length >= limit) break
  }
  return out
}

export class QssClient {
  constructor(private deps: QssClientDeps) {}

  private async call(baseUrl: string, apiKey: string, method: string, path: string, body?: unknown): Promise<unknown> {
    const v = validateBaseUrl(baseUrl)
    if (!v.ok) throw new Error(v.error)
    await assertPublicHost(new URL(v.origin).hostname, this.deps.resolve)
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), this.deps.timeoutMs ?? 10_000)
    try {
      const res = await this.deps.fetch(`${v.origin}${path}`, {
        method,
        headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json', 'User-Agent': 'QSS-Communication/1.0', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: ctl.signal,
      })
      if (res.status === 401 || res.status === 403) throw new Error(`QSS rechazó la clave (HTTP ${res.status}). Revisa que sea válida y tenga el permiso necesario.`)
      if (!res.ok) throw new Error(`QSS respondió HTTP ${res.status}.`)
      const text = await readBoundedText(res, MAX_BODY)
      try {
        return text ? JSON.parse(text) : null
      } catch {
        throw new Error('QSS devolvió una respuesta que no es JSON.')
      }
    } finally {
      clearTimeout(timer)
    }
  }

  async listOrders(baseUrl: string, apiKey: string): Promise<QssOrderRecord[]> {
    return normalizeOrders(await this.call(baseUrl, apiKey, 'GET', '/api/work-orders'))
  }

  async setStatus(baseUrl: string, apiKey: string, orderId: string, status: 'in_progress' | 'completed'): Promise<void> {
    await this.call(baseUrl, apiKey, 'PUT', `/api/work-orders/${encodeURIComponent(orderId)}`, { status })
  }

  /** Publica un comentario en una orden de QSS (queda a nombre de la API Key, con el autor en el texto). */
  async postComment(baseUrl: string, apiKey: string, orderId: string, body: string, photoDataUrl?: string): Promise<void> {
    await this.call(baseUrl, apiKey, 'POST', '/api/comments', { entityType: 'work_order', entityId: orderId, body, ...(photoDataUrl ? { photoDataUrl } : {}) })
  }

  /** Envía a QSS la foto de proveedores para su directorio. */
  async syncProviders(baseUrl: string, apiKey: string, providers: unknown[]): Promise<void> {
    await this.call(baseUrl, apiKey, 'PUT', '/api/external-providers/sync', { providers })
  }

  async updateExternalOffer(
    baseUrl: string,
    apiKey: string,
    orderId: string,
    patch: {
      externalContractorName?: string | null
      externalOfferStatus: 'pending' | 'accepted' | 'declined'
      externalDeclineReason?: string | null
    },
  ): Promise<void> {
    await this.call(baseUrl, apiKey, 'PUT', `/api/work-orders/${encodeURIComponent(orderId)}`, patch)
  }
}

// ---------------------------------------------------------------------------
// Casos de uso (con dependencias inyectadas)
// ---------------------------------------------------------------------------
export interface Result {
  status: number
  body: Record<string, unknown>
}

export interface WebhookDeps {
  findConnection(id: string): Promise<{ tenantId: string; secretEnc: string; status: string } | null>
  decrypt(blob: string): string
  ingest(tenantId: string, delivery: string, event: string, data: Record<string, unknown>): Promise<string>
  nowMs?: number
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function handleWebhook(deps: WebhookDeps, connectionId: unknown, rawBody: string, headers: Record<string, string | undefined>): Promise<Result> {
  if (typeof connectionId !== 'string' || !UUID.test(connectionId)) return { status: 404, body: { error: 'No encontrado' } }
  const conn = await deps.findConnection(connectionId)
  if (!conn) return { status: 404, body: { error: 'No encontrado' } }
  let secret: string
  try {
    secret = deps.decrypt(conn.secretEnc)
  } catch {
    return { status: 500, body: { error: 'Conexión mal configurada' } }
  }
  // La firma se verifica ANTES de interpretar el cuerpo.
  if (!verifySignature(rawBody, headers['x-qss-signature'], secret, deps.nowMs)) return { status: 401, body: { error: 'Firma inválida' } }
  if (conn.status === 'paused') return { status: 200, body: { ignored: 'paused' } }
  let payload: any
  try {
    payload = JSON.parse(rawBody)
  } catch {
    return { status: 400, body: { error: 'JSON inválido' } }
  }
  // Prioriza los campos del cuerpo (protegidos por HMAC) sobre cabeceras HTTP sin firmar.
  const bodyEvent = str(payload?.event, 60)
  const headerEvent = str(headers['x-qss-event'], 60)
  if (bodyEvent && headerEvent && bodyEvent !== headerEvent) return { status: 400, body: { error: 'Cabecera inconsistente con el cuerpo' } }
  const event = bodyEvent || headerEvent
  if (event === 'webhook.test') return { status: 200, body: { ok: true } }
  const bodyDelivery = str(payload?.id, 200)
  const headerDelivery = str(headers['x-qss-delivery'], 200)
  if (bodyDelivery && headerDelivery && bodyDelivery !== headerDelivery) return { status: 400, body: { error: 'Cabecera inconsistente con el cuerpo' } }
  const delivery = bodyDelivery || headerDelivery
  const data = payload?.data
  if (!delivery || !data || typeof data !== 'object') return { status: 400, body: { error: 'Evento incompleto' } }
  const outcome = await deps.ingest(conn.tenantId, delivery, event, data as Record<string, unknown>)
  return { status: 200, body: { outcome } }
}

export type OutboxAction = 'offered' | 'accepted' | 'declined' | 'start' | 'complete' | `comment:${string}` | `evidence:${string}`

const isCommentAction = (a: OutboxAction): a is `comment:${string}` => a.startsWith('comment:')
const isEvidenceAction = (a: OutboxAction): a is `evidence:${string}` => a.startsWith('evidence:')

/** QSS recibe la foto en base64 (≈2.5 MB como máximo): solo van JPG/PNG de hasta este tamaño. */
export const MAX_EVIDENCE_PHOTO_BYTES = 1_800_000
const PHOTO_MIMES = new Set(['image/jpeg', 'image/png'])

export interface SyncDeps {
  client: Pick<QssClient, 'listOrders' | 'setStatus'> & Partial<Pick<QssClient, 'updateExternalOffer' | 'syncProviders' | 'postComment'>>
  /** Foto de proveedores de la empresa (opcional: sin ella no se sincroniza el directorio). */
  providerSnapshot?(tenantId: string): Promise<unknown[]>
  /** Descarga una evidencia del almacén (null si ya no existe). */
  downloadEvidence?(path: string): Promise<Uint8Array | null>
  decrypt(blob: string): string
  pollTargets(tenantId?: string): Promise<Array<{ tenantId: string; baseUrl: string; apiKeyEnc: string }>>
  pollResult(tenantId: string, error: string | null): Promise<void>
  ingest(tenantId: string, delivery: string, event: string, data: Record<string, unknown>): Promise<string>
  claim(limit: number, tenantId?: string): Promise<Array<{ id: string; action: OutboxAction; qssOrderId: string; baseUrl: string; apiKeyEnc: string; payload?: Record<string, unknown> }>>
  outboxResult(id: string, error: string | null): Promise<void>
  now?: () => number
}

const norm = (s: string) => (s === 'completed' ? 'completed' : s === 'cancelled' || s === 'rejected' ? 'closed' : 'open')

/** Barrido de respaldo: por si un webhook se perdió. Idempotente (la entrega se identifica por orden + estado). */
export async function pollConnections(deps: SyncDeps, tenantId?: string, budgetMs = 40_000): Promise<{ polled: number; failed: number; applied: number }> {
  const start = (deps.now ?? Date.now)()
  let polled = 0, failed = 0, applied = 0
  for (const t of await deps.pollTargets(tenantId)) {
    if ((deps.now ?? Date.now)() - start > budgetMs) break
    try {
      const orders = await deps.client.listOrders(t.baseUrl, deps.decrypt(t.apiKeyEnc))
      for (const o of orders) {
        const out = await deps.ingest(t.tenantId, `poll:${o.orderId}:${norm(o.status)}`, 'work_order.sync', { ...o })
        if (out === 'applied') applied += 1
      }
      await deps.pollResult(t.tenantId, null)
      polled += 1
    } catch (e) {
      failed += 1
      await deps.pollResult(t.tenantId, e instanceof Error ? e.message : 'Error desconocido')
    }
  }
  return { polled, failed, applied }
}

/** Envía a QSS los cambios pendientes (oferta, aceptación/rechazo, iniciar y completar). Los fallos se reintentan hasta 5 veces. */
export async function processOutbox(deps: SyncDeps, limit = 20, tenantId?: string): Promise<{ sent: number; failed: number }> {
  let sent = 0, failed = 0
  for (const item of await deps.claim(limit, tenantId)) {
    try {
      const apiKey = deps.decrypt(item.apiKeyEnc)
      if (isCommentAction(item.action)) {
        if (!deps.client.postComment) throw new Error('Cliente de QSS sin soporte de comentarios.')
        const text = typeof item.payload?.body === 'string' ? item.payload.body.trim() : ''
        const author = typeof item.payload?.author === 'string' && item.payload.author.trim() ? item.payload.author.trim() : 'Usuario'
        if (text) await deps.client.postComment(item.baseUrl, apiKey, item.qssOrderId, `[QSS Communication · ${author.slice(0, 80)}] ${text}`.slice(0, 2000))
      } else if (isEvidenceAction(item.action)) {
        if (!deps.client.postComment) throw new Error('Cliente de QSS sin soporte de comentarios.')
        const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '')
        const author = str(item.payload?.author, 80) || 'Usuario'
        const name = str(item.payload?.name, 200) || 'archivo'
        const mime = str(item.payload?.mime, 80)
        const caption = str(item.payload?.caption, 300)
        const size = Number(item.payload?.size) || 0
        const path = str(item.payload?.path, 400)
        const head = `[QSS Communication · ${author}] Evidencia: ${caption || name}`
        let photo: string | undefined
        if (PHOTO_MIMES.has(mime) && size > 0 && size <= MAX_EVIDENCE_PHOTO_BYTES && deps.downloadEvidence && path) {
          const bytes = await deps.downloadEvidence(path)
          if (!bytes) throw new Error('No se encontró la evidencia en el almacén.')
          if (bytes.byteLength <= MAX_EVIDENCE_PHOTO_BYTES) photo = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
        }
        const text = photo ? head : `${head} (${name}; ${mime === 'application/pdf' ? 'PDF' : 'archivo'} de ${(size / 1_048_576).toFixed(1)} MB). El archivo está en QSS Communication.`
        await deps.client.postComment(item.baseUrl, apiKey, item.qssOrderId, text.slice(0, 2000), photo)
      } else if (item.action === 'start' || item.action === 'complete') {
        await deps.client.setStatus(item.baseUrl, apiKey, item.qssOrderId, item.action === 'start' ? 'in_progress' : 'completed')
      } else if (deps.client.updateExternalOffer) {
        const contractorName = typeof item.payload?.contractorName === 'string' && item.payload.contractorName.trim()
          ? item.payload.contractorName.trim()
          : null
        const reason = typeof item.payload?.reason === 'string' && item.payload.reason.trim()
          ? item.payload.reason.trim()
          : null
        await deps.client.updateExternalOffer(item.baseUrl, apiKey, item.qssOrderId, {
          externalContractorName: contractorName,
          externalOfferStatus: item.action === 'offered' ? 'pending' : item.action,
          externalDeclineReason: item.action === 'declined' ? reason : null,
        })
      }
      await deps.outboxResult(item.id, null)
      sent += 1
    } catch (e) {
      failed += 1
      await deps.outboxResult(item.id, e instanceof Error ? e.message : 'Error desconocido')
    }
  }
  return { sent, failed }
}

/**
 * Envía a QSS el directorio de proveedores de cada empresa conectada. Un QSS sin el directorio (404) o con una clave
 * de solo lectura (403) no es un error del sistema: se cuenta como fallido y se sigue con las demás empresas.
 */
export async function syncProviders(deps: SyncDeps, tenantId?: string, budgetMs = 20_000): Promise<{ synced: number; failed: number }> {
  if (!deps.providerSnapshot || !deps.client.syncProviders) return { synced: 0, failed: 0 }
  const start = (deps.now ?? Date.now)()
  let synced = 0, failed = 0
  for (const t of await deps.pollTargets(tenantId)) {
    if ((deps.now ?? Date.now)() - start > budgetMs) break
    try {
      const providers = await deps.providerSnapshot(t.tenantId)
      await deps.client.syncProviders(t.baseUrl, deps.decrypt(t.apiKeyEnc), providers.slice(0, 500))
      synced += 1
    } catch {
      failed += 1
    }
  }
  return { synced, failed }
}
