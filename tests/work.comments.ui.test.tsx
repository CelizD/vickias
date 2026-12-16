// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkRequest } from '../src/lib/types'

const api = vi.hoisted(() => ({
  listWorkRequests: vi.fn(),
  listMultiTenantWorkRequests: vi.fn(),
  workDetail: vi.fn(),
  addWorkComment: vi.fn(async () => undefined),
  workAssignees: vi.fn(async () => []),
  listWorkPermits: vi.fn(async () => []),
}))
vi.mock('../src/lib/api', () => api)
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ session: { user: { id: 'u1', email: 'x@y.com' } }, signOut: vi.fn() }) }))
import { WorkPanel } from '../src/components/WorkPanel'

afterEach(() => { cleanup(); vi.clearAllMocks() })

const work = (over: Partial<WorkRequest> = {}): WorkRequest => ({
  id: 'w1', external_company_id: 'c1', company_name: 'Servicios B', title: 'Falla bomba 02', description: '', location: '', priority: 'normal', due_on: null,
  checklist: [], requires_evidence: false, external_ref: 'OT-102', status: 'assigned', assigned_member_id: 'm1', assignee_name: 'Luis', check_in_at: null, check_out_at: null,
  permit_kinds: [], created_at: '2026-12-13T11:00:00Z', offer_status: 'accepted', maintenance_kind: 'corrective', equipment_label: 'BMB-02', ...over,
})
const detail = { events: [
  { id: 'e1', kind: 'comment', lat: null, lng: null, note: 'Ya llegué', created_at: '2026-12-14T10:00:00Z' },
  { id: 'e2', kind: 'qss_comment', lat: null, lng: null, note: '[QSS · Marta Ruiz] Trae bloqueo y etiquetado', created_at: '2026-12-14T11:00:00Z' },
], evidence: [], reports: [] }

describe('comentarios en el trabajo', () => {
  it('se ven los del historial (incluidos los de QSS) y se puede comentar', async () => {
    api.listWorkRequests.mockResolvedValue([work()])
    api.workDetail.mockResolvedValue(detail)
    render(<WorkPanel tenantId="t1" role="ext_technician" companies={[{ id: 'c1', name: 'Servicios B' }]} myMemberId="m1" />)
    fireEvent.click(await screen.findByText('Falla bomba 02'))
    expect(await screen.findByText(/Comentario desde QSS — \[QSS · Marta Ruiz\] Trae bloqueo y etiquetado/)).toBeTruthy()
    expect(screen.getByText(/Comentario — Ya llegué/)).toBeTruthy()

    const send = screen.getByRole('button', { name: 'Comentar' }) as HTMLButtonElement
    expect(send.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Agregar un comentario'), { target: { value: '  Terminando en una hora  ' } })
    fireEvent.click(send)
    await waitFor(() => expect(api.addWorkComment).toHaveBeenCalledWith('w1', 'Terminando en una hora'))
  })

  it('un técnico que no tiene asignado el trabajo no puede comentar; el personal que revisa sí', async () => {
    api.listWorkRequests.mockResolvedValue([work({ assigned_member_id: 'otro' })])
    api.workDetail.mockResolvedValue(detail)
    render(<WorkPanel tenantId="t1" role="ext_technician" companies={[{ id: 'c1', name: 'Servicios B' }]} myMemberId="m1" />)
    fireEvent.click(await screen.findByText('Falla bomba 02'))
    await screen.findByText(/Comentario — Ya llegué/)
    expect(screen.queryByLabelText('Agregar un comentario')).toBeNull()
    cleanup()
    render(<WorkPanel tenantId="t1" role="staff_manage" companies={[{ id: 'c1', name: 'Servicios B' }]} />)
    fireEvent.click(await screen.findByText('Falla bomba 02'))
    expect(await screen.findByLabelText('Agregar un comentario')).toBeTruthy()
  })

  it('no se comenta en un trabajo cancelado', async () => {
    api.listWorkRequests.mockResolvedValue([work({ status: 'canceled' })])
    api.workDetail.mockResolvedValue(detail)
    render(<WorkPanel tenantId="t1" role="staff_manage" companies={[{ id: 'c1', name: 'Servicios B' }]} />)
    fireEvent.click(await screen.findByText('Falla bomba 02'))
    await screen.findByText(/Comentario — Ya llegué/)
    expect(screen.queryByLabelText('Agregar un comentario')).toBeNull()
  })
})
