import { describe, expect, it } from 'vitest'
import { eventToChange, mapStripeStatus, openPortal, startCheckout, type CheckoutDeps, type StripeLikeEvent } from '../api/_lib/billing'

const T = '11111111-1111-4111-8111-111111111111'
const ev = (type: string, object: Record<string, any>): StripeLikeEvent => ({ id: 'evt_1', type, created: 1_800_000_000, data: { object } })
const prices = { price_G: 'growth' }

describe('mapStripeStatus', () => {
  it('traduce estados', () => {
    expect(mapStripeStatus('active')).toBe('active')
    expect(mapStripeStatus('trialing')).toBe('active')
    expect(mapStripeStatus('unpaid')).toBe('past_due')
    expect(mapStripeStatus('incomplete_expired')).toBe('canceled')
    expect(mapStripeStatus('incomplete')).toBeNull()
    expect(mapStripeStatus(undefined)).toBeNull()
  })
})

describe('eventToChange', () => {
  it('checkout completado enlaza empresa, cliente y suscripción', () => {
    const c = eventToChange(ev('checkout.session.completed', { mode: 'subscription', client_reference_id: T, customer: 'cus_1', subscription: 'sub_1' }), prices)!
    expect(c).toMatchObject({ tenantId: T, customer: 'cus_1', subscription: 'sub_1' })
  })
  it('ignora un tenant que no es uuid y checkouts que no son de suscripción', () => {
    expect(eventToChange(ev('checkout.session.completed', { mode: 'subscription', client_reference_id: "x'; drop", customer: 'c', subscription: 's' }), prices)!.tenantId).toBeNull()
    expect(eventToChange(ev('checkout.session.completed', { mode: 'payment' }), prices)).toBeNull()
  })
  it('actualización de suscripción: plan por precio, periodo (en item o raíz) y cancelación', () => {
    const c = eventToChange(ev('customer.subscription.updated', { id: 'sub_1', customer: 'cus_1', status: 'active', cancel_at_period_end: true, items: { data: [{ price: { id: 'price_G' }, current_period_end: 1_800_100_000 }] } }), prices)!
    expect(c.patch).toMatchObject({ status: 'active', plan_code: 'growth', cancel_at_period_end: true })
    expect(c.patch.current_period_end).toBe(new Date(1_800_100_000 * 1000).toISOString())
    expect(eventToChange(ev('customer.subscription.updated', { id: 's', status: 'active', current_period_end: 1_800_100_000 }), prices)!.patch.current_period_end).toBeDefined()
  })
  it('un precio desconocido no cambia el plan', () => {
    const c = eventToChange(ev('customer.subscription.updated', { id: 's', status: 'active', items: { data: [{ price: { id: 'price_X' } }] } }), prices)!
    expect(c.patch.plan_code).toBeUndefined()
  })
  it('eliminar la suscripción la marca cancelada; estado incompleto sin otros datos se ignora', () => {
    expect(eventToChange(ev('customer.subscription.deleted', { id: 's', status: 'canceled' }), prices)!.patch.status).toBe('canceled')
    expect(eventToChange(ev('customer.subscription.updated', { id: 's', status: 'incomplete' }), prices)).toBeNull()
  })
  it('facturas: fallo → past_due, pago → active, con id de suscripción en ambos formatos', () => {
    expect(eventToChange(ev('invoice.payment_failed', { customer: 'c', subscription: 'sub_1' }), prices)!.patch).toEqual({ status: 'past_due' })
    expect(eventToChange(ev('invoice.paid', { customer: 'c', parent: { subscription_details: { subscription: 'sub_2' } } }), prices)).toMatchObject({ subscription: 'sub_2', patch: { status: 'active' } })
    expect(eventToChange(ev('invoice.paid', { customer: 'c' }), prices)).toBeNull()
  })
  it('eventos no relacionados se ignoran', () => {
    expect(eventToChange(ev('customer.created', {}), prices)).toBeNull()
  })
})

function deps(over: Partial<CheckoutDeps> = {}, calls: string[] = []): CheckoutDeps {
  return {
    getUserId: async (j) => (j === 'good' ? 'u1' : null),
    isTenantAdmin: async (u) => u === 'u1',
    getPlan: async (c) => (c === 'growth' ? { purchasable: true, stripe_price_id: 'price_G' } : c === 'trial' ? { purchasable: false, stripe_price_id: null } : null),
    getSubscription: async () => ({ stripe_customer_id: null, stripe_subscription_id: null, status: 'trialing', trial_ends_at: '2026-12-20T00:00:00Z' }),
    getTenantName: async () => 'Acme',
    createCustomer: async () => (calls.push('customer'), 'cus_new'),
    saveCustomer: async () => void calls.push('save'),
    createCheckout: async (i) => (calls.push(`checkout:${i.customer}:${i.trialEnd}`), 'https://stripe.test/c'),
    createPortal: async () => 'https://stripe.test/p',
    appUrl: 'https://app.test',
    now: new Date('2026-12-13T00:00:00Z'),
    ...over,
  }
}

describe('startCheckout', () => {
  it('exige sesión, uuid, y ser administrador', async () => {
    expect((await startCheckout(deps(), undefined, T, 'growth')).status).toBe(401)
    expect((await startCheckout(deps(), 'Bearer bad', T, 'growth')).status).toBe(401)
    expect((await startCheckout(deps(), 'Bearer good', 'x', 'growth')).status).toBe(400)
    expect((await startCheckout(deps({ isTenantAdmin: async () => false }), 'Bearer good', T, 'growth')).status).toBe(403)
  })
  it('rechaza planes inexistentes o no comprables', async () => {
    expect((await startCheckout(deps(), 'Bearer good', T, 'trial')).status).toBe(400)
    expect((await startCheckout(deps(), 'Bearer good', T, 'nope')).status).toBe(400)
    expect((await startCheckout(deps(), 'Bearer good', T, 5)).status).toBe(400)
  })
  it('crea cliente, lo guarda y respeta la prueba restante (>48 h)', async () => {
    const calls: string[] = []
    const r = await startCheckout(deps({}, calls), 'Bearer good', T, 'growth')
    expect(r).toEqual({ status: 200, body: { url: 'https://stripe.test/c' } })
    expect(calls).toEqual(['customer', 'save', `checkout:cus_new:${Math.floor(new Date('2026-12-20T00:00:00Z').getTime() / 1000)}`])
  })
  it('sin prueba restante útil no manda trial_end', async () => {
    const calls: string[] = []
    await startCheckout(deps({ getSubscription: async () => ({ stripe_customer_id: 'cus_x', stripe_subscription_id: null, status: 'trialing', trial_ends_at: '2026-12-14T00:00:00Z' }) }, calls), 'Bearer good', T, 'growth')
    expect(calls).toEqual(['checkout:cus_x:null'])
  })
  it('si ya paga, no crea otro cobro: manda al portal', async () => {
    const r = await startCheckout(deps({ getSubscription: async () => ({ stripe_customer_id: 'c', stripe_subscription_id: 's', status: 'active', trial_ends_at: null }) }), 'Bearer good', T, 'growth')
    expect(r.status).toBe(409)
  })
  it('una suscripción cancelada sí puede volver a contratar', async () => {
    const r = await startCheckout(deps({ getSubscription: async () => ({ stripe_customer_id: 'c', stripe_subscription_id: 's', status: 'canceled', trial_ends_at: null }) }), 'Bearer good', T, 'growth')
    expect(r.status).toBe(200)
  })
  it('sin APP_URL seguro falla cerrado', async () => {
    expect((await startCheckout(deps({ appUrl: null }), 'Bearer good', T, 'growth')).status).toBe(500)
  })
})

describe('openPortal', () => {
  it('solo administradores y solo si ya hay cliente', async () => {
    expect((await openPortal(deps({ isTenantAdmin: async () => false }), 'Bearer good', T)).status).toBe(403)
    expect((await openPortal(deps(), 'Bearer good', T)).status).toBe(404)
    const r = await openPortal(deps({ getSubscription: async () => ({ stripe_customer_id: 'cus', stripe_subscription_id: null, status: 'active', trial_ends_at: null }) }), 'Bearer good', T)
    expect(r).toEqual({ status: 200, body: { url: 'https://stripe.test/p' } })
  })
})
