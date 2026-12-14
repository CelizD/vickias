import { describe, expect, it } from 'vitest'
import { eventToChange, type StripeLikeEvent } from '../api/_lib/billing'

const C = '11111111-2222-4333-8444-555555555555'
const ev = (type: string, object: Record<string, any>): StripeLikeEvent => ({
  id: 'evt_c1',
  type,
  created: 1_800_000_000,
  data: { object },
})
const prices = { price_CB: 'contractor_basic', price_CP: 'contractor_pro' }

describe('billing contratista (eventToChange)', () => {
  it('extrae contractorId y deja tenantId en null al completar checkout de contratista', () => {
    const c = eventToChange(
      ev('checkout.session.completed', {
        mode: 'subscription',
        metadata: { contractor_id: C },
        customer: 'cus_c1',
        subscription: 'sub_c1',
      }),
      prices,
    )!
    expect(c).toMatchObject({ contractorId: C, tenantId: null, customer: 'cus_c1', subscription: 'sub_c1', patch: {} })
  })

  it('mapea plan contractor_basic y estado active en customer.subscription.updated', () => {
    const c = eventToChange(
      ev('customer.subscription.updated', {
        id: 'sub_c1',
        customer: 'cus_c1',
        status: 'active',
        metadata: { contractor_id: C },
        items: { data: [{ price: { id: 'price_CB' }, current_period_end: 1_800_100_000 }] },
      }),
      prices,
    )!
    expect(c.contractorId).toBe(C)
    expect(c.tenantId).toBeNull()
    expect(c.patch.plan_code).toBe('contractor_basic')
    expect(c.patch.status).toBe('active')
  })

  it('ignora contractor_id malformado', () => {
    const c = eventToChange(
      ev('checkout.session.completed', {
        mode: 'subscription',
        metadata: { contractor_id: 'no-es-uuid' },
        customer: 'cus_c1',
        subscription: 'sub_c1',
      }),
      prices,
    )!
    expect(c.contractorId).toBeUndefined()
  })
})
