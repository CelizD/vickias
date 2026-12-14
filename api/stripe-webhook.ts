import type { VercelRequest, VercelResponse } from './_lib/http-types.js'
import type Stripe from 'stripe'
import { eventToChange } from './_lib/billing.js'
import { adminClient, stripeClient } from './_lib/stripe.js'

// La firma de Stripe se calcula sobre los bytes exactos: hay que leer el cuerpo sin que Vercel lo interprete.
export const config = { api: { bodyParser: false } }

async function rawBody(req: VercelRequest): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req as unknown as AsyncIterable<Buffer>) {
    size += c.length
    if (size > 1_000_000) throw new Error('cuerpo demasiado grande')
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    res.status(405).end()
    return
  }
  const secret = process.env.STRIPE_WEBHOOK_SECRET
  const admin = adminClient()
  const stripe = stripeClient()
  const signature = req.headers['stripe-signature']
  if (!secret || !admin || !stripe) {
    res.status(500).json({ error: 'Servidor sin configurar' })
    return
  }
  let event: Stripe.Event
  try {
    if (typeof signature !== 'string') throw new Error('sin firma')
    event = stripe.webhooks.constructEvent(await rawBody(req), signature, secret)
  } catch {
    res.status(400).json({ error: 'Firma inválida' })
    return
  }
  try {
    const { data: plans, error: planErr } = await admin.from('plans').select('code, stripe_price_id').not('stripe_price_id', 'is', null)
    if (planErr) throw new Error('plans')
    const planByPrice = Object.fromEntries((plans ?? []).map((p) => [p.stripe_price_id as string, p.code as string]))
    const change = eventToChange(event as unknown as Parameters<typeof eventToChange>[0], planByPrice)
    if (!change) {
      res.status(200).json({ ignored: true })
      return
    }
    let isContractor = Boolean(change.contractorId)
    if (!isContractor && !change.tenantId && (change.subscription || change.customer)) {
      const q = change.subscription
        ? await admin.from('contractor_subscriptions').select('contractor_id').eq('stripe_subscription_id', change.subscription).maybeSingle()
        : await admin.from('contractor_subscriptions').select('contractor_id').eq('stripe_customer_id', change.customer!).maybeSingle()
      if (q.data?.contractor_id) isContractor = true
    }
    if (isContractor) {
      const { data, error } = await admin.rpc('apply_contractor_billing_event', {
        p_event_id: change.eventId,
        p_type: change.type,
        p_created: change.created,
        p_contractor: change.contractorId ?? null,
        p_customer: change.customer,
        p_subscription: change.subscription,
        p_patch: change.patch,
      })
      if (error) throw new Error('apply_contractor_billing_event')
      res.status(200).json({ outcome: data })
      return
    }
    const { data, error } = await admin.rpc('apply_billing_event', {
      p_event_id: change.eventId,
      p_type: change.type,
      p_created: change.created,
      p_tenant: change.tenantId,
      p_customer: change.customer,
      p_subscription: change.subscription,
      p_patch: change.patch,
    })
    if (error) throw new Error('apply_billing_event')
    res.status(200).json({ outcome: data })
  } catch (err) {
    // 500 para que Stripe reintente; nada se registró como procesado.
    console.error('stripe-webhook failed', err instanceof Error ? err.message : 'unknown')
    res.status(500).json({ error: 'Error al procesar' })
  }
}
