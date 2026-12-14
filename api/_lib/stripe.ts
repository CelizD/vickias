import { createClient } from '@supabase/supabase-js'
import Stripe from 'stripe'
import type { CheckoutDeps } from './billing.js'
import { resolveAppUrl } from './mail.js'

export function adminClient() {
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) return null
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export function stripeClient() {
  const key = process.env.STRIPE_SECRET_KEY
  return key ? new Stripe(key) : null
}

export function checkoutDeps(admin: NonNullable<ReturnType<typeof adminClient>>, stripe: Stripe): CheckoutDeps {
  return {
    async getUserId(jwt) {
      const { data, error } = await admin.auth.getUser(jwt)
      return error || !data.user ? null : data.user.id
    },
    async isTenantAdmin(userId, tenantId) {
      const { data } = await admin.from('tenant_members').select('role').eq('tenant_id', tenantId).eq('user_id', userId).maybeSingle()
      return data?.role === 'admin'
    },
    async getPlan(code) {
      const { data } = await admin.from('plans').select('purchasable, stripe_price_id, audience').eq('code', code).maybeSingle()
      if (!data || data.audience === 'contractor') return null
      return { purchasable: data.purchasable, stripe_price_id: data.stripe_price_id }
    },
    async getSubscription(tenantId) {
      const { data } = await admin.from('subscriptions').select('stripe_customer_id, stripe_subscription_id, status, trial_ends_at').eq('tenant_id', tenantId).maybeSingle()
      return data
    },
    async getTenantName(tenantId) {
      const { data } = await admin.from('tenants').select('name').eq('id', tenantId).maybeSingle()
      return data?.name ?? 'Empresa'
    },
    async createCustomer(tenantId, name) {
      // La clave de idempotencia evita clientes duplicados si dos clics llegan a la vez.
      const c = await stripe.customers.create({ name, metadata: { tenant_id: tenantId } }, { idempotencyKey: `customer-${tenantId}` })
      return c.id
    },
    async saveCustomer(tenantId, customerId) {
      const { error } = await admin.rpc('set_stripe_customer', { p_tenant: tenantId, p_customer: customerId })
      if (error) throw new Error('set_stripe_customer')
    },
    async createCheckout(i) {
      const s = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: i.customer,
        line_items: [{ price: i.priceId, quantity: 1 }],
        client_reference_id: i.tenantId,
        subscription_data: { metadata: { tenant_id: i.tenantId }, ...(i.trialEnd ? { trial_end: i.trialEnd } : {}) },
        success_url: i.successUrl,
        cancel_url: i.cancelUrl,
      })
      if (!s.url) throw new Error('checkout sin url')
      return s.url
    },
    async createPortal(customer, returnUrl) {
      return (await stripe.billingPortal.sessions.create({ customer, return_url: returnUrl })).url
    },
    appUrl: resolveAppUrl(process.env.APP_URL),
  }
}

export function contractorCheckoutDeps(admin: NonNullable<ReturnType<typeof adminClient>>, stripe: Stripe): CheckoutDeps {
  return {
    async getUserId(jwt) {
      const { data, error } = await admin.auth.getUser(jwt)
      return error || !data.user ? null : data.user.id
    },
    async isTenantAdmin(userId, contractorId) {
      const { data } = await admin
        .from('contractor_members')
        .select('role, status')
        .eq('contractor_id', contractorId)
        .eq('user_id', userId)
        .maybeSingle()
      return data?.role === 'ext_admin' && data?.status === 'active'
    },
    async getPlan(code) {
      const { data } = await admin.from('plans').select('purchasable, stripe_price_id, audience').eq('code', code).maybeSingle()
      if (!data || data.audience !== 'contractor') return null
      return { purchasable: data.purchasable, stripe_price_id: data.stripe_price_id }
    },
    async getSubscription(contractorId) {
      const { data } = await admin
        .from('contractor_subscriptions')
        .select('stripe_customer_id, stripe_subscription_id, status, trial_ends_at')
        .eq('contractor_id', contractorId)
        .maybeSingle()
      return data
    },
    async getTenantName(contractorId) {
      const { data } = await admin.from('contractors').select('name').eq('id', contractorId).maybeSingle()
      return data?.name ?? 'Contratista'
    },
    async createCustomer(contractorId, name) {
      const c = await stripe.customers.create({ name, metadata: { contractor_id: contractorId } }, { idempotencyKey: `contractor-${contractorId}` })
      return c.id
    },
    async saveCustomer(contractorId, customerId) {
      const { error } = await admin.rpc('set_contractor_stripe_customer', { p_contractor: contractorId, p_customer: customerId })
      if (error) throw new Error('set_contractor_stripe_customer')
    },
    async createCheckout(i) {
      const s = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: i.customer,
        line_items: [{ price: i.priceId, quantity: 1 }],
        metadata: { contractor_id: i.tenantId },
        subscription_data: { metadata: { contractor_id: i.tenantId }, ...(i.trialEnd ? { trial_end: i.trialEnd } : {}) },
        success_url: i.successUrl,
        cancel_url: i.cancelUrl,
      })
      if (!s.url) throw new Error('checkout sin url')
      return s.url
    },
    async createPortal(customer, returnUrl) {
      return (await stripe.billingPortal.sessions.create({ customer, return_url: returnUrl })).url
    },
    appUrl: resolveAppUrl(process.env.APP_URL),
  }
}
