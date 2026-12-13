import type { VercelRequest, VercelResponse } from '../_lib/http-types.js'
import { adminClient } from '../_lib/stripe.js'
import { handleWebhook } from '../_lib/qss.js'
import { encryptionKey, webhookDeps } from '../_lib/qssRuntime.js'
import { allow, clientIp, LIMITS } from '../_lib/rateLimit.js'

// La firma se calcula sobre los bytes exactos del cuerpo.
export const config = { api: { bodyParser: false } }

async function rawBody(req: VercelRequest): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req as unknown as AsyncIterable<Buffer>) {
    size += c.length
    if (size > 1_000_000) throw new Error('cuerpo demasiado grande')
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
  if (!(await allow(admin, LIMITS.webhook, `${req.query.c ?? ''}:${clientIp(req.headers)}`))) {
    res.setHeader('Retry-After', '60')
    res.status(429).json({ error: 'Demasiadas peticiones' })
    return
  }
  try {
    const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]))
    const result = await handleWebhook(webhookDeps(admin, key), req.query.c, await rawBody(req), headers)
    res.status(result.status).json(result.body)
  } catch (err) {
    // 500: QSS reintenta la entrega.
    console.error('qss-webhook failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'Error al procesar' })
  }
}
