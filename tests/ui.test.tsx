// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/lib/supabase', () => ({ supabase: null, isSupabaseConfigured: true }))
vi.mock('../src/lib/auth', () => ({
  useAuth: () => ({ session: { user: { id: 'me', email: 'yo@example.com' } }, loading: false, signOut: vi.fn() }),
}))

const api = vi.hoisted(() => {
  const overview = (o: Record<string, unknown> = {}) => ({
    plan_code: 'trial', plan_name: 'Prueba', status: 'trialing', access: 'full', trial_ends_at: new Date(Date.now() + 10 * 86400000).toISOString(),
    current_period_end: null, grace_ends_at: null, cancel_at_period_end: false, max_externals: 25, used_externals: 4, can_manage: true, has_billing: false, ...o,
  })
  const noop = () => Promise.resolve()
  return {
    listCompanies: vi.fn(() => Promise.resolve([{ id: 'c1', name: 'Acme', kind: 'contractor', tax_id: '', contact_name: '', contact_email: '', contact_phone: '', status: 'active' }])),
    listExternalPeople: vi.fn(() => Promise.resolve([])),
    listInvitations: vi.fn(() => Promise.resolve([])),
    listTeam: vi.fn(() => Promise.resolve([])),
    listDocumentTypes: vi.fn(() => Promise.resolve([])),
    listPendingDocuments: vi.fn(() => Promise.resolve([])),
    complianceItems: vi.fn(() => Promise.resolve([])),
    complianceSummary: vi.fn(() => Promise.resolve([])),
    listAlerts: vi.fn(() => Promise.resolve([])),
    listThreads: vi.fn(() => Promise.resolve([{ id: 't1', external_company_id: 'c1', subject: 'Acceso a planta', audience: 'leads', created_by: 'x', closed_at: null, last_message_at: '2026-12-13T10:00:00Z' }])),
    threadUnreadCounts: vi.fn(() => Promise.resolve(new Map([['t1', 2]]))),
    listMessages: vi.fn(() => Promise.resolve([{ id: 'm1', sender_id: 'x', sender_name: 'Ana', sender_side: 'staff', body: 'Envíen su lista', created_at: '2026-12-13T10:00:00Z' }])),
    markThreadRead: vi.fn(noop),
    createThread: vi.fn(() => Promise.resolve('t2')),
    postMessage: vi.fn(noop),
    setThreadClosed: vi.fn(noop),
    listAnnouncements: vi.fn(() => Promise.resolve([{ id: 'a1', title: 'Simulacro mañana', body: 'A las 10:00', severity: 'safety', target: 'all', requires_ack: true, ack_due_on: null, published_at: '2026-12-13T09:00:00Z', archived_at: null }])),
    myAcknowledgedIds: vi.fn(() => Promise.resolve(new Set<string>())),
    announcementAckRows: vi.fn(() => Promise.resolve([])),
    acknowledgeAnnouncement: vi.fn(noop),
    archiveAnnouncement: vi.fn(noop),
    publishAnnouncement: vi.fn(noop),
    listNotifications: vi.fn(() => Promise.resolve([{ id: 'n1', kind: 'announcement', title: 'Seguridad: Simulacro mañana', body: '', target: 'announcements', read_at: null, created_at: '2026-12-13T09:00:00Z' }])),
    markNotificationsRead: vi.fn(noop),
    getEmailEnabled: vi.fn(() => Promise.resolve(true)),
    setEmailEnabled: vi.fn(noop),
    createInvitation: vi.fn(() => Promise.resolve('a'.repeat(64))),
    sendInvitationEmail: vi.fn(() => Promise.resolve(false)),
    revokeInvitation: vi.fn(noop),
    setExternalMemberStatus: vi.fn(noop),
    createCompany: vi.fn(noop),
    setCompanyStatus: vi.fn(noop),
    billingOverview: vi.fn(() => Promise.resolve(overview())),
    listPlans: vi.fn(() => Promise.resolve([{ code: 'trial', name: 'Prueba', max_externals: 25, purchasable: false }, { code: 'growth', name: 'Growth', max_externals: 100, purchasable: true }])),
    startCheckout: vi.fn(() => Promise.resolve('about:blank#checkout')),
    openPortal: vi.fn(() => Promise.resolve('about:blank#portal')),
  }
})
vi.mock('../src/lib/api', () => api)

import { PanelPage } from '../src/pages/PanelPage'
import { PortalPage } from '../src/pages/PortalPage'

const overviewFor = (o: Record<string, unknown>) => ({
  plan_code: 'trial', plan_name: 'Prueba', status: 'trialing', access: 'full', trial_ends_at: new Date(Date.now() + 10 * 86400000).toISOString(),
  current_period_end: null, grace_ends_at: null, cancel_at_period_end: false, max_externals: 25, used_externals: 4, can_manage: true, has_billing: false, ...o,
})
const tenant = { id: 't', name: 'Empresa A' }
const company = { id: 'c1', name: 'Acme' }

beforeEach(() => {
  vi.clearAllMocks()
  api.billingOverview.mockImplementation(() => Promise.resolve(overviewFor({})))
})
afterEach(cleanup)

describe('panel de la empresa', () => {
  it('muestra las pestañas y cambia entre ellas', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'coordinator', tenant }]} /></MemoryRouter>)
    for (const label of ['Externos', 'Documentos', 'Mensajes', 'Comunicados', 'Equipo']) {
      expect(screen.getByRole('button', { name: label })).toBeTruthy()
    }
    fireEvent.click(screen.getByRole('button', { name: 'Mensajes' }))
    expect(await screen.findByText('Acceso a planta')).toBeTruthy()
    expect(screen.getByText('2')).toBeTruthy() // mensajes sin leer
    fireEvent.click(screen.getByRole('button', { name: 'Comunicados' }))
    expect(await screen.findByText('Simulacro mañana')).toBeTruthy()
    expect(screen.getByText('Seguridad', { selector: '.badge' })).toBeTruthy()
  })

  it('abre una conversación, la marca como leída y permite responder', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'admin', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Mensajes' }))
    fireEvent.click(await screen.findByText('Acceso a planta'))
    expect(await screen.findByText('Envíen su lista')).toBeTruthy()
    await waitFor(() => expect(api.markThreadRead).toHaveBeenCalledWith('t1'))
    fireEvent.change(screen.getByPlaceholderText('Escribe tu respuesta…'), { target: { value: 'Listo' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar' }))
    await waitFor(() => expect(api.postMessage).toHaveBeenCalledWith('t1', 'Listo'))
  })

  it('un viewer del personal no puede escribir ni publicar', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'viewer', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Mensajes' }))
    await screen.findByText('Acceso a planta')
    expect(screen.queryByRole('button', { name: 'Nueva conversación' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Comunicados' }))
    await screen.findByText('Simulacro mañana')
    expect(screen.queryByRole('button', { name: 'Nuevo comunicado' })).toBeNull()
  })

  it('la campana lista avisos y lleva a la pestaña correcta', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'coordinator', tenant }]} /></MemoryRouter>)
    const bell = await screen.findByRole('button', { name: /Notificaciones, 1 sin leer/ })
    fireEvent.click(bell)
    const dialog = await screen.findByRole('dialog', { name: 'Notificaciones' })
    fireEvent.click(within(dialog).getByText('Seguridad: Simulacro mañana'))
    await waitFor(() => expect(api.markNotificationsRead).toHaveBeenCalledWith(['n1']))
    expect(await screen.findByText('Simulacro mañana', { selector: 'strong' })).toBeTruthy() // pestaña Comunicados
  })
})

describe('plan y facturación', () => {
  it('muestra uso del plan y permite contratar a un administrador', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'admin', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Plan y facturación' }))
    expect(await screen.findByText('En prueba')).toBeTruthy()
    expect(screen.getByText(/de 25/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Contratar Prueba' })).toBeNull() // no vendible
    fireEvent.click(await screen.findByRole('button', { name: 'Contratar Growth' }))
    await waitFor(() => expect(api.startCheckout).toHaveBeenCalledWith('t', 'growth'))
  })

  it('quien no administra ve el plan pero no puede contratar', async () => {
    api.billingOverview.mockImplementation(() => Promise.resolve(overviewFor({ can_manage: false })))
    render(<MemoryRouter><PanelPage memberships={[{ role: 'coordinator', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Plan y facturación' }))
    expect(await screen.findByText(/Solo un administrador/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Contratar/ })).toBeNull()
  })

  it('con la cuenta restringida avisa en todo el panel', async () => {
    api.billingOverview.mockImplementation(() => Promise.resolve(overviewFor({ access: 'restricted' })))
    render(<MemoryRouter><PanelPage memberships={[{ role: 'admin', tenant }]} /></MemoryRouter>)
    expect(await screen.findByText(/La prueba gratuita terminó/)).toBeTruthy()
  })

  it('con pago pendiente ofrece administrar el método de pago', async () => {
    api.billingOverview.mockImplementation(() => Promise.resolve(overviewFor({ status: 'past_due', has_billing: true, grace_ends_at: new Date(Date.now() + 86400000).toISOString() })))
    render(<MemoryRouter><PanelPage memberships={[{ role: 'admin', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Plan y facturación' }))
    fireEvent.click(await screen.findByRole('button', { name: /Administrar suscripción/ }))
    await waitFor(() => expect(api.openPortal).toHaveBeenCalledWith('t'))
  })
})

describe('portal del externo', () => {
  const membership = (role: 'ext_admin' | 'ext_technician' | 'ext_viewer') => ({ id: 'm', role, tenant, company })

  it('un técnico ve comunicados, mensajes y documentos, pero no "Mi equipo"', async () => {
    render(<MemoryRouter><PortalPage memberships={[membership('ext_technician')]} /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Comunicados' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Mensajes' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Documentos' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Mi equipo' })).toBeNull()
  })

  it('el responsable ve "Mi equipo"', () => {
    render(<MemoryRouter><PortalPage memberships={[membership('ext_admin')]} /></MemoryRouter>)
    expect(screen.getByRole('button', { name: 'Mi equipo' })).toBeTruthy()
  })

  it('el técnico firma el comunicado con «Enterado»', async () => {
    render(<MemoryRouter><PortalPage memberships={[membership('ext_technician')]} /></MemoryRouter>)
    fireEvent.click(await screen.findByRole('button', { name: 'Enterado' }))
    await waitFor(() => expect(api.acknowledgeAnnouncement).toHaveBeenCalledWith('a1'))
  })

  it('un lector externo ve el comunicado pero no puede firmar ni escribir', async () => {
    render(<MemoryRouter><PortalPage memberships={[membership('ext_viewer')]} /></MemoryRouter>)
    await screen.findByText('Simulacro mañana', { selector: 'strong' })
    expect(screen.queryByRole('button', { name: 'Enterado' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Mensajes' }))
    await screen.findByText('Acceso a planta')
    expect(screen.queryByRole('button', { name: 'Nueva conversación' })).toBeNull()
  })

  it('un técnico puede abrir una conversación pero no elige la audiencia', async () => {
    render(<MemoryRouter><PortalPage memberships={[membership('ext_technician')]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Mensajes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva conversación' }))
    expect(screen.queryByText('¿Quién la ve?')).toBeNull()
  })

  it('el responsable sí elige la audiencia', async () => {
    render(<MemoryRouter><PortalPage memberships={[membership('ext_admin')]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Mensajes' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva conversación' }))
    expect(screen.getByText('¿Quién la ve?')).toBeTruthy()
  })
})
