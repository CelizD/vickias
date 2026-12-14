import { verifyUserWithMfa } from '../_lib/auth.js'
import { startCheckout } from '../_lib/billing.js'
import type { VercelRequest, VercelResponse } from '../_lib/http-types.js'
import { allow, clientIp, LIMITS } from '../_lib/rateLimit.js'
import { adminClient, checkoutDeps, contractorCheckoutDeps, stripeClient } from '../_lib/stripe.js'

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).json({ error: 'Método no permitido' })
    return
  }
  const admin = adminClient()
  const stripe = stripeClient()
  if (!admin || !stripe) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  if (!(await allow(admin, LIMITS.billing, clientIp(req.headers)))) {
    res.setHeader('Retry-After', '600')
    res.status(429).json({ error: 'Demasiadas peticiones. Intenta más tarde.' })
    return
  }
  const auth = await verifyUserWithMfa(admin, req.headers.authorization)
  if (!auth.ok) {
    res.status(auth.status).json({ error: auth.error })
    return
  }
  const body = (req.body ?? {}) as { tenantId?: unknown; contractorId?: unknown; planCode?: unknown }
  try {
    const isContractor = body.contractorId !== undefined && body.contractorId !== null
    const baseDeps = isContractor ? contractorCheckoutDeps(admin, stripe) : checkoutDeps(admin, stripe)
    const deps = { ...baseDeps, getUserId: async () => auth.userId }
    const result = await startCheckout(deps, req.headers.authorization, isContractor ? body.contractorId : body.tenantId, body.planCode)
    res.status(result.status).json(result.body)
  } catch (err) {
    console.error('billing/checkout failed', err instanceof Error ? err.message : 'unknown')
    res.status(502).json({ error: 'No se pudo conectar con el proveedor de pagos' })
  }
}
