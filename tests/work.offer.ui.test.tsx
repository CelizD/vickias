// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ContractorBillingOverview, PlanInfo, WorkRequest } from '../src/lib/types'

const api = vi.hoisted(() => ({
  listWorkRequests: vi.fn(),
  listMultiTenantWorkRequests: vi.fn(),
  workDetail: vi.fn(async () => ({ events: [], evidence: [], reports: [] })),
  acceptWorkOffer: vi.fn(async () => undefined),
  declineWorkOffer: vi.fn(async () => undefined),
  workAssignees: vi.fn(async () => []),
  listWorkPermits: vi.fn(async () => []),
  contractorBillingOverview: vi.fn(),
  listContractorPlans: vi.fn(),
  listContractorLinks: vi.fn(async () => []),
  createContractor: vi.fn(async () => 'con-1'),
  linkContractorCompany: vi.fn(async () => 'link-1'),
  startContractorCheckout: vi.fn(async () => 'https://checkout.stripe.com/c'),
  openContractorPortal: vi.fn(async () => 'https://billing.stripe.com/p'),
}))

vi.mock('../src/lib/api', () => api)
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: 'ext@b.com' } }, signOut: vi.fn() }) }))

import { WorkPanel } from '../src/components/WorkPanel'
import { ContractorBillingPanel } from '../src/components/ContractorBillingPanel'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const sampleWorks: WorkRequest[] = [
  {
    id: 'w1',
    external_company_id: 'c1',
    company_name: 'Servicios B',
    title: 'PM Compresor 01',
    description: 'Cambio de filtros',
    location: 'Planta Norte',
    priority: 'high',
    due_on: '2026-12-20',
    checklist: [],
    requires_evidence: false,
    external_ref: 'OT-101',
    status: 'open',
    assigned_member_id: null,
    assignee_name: null,
    check_in_at: null,
    check_out_at: null,
    permit_kinds: [],
    created_at: '2026-12-13T10:00:00Z',
    offer_status: 'pending',
    maintenance_kind: 'preventive',
    equipment_label: 'COMP-01 Compresor',
  },
  {
    id: 'w2',
    external_company_id: 'c1',
    company_name: 'Servicios B',
    title: 'Falla bomba 02',
    description: 'Fuga en sello',
    location: 'Planta Sur',
    priority: 'urgent',
    due_on: '2026-12-18',
    checklist: [],
    requires_evidence: false,
    external_ref: 'OT-102',
    status: 'open',
    assigned_member_id: null,
    assignee_name: null,
    check_in_at: null,
    check_out_at: null,
    permit_kinds: [],
    created_at: '2026-12-13T11:00:00Z',
    offer_status: 'accepted',
    maintenance_kind: 'corrective',
    equipment_label: 'BMB-02 Bomba',
  },
]

describe('WorkPanel: mantenimiento externo y ofertas', () => {
  it('filtra por preventivo/correctivo, cambia a calendario y permite aceptar/rechazar una orden ofrecida', async () => {
    api.listWorkRequests.mockResolvedValue(sampleWorks)
    render(<WorkPanel tenantId="t1" role="ext_admin" companies={[{ id: 'c1', name: 'Servicios B' }]} myMemberId="m1" />)

    await screen.findByText('PM Compresor 01')
    expect(screen.getByText('Falla bomba 02')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Por aceptar \(1\)/ })).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: 'Preventivo' }))
    expect(screen.getByText('PM Compresor 01')).toBeTruthy()
    expect(screen.queryByText('Falla bomba 02')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Calendario' }))
    expect(screen.getByText('2026-12-20')).toBeTruthy()

    fireEvent.click(screen.getByText('PM Compresor 01'))
    await screen.findByText('Orden ofrecida')
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar orden' }))
    await waitFor(() => expect(api.acceptWorkOffer).toHaveBeenCalledWith('w1'))

    fireEvent.click(screen.getByRole('button', { name: 'Rechazar' }))
    fireEvent.change(screen.getByLabelText('Motivo del rechazo'), { target: { value: 'Sin disponibilidad' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar rechazo' }))
    await waitFor(() => expect(api.declineWorkOffer).toHaveBeenCalledWith('w1', 'Sin disponibilidad'))
  })
})

describe('ContractorBillingPanel', () => {
  it('muestra el resumen del plan contratista, planes disponibles y clientes por vincular', async () => {
    const overview: ContractorBillingOverview = {
      plan_code: 'contractor_trial',
      plan_name: 'Prueba contratista',
      status: 'trialing',
      access: 'full',
      trial_ends_at: '2026-12-27T00:00:00Z',
      current_period_end: null,
      grace_ends_at: null,
      cancel_at_period_end: false,
      max_technicians: 5,
      used_technicians: 2,
      max_clients: 3,
      used_clients: 1,
      can_manage: true,
      has_billing: false,
    }
    const plans: PlanInfo[] = [
      { code: 'contractor_basic', name: 'Contratista Básico', max_externals: 10, max_clients: 5, purchasable: true, audience: 'contractor' },
    ]
    api.contractorBillingOverview.mockResolvedValue(overview)
    api.listContractorPlans.mockResolvedValue(plans)
    api.listContractorLinks.mockResolvedValue([])

    render(
      <ContractorBillingPanel
        contractor={{ id: 'cm1', role: 'ext_admin', contractor: { id: 'con-1', name: 'Mantto Pro', slug: 'mantto-pro', tax_id: '' } }}
        memberships={[{ id: 'em1', role: 'ext_admin', tenant: { id: 't1', name: 'Planta A' }, company: { id: 'c1', name: 'Mantto Pro' } }]}
      />,
    )

    await screen.findByText(/Plan contratista · Mantto Pro/)
    expect(screen.getByText('Contratista Básico')).toBeTruthy()
    expect(screen.getByText(/Hasta 5 clientes · 10 técnicos/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Vincular' }))
    await waitFor(() => expect(api.linkContractorCompany).toHaveBeenCalledWith('con-1', 'c1'))
  })
})
