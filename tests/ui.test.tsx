// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/components/SignaturePad', () => ({
  SignaturePad: ({ onChange }: { onChange: (v: string | null) => void }) => <button type="button" onClick={() => onChange('data:image/png;base64,AAAA')}>Simular firma</button>,
}))
vi.mock('../src/lib/supabase', () => ({ supabase: null, isSupabaseConfigured: true }))
vi.mock('../src/lib/auth', () => ({
  useAuth: () => ({ session: { user: { id: 'me', email: 'yo@example.com' } }, loading: false, signOut: vi.fn() }),
}))

const api = vi.hoisted(() => {
  const workRow = (o: Record<string, unknown> = {}) => ({
    id: 'w1', external_company_id: 'c1', company_name: 'Acme', title: 'Cambiar sello', description: 'Bomba 3', location: 'Planta 2', priority: 'normal', due_on: null,
    checklist: ['Apagar equipo'], requires_evidence: true, external_ref: null, status: 'open', assigned_member_id: null, assignee_name: null, check_in_at: null, check_out_at: null,
    permit_kinds: [], created_at: '2026-12-13T10:00:00Z', ...o,
  })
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
    workRow,
    listWorkPermits: vi.fn(() => Promise.resolve([])),
    setWorkPermitKinds: vi.fn(noop),
    requestWorkPermit: vi.fn(noop),
    reviewWorkPermit: vi.fn(noop),
    closeWorkPermit: vi.fn(noop),
    exportMyData: vi.fn(() => Promise.resolve({ profile: { email: 'yo@example.com' } })),
    listWorkRequests: vi.fn(() => Promise.resolve([api.workRow()])),
    workDetail: vi.fn((): Promise<Record<string, any>> => Promise.resolve({ events: [{ id: 'e1', kind: 'created', lat: null, lng: null, note: '', created_at: '2026-12-13T10:00:00Z' }], evidence: [], reports: [] })),
    workAssignees: vi.fn(() => Promise.resolve([{ member_id: 'm1', name: 'Luis Apto', role: 'ext_technician', apt: true }, { member_id: 'm2', name: 'Pepe Vencido', role: 'ext_technician', apt: false }])),
    assignWork: vi.fn(noop),
    createWorkRequest: vi.fn(() => Promise.resolve('w2')),
    currentPosition: vi.fn(() => Promise.resolve(null)),
    workCheckIn: vi.fn(noop),
    workCheckOut: vi.fn(noop),
    uploadEvidence: vi.fn(noop),
    sendEvidence: vi.fn(noop),
    evidenceUrl: vi.fn(() => Promise.resolve('about:blank')),
    submitWorkReport: vi.fn(noop),
    reviewWork: vi.fn(noop),
    cancelWork: vi.fn(noop),
    qssConnection: vi.fn((): Promise<Record<string, any> | null> => Promise.resolve(null)),
    listQssOrders: vi.fn((): Promise<Array<Record<string, any>>> => Promise.resolve([])),
    qssOutbox: vi.fn((): Promise<Array<Record<string, any>>> => Promise.resolve([])),
    offerQssOrder: vi.fn(noop),
    qssConnect: vi.fn(() => Promise.resolve('https://app.test/api/qss/webhook?c=abc')),
    qssDisconnect: vi.fn(noop),
    qssSyncNow: vi.fn(noop),
    billingOverview: vi.fn(() => Promise.resolve(overview())),
    listPlans: vi.fn(() => Promise.resolve([{ code: 'trial', name: 'Prueba', max_externals: 25, purchasable: false }, { code: 'growth', name: 'Growth', max_externals: 100, purchasable: true }])),
    startCheckout: vi.fn(() => Promise.resolve('about:blank#checkout')),
    openPortal: vi.fn(() => Promise.resolve('about:blank#portal')),
  }
})
vi.mock('../src/lib/api', () => api)

import { resetQueueForTests } from '../src/lib/workActions'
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
  resetQueueForTests()
  api.qssConnection.mockImplementation(() => Promise.resolve(null))
  api.listQssOrders.mockImplementation(() => Promise.resolve([]))
  api.qssOutbox.mockImplementation(() => Promise.resolve([]))
  api.listWorkRequests.mockImplementation(() => Promise.resolve([api.workRow()]))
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

describe('trabajos', () => {
  it('el personal crea una solicitud y asigna solo a quien es Apto', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'coordinator', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Trabajos' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Nueva solicitud' }))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Revisar tablero' } })
    fireEvent.change(screen.getByLabelText(/Puntos a revisar/), { target: { value: 'Abrir\n\nCerrar' } })
    fireEvent.click(screen.getByRole('button', { name: 'Crear solicitud' }))
    await waitFor(() => expect(api.createWorkRequest).toHaveBeenCalledWith(expect.objectContaining({ companyId: 'c1', title: 'Revisar tablero', checklist: ['Abrir', 'Cerrar'] })))

    fireEvent.click(await screen.findByText('Cambiar sello'))
    const select = await screen.findByLabelText('Persona')
    expect((within(select).getByText('Pepe Vencido (no Apto)') as HTMLOptionElement).disabled).toBe(true)
    fireEvent.change(select, { target: { value: 'm1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Asignar' }))
    await waitFor(() => expect(api.assignWork).toHaveBeenCalledWith('w1', 'm1'))
  })

  it('un lector del personal ve los trabajos pero no puede crear ni cancelar', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'viewer', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Trabajos' }))
    fireEvent.click(await screen.findByText('Cambiar sello'))
    expect(screen.queryByRole('button', { name: 'Cancelar solicitud' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Asignar' })).toBeNull()
  })

  it('el personal revisa un reporte enviado: aprobar o pedir correcciones (exige nota)', async () => {
    api.listWorkRequests.mockImplementation(() => Promise.resolve([api.workRow({ status: 'submitted', assigned_member_id: 'm1', assignee_name: 'Luis' })]))
    api.workDetail.mockImplementation(() => Promise.resolve({ events: [], evidence: [], reports: [{ id: 'r1', attempt: 1, summary: 'Se cambió el sello', checklist: [{ text: 'Apagar equipo', done: true }], signer_name: 'Gerente', signature_png: 'data:image/png;base64,AAAA', submitted_at: '2026-12-13T12:00:00Z', decision: null, review_note: '' }] }))
    render(<MemoryRouter><PanelPage memberships={[{ role: 'admin', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Trabajos' }))
    fireEvent.click(await screen.findByText('Cambiar sello'))
    expect(await screen.findByText('Se cambió el sello')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Pedir correcciones' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Nota de revisión'), { target: { value: 'Falta foto' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pedir correcciones' }))
    await waitFor(() => expect(api.reviewWork).toHaveBeenCalledWith('w1', 'rejected', 'Falta foto'))
  })

  it('el técnico asignado registra entrada; solo ve acciones de lo suyo', async () => {
    api.listWorkRequests.mockImplementation(() => Promise.resolve([api.workRow({ status: 'assigned', assigned_member_id: 'm', assignee_name: 'Yo' })]))
    render(<MemoryRouter><PortalPage memberships={[{ id: 'm', role: 'ext_technician', tenant, company }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Trabajos' }))
    fireEvent.click(await screen.findByText('Cambiar sello'))
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }))
    await waitFor(() => expect(api.workCheckIn).toHaveBeenCalledWith('w1', null, expect.any(String)))
    expect(screen.queryByRole('button', { name: 'Asignar' })).toBeNull()
  })

  it('un trabajo de otra persona no muestra botones de ejecución (ni siquiera al responsable)', async () => {
    api.listWorkRequests.mockImplementation(() => Promise.resolve([api.workRow({ status: 'assigned', assigned_member_id: 'otro', assignee_name: 'Otro' })]))
    render(<MemoryRouter><PortalPage memberships={[{ id: 'm', role: 'ext_admin', tenant, company }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Trabajos' }))
    fireEvent.click(await screen.findByText('Cambiar sello'))
    await screen.findByText(/Asignado a/)
    expect(screen.queryByRole('button', { name: 'Registrar entrada' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Asignar' })).toBeTruthy() // el responsable sí puede reasignar
  })

  it('el reporte exige resumen, nombre y firma, y envía la lista marcada', async () => {
    api.listWorkRequests.mockImplementation(() => Promise.resolve([api.workRow({ status: 'in_progress', assigned_member_id: 'm', check_in_at: '2026-12-13T10:00:00Z', check_out_at: '2026-12-13T11:00:00Z' })]))
    render(<MemoryRouter><PortalPage memberships={[{ id: 'm', role: 'ext_technician', tenant, company }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Trabajos' }))
    fireEvent.click(await screen.findByText('Cambiar sello'))
    const send = await screen.findByRole('button', { name: 'Enviar reporte' })
    expect((send as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('Apagar equipo'))
    fireEvent.change(screen.getByLabelText('Qué se hizo'), { target: { value: 'Se cambió el sello y se probó' } })
    fireEvent.change(screen.getByLabelText(/Nombre de quien recibe/), { target: { value: 'Luis Gerente' } })
    expect((send as HTMLButtonElement).disabled).toBe(true) // falta la firma
    fireEvent.click(screen.getByRole('button', { name: 'Simular firma' }))
    expect((send as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(send)
    await waitFor(() => expect(api.submitWorkReport).toHaveBeenCalledWith({ requestId: 'w1', summary: 'Se cambió el sello y se probó', checklist: [true], signer: 'Luis Gerente', signature: 'data:image/png;base64,AAAA', clientId: expect.any(String) }))
  })
})

describe('trabajo sin conexión', () => {
  const assigned = () => api.listWorkRequests.mockImplementation(() => Promise.resolve([api.workRow({ status: 'assigned', assigned_member_id: 'm', assignee_name: 'Yo' })]))
  const open = async () => {
    render(<MemoryRouter><PortalPage memberships={[{ id: 'm', role: 'ext_technician', tenant, company }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Trabajos' }))
    fireEvent.click(await screen.findByText('Cambiar sello'))
  }

  it('sin señal guarda la entrada, avisa y deja seguir con la salida; al volver la señal se envía', async () => {
    assigned()
    api.workCheckIn.mockRejectedValue(new Error('TypeError: Failed to fetch'))
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }))
    expect(await screen.findByText(/Guardado en este dispositivo/)).toBeTruthy()
    expect(await screen.findByText(/1 acción\(es\) pendientes/)).toBeTruthy()
    // El siguiente paso ya está disponible aunque el servidor no se enteró todavía.
    expect(await screen.findByRole('button', { name: 'Registrar salida' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Registrar entrada' })).toBeNull()
    api.workCheckIn.mockResolvedValue(undefined)
    fireEvent.click(screen.getAllByRole('button', { name: 'Enviar ahora' })[0])
    await waitFor(() => expect(screen.queryByText(/pendientes de enviar/)).toBeNull())
    expect(api.workCheckIn).toHaveBeenCalledTimes(2)
    expect(api.workCheckIn).toHaveBeenLastCalledWith('w1', null, expect.any(String))
  })

  it('si el servidor rechaza estando en línea, muestra el motivo y no deja nada en cola', async () => {
    assigned()
    api.workCheckIn.mockRejectedValue(new Error('No puedes iniciar: no eres Apto'))
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }))
    expect(await screen.findByText(/no eres Apto/)).toBeTruthy()
    expect(screen.queryByText(/pendientes de enviar/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Registrar entrada' })).toBeTruthy()
  })

  it('una acción guardada que el servidor rechaza después se puede reintentar o descartar', async () => {
    assigned()
    api.workCheckIn.mockRejectedValueOnce(new Error('TypeError: Failed to fetch')).mockRejectedValue(new Error('Solicitud cancelada'))
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Registrar entrada' }))
    await screen.findByText(/pendientes de enviar/)
    fireEvent.click(screen.getAllByRole('button', { name: 'Enviar ahora' })[0])
    expect(await screen.findByText(/No se pudo enviar «entrada»: Solicitud cancelada/)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: 'Descartar' })[0])
    await waitFor(() => expect(screen.queryByText(/No se pudo enviar/)).toBeNull())
    expect(await screen.findByRole('button', { name: 'Registrar entrada' })).toBeTruthy()
  })

  it('el reporte sin señal se guarda con el mismo identificador al reintentar', async () => {
    api.listWorkRequests.mockImplementation(() => Promise.resolve([api.workRow({ status: 'in_progress', assigned_member_id: 'm', check_in_at: '2026-12-13T10:00:00Z', check_out_at: '2026-12-13T11:00:00Z' })]))
    api.submitWorkReport.mockRejectedValueOnce(new Error('TypeError: Failed to fetch')).mockResolvedValue(undefined)
    await open()
    fireEvent.click(screen.getByLabelText('Apagar equipo'))
    fireEvent.change(await screen.findByLabelText('Qué se hizo'), { target: { value: 'Se cambió el sello y se probó' } })
    fireEvent.change(screen.getByLabelText(/Nombre de quien recibe/), { target: { value: 'Luis Gerente' } })
    fireEvent.click(screen.getByRole('button', { name: 'Simular firma' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }))
    await screen.findByText(/Guardado en este dispositivo/)
    fireEvent.click(screen.getAllByRole('button', { name: 'Enviar ahora' })[0])
    await waitFor(() => expect(api.submitWorkReport).toHaveBeenCalledTimes(2))
    const [a, b] = api.submitWorkReport.mock.calls.map((c: any[]) => c[0].clientId)
    expect(a).toBe(b)
  })
})

describe('integración con QSS', () => {
  const connected = { id: 'c', base_url: 'https://qss.test', writeback: true, status: 'active', last_event_at: null, last_poll_at: null, last_error: null }
  const qssOrder = (o: Record<string, unknown> = {}) => ({ id: 'q1', qss_order_id: 'wo-1', folio: 'OT-1', title: 'Cambiar rodamiento', order_type: 'corrective', priority: 'high', equipment_code: 'C1', equipment_name: 'Compresor', state: 'open', work_request_id: null, first_seen_at: '2026-12-13T10:00:00Z', ...o })

  it('el administrador conecta QSS y recibe la dirección del webhook; la clave no se muestra en claro', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'admin', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'QSS' }))
    const key = await screen.findByPlaceholderText('qss_live_…')
    expect((key as HTMLInputElement).type).toBe('password')
    fireEvent.change(screen.getByPlaceholderText('https://qss.miempresa.com'), { target: { value: 'https://qss.test' } })
    fireEvent.change(key, { target: { value: 'qss_live_abc1234567' } })
    fireEvent.change(screen.getByPlaceholderText('whsec_…'), { target: { value: 'whsec_abc1234567' } })
    fireEvent.click(screen.getByRole('button', { name: 'Conectar' }))
    await waitFor(() => expect(api.qssConnect).toHaveBeenCalledWith({ tenantId: 't', baseUrl: 'https://qss.test', apiKey: 'qss_live_abc1234567', webhookSecret: 'whsec_abc1234567', writeback: false }))
    expect(((await screen.findByLabelText('Dirección del webhook')) as HTMLInputElement).value).toBe('https://app.test/api/qss/webhook?c=abc')
  })

  it('un coordinador no ve el formulario de conexión', async () => {
    render(<MemoryRouter><PanelPage memberships={[{ role: 'coordinator', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'QSS' }))
    expect(await screen.findByText(/administrador aún no ha conectado/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Conectar' })).toBeNull()
  })

  it('el coordinador ofrece una OT abierta a una empresa externa; las cerradas u ofrecidas no tienen botón', async () => {
    api.qssConnection.mockImplementation(() => Promise.resolve(connected))
    api.listQssOrders.mockImplementation(() => Promise.resolve([qssOrder(), qssOrder({ id: 'q2', folio: 'OT-2', state: 'completed' }), qssOrder({ id: 'q3', folio: 'OT-3', work_request_id: 'w' })]))
    render(<MemoryRouter><PanelPage memberships={[{ role: 'coordinator', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'QSS' }))
    const select = await screen.findByLabelText('Empresa para OT-1')
    expect((screen.getByRole('button', { name: 'Ofrecer' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(select, { target: { value: 'c1' } })
    expect(screen.getAllByRole('button', { name: 'Ofrecer' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Ofrecer' }))
    await waitFor(() => expect(api.offerQssOrder).toHaveBeenCalledWith('q1', 'c1'))
    expect(screen.getByText('Completada en QSS')).toBeTruthy()
    expect(screen.getByText('Ofrecida a un externo')).toBeTruthy()
  })

  it('un lector ve las OT pero no puede ofrecerlas; solo el administrador sincroniza o desconecta', async () => {
    api.qssConnection.mockImplementation(() => Promise.resolve(connected))
    api.listQssOrders.mockImplementation(() => Promise.resolve([qssOrder()]))
    render(<MemoryRouter><PanelPage memberships={[{ role: 'viewer', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'QSS' }))
    await screen.findByText('OT-1')
    expect(screen.queryByRole('button', { name: 'Ofrecer' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Sincronizar ahora' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Desconectar' })).toBeNull()
  })

  it('el administrador ve los errores de envío y puede sincronizar', async () => {
    api.qssConnection.mockImplementation(() => Promise.resolve({ ...connected, status: 'error', last_error: 'QSS rechazó la clave (HTTP 401).' }))
    api.qssOutbox.mockImplementation(() => Promise.resolve([{ id: 'o', action: 'complete', state: 'failed', attempts: 5, last_error: 'HTTP 500' }]))
    render(<MemoryRouter><PanelPage memberships={[{ role: 'admin', tenant }]} /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'QSS' }))
    expect(await screen.findByText(/QSS rechazó la clave/)).toBeTruthy()
    expect(screen.getByText(/no se pudieron enviar a QSS tras varios intentos: HTTP 500/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Sincronizar ahora' }))
    await waitFor(() => expect(api.qssSyncNow).toHaveBeenCalledWith('t'))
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
