import type { VercelRequest, VercelResponse } from '../_lib/http-types.js'
import { encryptSecret } from '../_lib/crypto.js'
import { pollConnections, validateBaseUrl } from '../_lib/qss.js'
import { encryptionKey, qssClient, requireTenantAdmin, syncDeps } from '../_lib/qssRuntime.js'
import { resolveAppUrl } from '../_lib/mail.js'
import { adminClient } from '../_lib/stripe.js'
import { allow, clientIp, LIMITS } from '../_lib/rateLimit.js'

/** POST: conecta (o reconecta) QSS. DELETE: desconecta. Solo administradores de la empresa. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'POST, DELETE')
    res.status(405).json({ error: 'Método no permitido' })
    return
  }
  const admin = adminClient()
  const key = encryptionKey()
  const appUrl = resolveAppUrl(process.env.APP_URL)
  if (!admin || !key || !appUrl) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  if (!(await allow(admin, LIMITS.connect, clientIp(req.headers)))) {
    res.setHeader('Retry-After', '600')
    res.status(429).json({ error: 'Demasiados intentos. Espera unos minutos.' })
    return
  }
  const body = (req.body ?? {}) as Record<string, unknown>
  const auth = await requireTenantAdmin(admin, req.headers.authorization, body.tenantId)
  if ('error' in auth) {
    res.status(auth.status).json({ error: auth.error })
    return
  }
  try {
    if (req.method === 'DELETE') {
      const { error } = await admin.rpc('qss_connection_remove', { p_tenant: auth.tenantId, p_actor: auth.userId })
      if (error) throw new Error('remove')
      res.status(200).json({ ok: true })
      return
    }
    const url = validateBaseUrl(body.baseUrl)
    if (!url.ok) {
      res.status(400).json({ error: url.error })
      return
    }
    const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    const secret = typeof body.webhookSecret === 'string' ? body.webhookSecret.trim() : ''
    if (!/^qss_live_[A-Za-z0-9_-]{10,150}$/.test(apiKey)) {
      res.status(400).json({ error: 'La clave API debe empezar con qss_live_' })
      return
    }
    if (!/^whsec_[A-Za-z0-9]{10,150}$/.test(secret)) {
      res.status(400).json({ error: 'El secreto del webhook debe empezar con whsec_' })
      return
    }
    // Prueba real antes de guardar: la clave debe poder leer las OT.
    try {
      await qssClient().listOrders(url.origin, apiKey)
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : 'No se pudo conectar con QSS.' })
      return
    }
    const { data, error } = await admin.rpc('qss_connection_upsert', {
      p_tenant: auth.tenantId, p_base_url: url.origin, p_api_key_enc: encryptSecret(apiKey, key),
      p_secret_enc: encryptSecret(secret, key), p_writeback: body.writeback === true, p_actor: auth.userId,
    })
    if (error) throw new Error('upsert')
    // Primer barrido para tener ya las OT existentes (sin bloquear si falla).
    await pollConnections(syncDeps(admin, key), auth.tenantId, 15_000).catch(() => undefined)
    res.status(200).json({ ok: true, connectionId: data, webhookUrl: `${appUrl}/api/qss/webhook?c=${data}` })
  } catch (err) {
    console.error('qss/connect failed', err instanceof Error ? err.message : 'unknown')
    res.status(502).json({ error: 'No se pudo completar la operación' })
  }
}
