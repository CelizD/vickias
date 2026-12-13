import type { VercelRequest, VercelResponse } from '../_lib/http-types.js'
import { adminClient } from '../_lib/stripe.js'
import { handleWebhook } from '../_lib/qss.js'
import { encryptionKey, webhookDeps } from '../_lib/qssRuntime.js'
import { allow, clientIp, LIMITS } from '../_lib/rateLimit.js'

// La firma se calcula sobre los bytes exactos del cuerpo.
export const config = { api: { bodyParser: false } }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

class PayloadTooLargeError extends Error {}

async function rawBody(req: VercelRequest): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req as unknown as AsyncIterable<Buffer>) {
    size += c.length
    if (size > 1_000_000) throw new PayloadTooLargeError('cuerpo demasiado grande')
    chunks.push(c)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).end()
    return
  }
  const admin = adminClient()
  const key = encryptionKey()
  if (!admin || !key) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  const connId = typeof req.query.c === 'string' && UUID.test(req.query.c) ? req.query.c : 'invalid'
  if (!(await allow(admin, LIMITS.webhook, `${connId}:${clientIp(req.headers)}`))) {
    res.setHeader('Retry-After', '60')
    res.status(429).json({ error: 'Demasiadas peticiones' })
    return
  }
  if (connId === 'invalid') {
    res.status(404).json({ error: 'No encontrado' })
    return
  }
  try {
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]))
    const result = await handleWebhook(webhookDeps(admin, key), connId, await rawBody(req), headers)
    res.status(result.status).json(result.body)
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      res.status(413).json({ error: 'Cuerpo demasiado grande' })
      return
    }
    // 500: QSS reintenta la entrega.
    console.error('qss-webhook failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'Error al procesar' })
  }
}
