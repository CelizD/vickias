/** Traduce eventos de Stripe a cambios de suscripción. Sin red ni SDK: puro y probado. */

export interface StripeLikeEvent {
  id: string
  type: string
  created: number
  data: { object: Record<string, any> }
}

export interface BillingChange {
  eventId: string
  type: string
  created: string
  tenantId: string | null
  contractorId?: string | null
  customer: string | null
  subscription: string | null
  patch: Record<string, unknown>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function mapStripeStatus(status: unknown): 'active' | 'past_due' | 'canceled' | null {
  switch (status) {
    case 'active':
    case 'trialing':
      return 'active'
    case 'past_due':
    case 'unpaid':
      return 'past_due'
    case 'canceled':
    case 'incomplete_expired':
      return 'canceled'
    default:
      return null // incomplete, paused…: no cambia nada
  }
}

const id = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as any).id === 'string' ? (v as any).id : null)
const iso = (secs: unknown): string | undefined => (typeof secs === 'number' && secs > 0 ? new Date(secs * 1000).toISOString() : undefined)
const contractorFrom = (o: Record<string, any>): string | null => {
  const c = o.metadata?.contractor_id
  return typeof c === 'string' && UUID.test(c) ? c : null
}
const tenantFrom = (o: Record<string, any>): string | null => {
  if (contractorFrom(o)) return null
  const t = o.client_reference_id ?? o.metadata?.tenant_id
  return typeof t === 'string' && UUID.test(t) ? t : null
}

/** `planByPrice`: price_id → plan_code, tomado de la tabla `plans`. */
export function eventToChange(event: StripeLikeEvent, planByPrice: Record<string, string>): BillingChange | null {
  const o = event.data.object
  const base = { eventId: event.id, type: event.type, created: new Date(event.created * 1000).toISOString() }
  const contractorId = contractorFrom(o)
  const extra = contractorId ? { contractorId } : {}
  switch (event.type) {
    case 'checkout.session.completed': {
      if (o.mode !== 'subscription') return null
      return { ...base, ...extra, tenantId: tenantFrom(o), customer: id(o.customer), subscription: id(o.subscription), patch: {} }
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const item = o.items?.data?.[0]
      const patch: Record<string, unknown> = {}
      const status = event.type.endsWith('deleted') ? 'canceled' : mapStripeStatus(o.status)
      if (!status) return null
      patch.status = status
      const price = item?.price?.id
      const plan = typeof price === 'string' ? planByPrice[price] : undefined
      if (plan && status !== 'canceled') patch.plan_code = plan
      if (o.status === 'incomplete_expired') {
        patch.current_period_end = null
      } else {
        const end = iso(o.current_period_end ?? item?.current_period_end)
        if (end) patch.current_period_end = end
      }
      if (typeof o.cancel_at_period_end === 'boolean') patch.cancel_at_period_end = o.cancel_at_period_end
      if (!Object.keys(patch).length) return null
      return { ...base, ...extra, tenantId: tenantFrom(o), customer: id(o.customer), subscription: id(o.id), patch }
    }
    case 'invoice.payment_failed':
    case 'invoice.paid':
    case 'invoice.payment_succeeded': {
      const subscription = id(o.subscription) ?? id(o.parent?.subscription_details?.subscription)
      if (!subscription) return null
      return { ...base, ...extra, tenantId: null, customer: id(o.customer), subscription, patch: { status: event.type === 'invoice.payment_failed' ? 'past_due' : 'active' } }
    }
    default:
      return null
  }
}

export interface CheckoutDeps {
  getUserId(jwt: string): Promise<string | null>
  isTenantAdmin(userId: string, tenantId: string): Promise<boolean>
  getPlan(code: string): Promise<{ purchasable: boolean; stripe_price_id: string | null } | null>
  getSubscription(tenantId: string): Promise<{ stripe_customer_id: string | null; stripe_subscription_id: string | null; status: string; trial_ends_at: string | null } | null>
  getTenantName(tenantId: string): Promise<string>
  createCustomer(tenantId: string, name: string): Promise<string>
  saveCustomer(tenantId: string, customerId: string): Promise<void>
  createCheckout(input: { customer: string; priceId: string; tenantId: string; trialEnd: number | null; successUrl: string; cancelUrl: string }): Promise<string>
  createPortal(customer: string, returnUrl: string): Promise<string>
  appUrl: string | null
  now?: Date
}

export interface Result {
  status: number
  body: Record<string, unknown>
}

async function authorize(deps: CheckoutDeps, authHeader: string | undefined, tenantId: unknown): Promise<Result | { tenantId: string }> {
  const jwt = /^Bearer (.+)$/.exec(authHeader ?? '')?.[1]
  if (!jwt) return { status: 401, body: { error: 'No autorizado' } }
  if (typeof tenantId !== 'string' || !UUID.test(tenantId)) return { status: 400, body: { error: 'Empresa inválida' } }
  const userId = await deps.getUserId(jwt)
  if (!userId) return { status: 401, body: { error: 'No autorizado' } }
  if (!(await deps.isTenantAdmin(userId, tenantId))) return { status: 403, body: { error: 'Solo un administrador puede gestionar la facturación' } }
  if (!deps.appUrl) return { status: 500, body: { error: 'Servidor sin configurar' } }
  return { tenantId }
}

export async function startCheckout(deps: CheckoutDeps, authHeader: string | undefined, tenantId: unknown, planCode: unknown): Promise<Result> {
  const auth = await authorize(deps, authHeader, tenantId)
  if ('status' in auth) return auth
  if (typeof planCode !== 'string') return { status: 400, body: { error: 'Plan inválido' } }
  const plan = await deps.getPlan(planCode)
  if (!plan || !plan.purchasable || !plan.stripe_price_id) return { status: 400, body: { error: 'Ese plan no está disponible para contratar' } }
  const sub = await deps.getSubscription(auth.tenantId)
  if (!sub) return { status: 404, body: { error: 'Empresa no encontrada' } }
  if (sub.status === 'suspended') return { status: 403, body: { error: 'La cuenta está suspendida. Contacta a soporte antes de contratar.' } }
  // Ya paga: cambiar de plan o método se hace en el portal, para no cobrar dos veces.
  if (sub.stripe_subscription_id && sub.status !== 'canceled') return { status: 409, body: { error: 'Ya tienes una suscripción; adminístrala desde el portal de facturación', portal: true } }

  let customer = sub.stripe_customer_id
  if (!customer) {
    customer = await deps.createCustomer(auth.tenantId, await deps.getTenantName(auth.tenantId))
    await deps.saveCustomer(auth.tenantId, customer)
  }
  const now = deps.now ?? new Date()
  // Si queda prueba por delante (más de 48 h, mínimo que acepta Stripe con margen) se respeta: no se cobra hasta que termine.
  const end = sub.trial_ends_at ? new Date(sub.trial_ends_at).getTime() : 0
  const trialEnd = sub.status === 'trialing' && end - now.getTime() > 48 * 3600_000 ? Math.floor(end / 1000) : null
  const url = await deps.createCheckout({
    customer,
    priceId: plan.stripe_price_id,
    tenantId: auth.tenantId,
    trialEnd,
    successUrl: `${deps.appUrl}/?billing=success`,
    cancelUrl: `${deps.appUrl}/?billing=cancel`,
  })
  return { status: 200, body: { url } }
}

export async function openPortal(deps: CheckoutDeps, authHeader: string | undefined, tenantId: unknown): Promise<Result> {
  const auth = await authorize(deps, authHeader, tenantId)
  if ('status' in auth) return auth
  const sub = await deps.getSubscription(auth.tenantId)
  if (!sub?.stripe_customer_id) return { status: 404, body: { error: 'Aún no hay datos de facturación' } }
  return { status: 200, body: { url: await deps.createPortal(sub.stripe_customer_id, `${deps.appUrl}/`) } }
}
