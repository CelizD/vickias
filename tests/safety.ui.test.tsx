// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PortalSafety } from '../src/components/PortalSafety'
import { SafetyPanel } from '../src/components/SafetyPanel'
import { WorkPermits } from '../src/components/WorkPermits'
import { consumeVerifyParam } from '../src/lib/pwa'

vi.mock('../src/lib/supabase', () => ({ supabase: null, isSupabaseConfigured: true }))
vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(() => Promise.resolve('data:image/png;base64,AAAA')) } }))

const api = vi.hoisted(() => {
  const noop = () => Promise.resolve()
  return {
    listSafetyCourses: vi.fn(),
    courseQuestionsStaff: vi.fn(() => Promise.resolve([])),
    saveSafetyCourse: vi.fn(() => Promise.resolve('c1')),
    recordCourseCompletion: vi.fn(noop),
    safetyOverview: vi.fn(),
    listPendingPermits: vi.fn(),
    reviewWorkPermit: vi.fn(noop),
    verifyAccessPass: vi.fn(),
    listAccessEvents: vi.fn(),
    mySafetyStatus: vi.fn(),
    courseQuestionsToTake: vi.fn(),
    listCourseMaterial: vi.fn(() => Promise.resolve('Usa siempre arnés.')),
    submitCourseAttempt: vi.fn(),
    myAccessPass: vi.fn(() => Promise.resolve('0123456789ABCDEF')),
    rotateMyAccessPass: vi.fn(() => Promise.resolve('FEDCBA9876543210')),
    listWorkPermits: vi.fn(),
    requestWorkPermit: vi.fn(noop),
    closeWorkPermit: vi.fn(noop),
    setWorkPermitKinds: vi.fn(noop),
  }
})
vi.mock('../src/lib/api', () => api)

const course = (o: Record<string, unknown> = {}) => ({ id: 'c1', title: 'Trabajo en altura', description: '', material: '', validity_months: 12, pass_score: 80, required: true, active: true, ...o })
const myCourse = (o: Record<string, unknown> = {}) => ({
  course_id: 'c1', title: 'Trabajo en altura', description: 'Curso básico', required: true, validity_months: 12, has_quiz: true,
  state: 'missing', completed_at: null, expires_at: null, attempts_today: 0, ...o,
})

beforeEach(() => {
  api.listSafetyCourses.mockResolvedValue([course()])
  api.safetyOverview.mockResolvedValue([])
  api.listPendingPermits.mockResolvedValue([])
  api.listAccessEvents.mockResolvedValue([])
  api.listWorkPermits.mockResolvedValue([])
  api.mySafetyStatus.mockResolvedValue([myCourse()])
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('cursos (personal)', () => {
  it('lista los cursos y solo quien administra puede crear o editar', async () => {
    const { rerender } = render(<SafetyPanel tenantId="t1" canManage />)
    expect(await screen.findByText('Trabajo en altura')).toBeTruthy()
    expect(screen.getByText('Obligatorio')).toBeTruthy()
    expect(screen.getByText('Nuevo curso')).toBeTruthy()
    rerender(<SafetyPanel tenantId="t1" canManage={false} />)
    expect(screen.queryByText('Nuevo curso')).toBeNull()
    expect(screen.queryByText('Editar')).toBeNull()
  })

  it('crea un curso con examen y manda las preguntas limpias', async () => {
    render(<SafetyPanel tenantId="t1" canManage />)
    fireEvent.click(await screen.findByText('Nuevo curso'))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Bloqueo y etiquetado' } })
    fireEvent.change(screen.getByLabelText('Pregunta'), { target: { value: '¿Cuándo se bloquea?' } })
    fireEvent.change(screen.getByLabelText(/Opciones/), { target: { value: 'Después\nAntes\n\n' } })
    fireEvent.change(screen.getByLabelText(/opción correcta/), { target: { value: '2' } })
    fireEvent.click(screen.getByText('Guardar curso'))
    await waitFor(() => expect(api.saveSafetyCourse).toHaveBeenCalled())
    const [tenant, id, data, qs] = api.saveSafetyCourse.mock.calls[0] as unknown as [string, string | null, Record<string, unknown>, unknown[]]
    expect(tenant).toBe('t1')
    expect(id).toBeNull()
    expect(data).toMatchObject({ title: 'Bloqueo y etiquetado', pass_score: 80, required: false, active: true, validity_months: null })
    expect(qs).toEqual([{ question: '¿Cuándo se bloquea?', options: ['Después', 'Antes'], correct: 1 }])
  })

  it('un curso de solo lectura no manda preguntas', async () => {
    render(<SafetyPanel tenantId="t1" canManage />)
    fireEvent.click(await screen.findByText('Nuevo curso'))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Reglamento' } })
    fireEvent.click(screen.getByLabelText(/Con examen/))
    fireEvent.click(screen.getByText('Guardar curso'))
    await waitFor(() => expect(api.saveSafetyCourse).toHaveBeenCalled())
    const [, , data, qs] = api.saveSafetyCourse.mock.calls[0] as unknown as [string, null, Record<string, unknown>, unknown[]]
    expect(data.pass_score).toBeNull()
    expect(qs).toEqual([])
  })

  it('muestra el error del servidor al guardar', async () => {
    api.saveSafetyCourse.mockRejectedValueOnce(new Error('Un curso con examen necesita de 1 a 30 preguntas'))
    render(<SafetyPanel tenantId="t1" canManage />)
    fireEvent.click(await screen.findByText('Nuevo curso'))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Algo' } })
    fireEvent.change(screen.getByLabelText('Pregunta'), { target: { value: 'Pregunta uno' } })
    fireEvent.click(screen.getByText('Guardar curso'))
    expect((await screen.findByRole('alert')).textContent).toContain('1 a 30 preguntas')
  })
})

describe('cumplimiento', () => {
  const rows = [
    { company_id: 'co', company_name: 'Acme', member_id: 'm1', member_name: 'Luis', course_id: 'c1', course_title: 'Altura', required: true, state: 'valid', expires_at: '2027-05-01' },
    { company_id: 'co', company_name: 'Acme', member_id: 'm2', member_name: 'Rosa', course_id: 'c1', course_title: 'Altura', required: true, state: 'missing', expires_at: null },
  ]
  it('muestra la matriz y registra una inducción presencial', async () => {
    api.safetyOverview.mockResolvedValue(rows)
    render(<SafetyPanel tenantId="t1" canManage />)
    fireEvent.click(screen.getByText('Cumplimiento'))
    expect(await screen.findByText('Luis')).toBeTruthy()
    expect(screen.getByText('Vigente')).toBeTruthy()
    expect(screen.getByText('Pendiente')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Curso'), { target: { value: 'c1' } })
    fireEvent.change(screen.getByLabelText('Persona'), { target: { value: 'm2' } })
    fireEvent.change(screen.getByLabelText(/Nota/), { target: { value: 'Impartida por Ana' } })
    fireEvent.click(screen.getByText('Registrar'))
    await waitFor(() => expect(api.recordCourseCompletion).toHaveBeenCalledWith('c1', 'm2', '', 'Impartida por Ana'))
  })
  it('el lector solo ve la matriz', async () => {
    api.safetyOverview.mockResolvedValue(rows)
    render(<SafetyPanel tenantId="t1" canManage={false} />)
    fireEvent.click(screen.getByText('Cumplimiento'))
    await screen.findByText('Luis')
    expect(screen.queryByText('Registrar inducción presencial')).toBeNull()
  })
})

describe('permisos pendientes (personal)', () => {
  const pending = { id: 'p1', request_id: 'w1', kind: 'height', hazards: 'Caída de 4 m', measures: 'Arnés', status: 'requested', requested_at: '2026-12-13T10:00:00Z', review_note: '', valid_from: null, valid_until: null, work_title: 'Cambiar lámpara' }
  it('aprueba con la vigencia elegida y rechaza con motivo', async () => {
    api.listPendingPermits.mockResolvedValue([pending])
    render(<SafetyPanel tenantId="t1" canManage />)
    fireEvent.click(screen.getByText('Permisos'))
    expect(await screen.findByText(/Caída de 4 m/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Vigencia/), { target: { value: '8' } })
    fireEvent.click(screen.getByText('Aprobar'))
    await waitFor(() => expect(api.reviewWorkPermit).toHaveBeenCalledWith('p1', true, '', 8))
    fireEvent.change(screen.getByLabelText(/Nota/), { target: { value: 'Falta línea de vida' } })
    fireEvent.click(screen.getByText('Rechazar'))
    await waitFor(() => expect(api.reviewWorkPermit).toHaveBeenLastCalledWith('p1', false, 'Falta línea de vida', 8))
  })
  it('un error al revisar se muestra', async () => {
    api.listPendingPermits.mockResolvedValue([pending])
    api.reviewWorkPermit.mockRejectedValueOnce(new Error('Indica el motivo del rechazo'))
    render(<SafetyPanel tenantId="t1" canManage />)
    fireEvent.click(screen.getByText('Permisos'))
    await screen.findByText(/Caída de 4 m/)
    fireEvent.click(screen.getByText('Rechazar'))
    expect((await screen.findByRole('alert')).textContent).toContain('motivo')
  })
  it('el lector no puede revisar', async () => {
    api.listPendingPermits.mockResolvedValue([pending])
    render(<SafetyPanel tenantId="t1" canManage={false} />)
    fireEvent.click(screen.getByText('Permisos'))
    await screen.findByText(/Caída de 4 m/)
    expect(screen.queryByText('Aprobar')).toBeNull()
  })
})

describe('control de acceso', () => {
  it('verifica un pase, muestra qué le falta y registra la entrada', async () => {
    api.verifyAccessPass.mockResolvedValue({
      found: true, name: 'Luis', company: 'Acme', apt: false, allowed: false, action: 'entry', issues: [{ kind: 'course', name: 'Altura', state: 'missing' }],
    })
    render(<SafetyPanel tenantId="t1" canManage initialCode="0123456789ABCDEF" />)
    expect((screen.getByLabelText('Código del pase') as HTMLInputElement).value).toBe('0123456789ABCDEF')
    fireEvent.click(screen.getByText('Registrar entrada'))
    await waitFor(() => expect(api.verifyAccessPass).toHaveBeenCalledWith('t1', '0123456789ABCDEF', 'entry'))
    expect(await screen.findByText('No apto')).toBeTruthy()
    expect(screen.getByText(/Acceso negado/)).toBeTruthy()
    expect(screen.getByText(/Curso: Altura \(falta\)/)).toBeTruthy()
    await waitFor(() => expect(api.listAccessEvents.mock.calls.length).toBeGreaterThan(1)) // recarga la bitácora
  })
  it('un código inválido avisa sin revelar nada', async () => {
    api.verifyAccessPass.mockResolvedValue({ found: false })
    render(<SafetyPanel tenantId="t1" canManage={false} initialCode="AAAA" />)
    fireEvent.click(screen.getByText('Verificar'))
    expect((await screen.findByRole('alert')).textContent).toContain('no válido')
  })
  it('el lector solo puede verificar, no registrar', async () => {
    render(<SafetyPanel tenantId="t1" canManage={false} initialCode="0123456789ABCDEF" />)
    expect(screen.getByText('Verificar')).toBeTruthy()
    expect(screen.queryByText('Registrar entrada')).toBeNull()
    expect(screen.queryByText('Registrar salida')).toBeNull()
  })
  it('muestra el error del servidor (por ejemplo, demasiados intentos)', async () => {
    api.verifyAccessPass.mockRejectedValue(new Error('Demasiados códigos inválidos. Espera unos minutos.'))
    render(<SafetyPanel tenantId="t1" canManage initialCode="0123456789ABCDEF" />)
    fireEvent.click(screen.getByText('Verificar'))
    expect((await screen.findByRole('alert')).textContent).toContain('Demasiados')
  })
  it('el QR de un enlace se lee una sola vez y solo con formato válido', () => {
    window.history.replaceState(null, '', '/?verify=0123456789abcdef&x=1')
    expect(consumeVerifyParam()).toBe('0123456789ABCDEF')
    expect(window.location.search).toBe('?x=1')
    expect(consumeVerifyParam()).toBeNull()
    window.history.replaceState(null, '', '/?verify=malo')
    expect(consumeVerifyParam()).toBeNull()
    expect(window.location.search).toBe('')
  })
})

describe('portal: mis cursos y mi pase', () => {
  it('lista el estado y deja tomar un curso con examen', async () => {
    api.courseQuestionsToTake.mockResolvedValue([
      { pos: 1, question: '¿Qué usas en altura?', options: ['Nada', 'Arnés'] },
      { pos: 2, question: '¿Cuándo bloqueas?', options: ['Después', 'Antes'] },
    ])
    api.submitCourseAttempt.mockResolvedValue({ passed: true, score: 100, expires_at: '2027-12-13' })
    render(<PortalSafety tenantId="t1" canWork />)
    expect(await screen.findByText('Trabajo en altura')).toBeTruthy()
    expect(screen.getByText('Obligatorio')).toBeTruthy()
    fireEvent.click(screen.getByText('Tomar curso'))
    expect(await screen.findByText('Usa siempre arnés.')).toBeTruthy()
    fireEvent.click(await screen.findByText('Enviar respuestas'))
    expect((await screen.findByRole('alert')).textContent).toContain('Responde todas')
    expect(api.submitCourseAttempt).not.toHaveBeenCalled()
    fireEvent.click(screen.getAllByLabelText('Arnés')[0])
    fireEvent.click(screen.getByLabelText('Antes'))
    fireEvent.click(screen.getByText('Enviar respuestas'))
    await waitFor(() => expect(api.submitCourseAttempt).toHaveBeenCalledWith('c1', [1, 1]))
    expect(await screen.findByText('Aprobado')).toBeTruthy()
  })
  it('un examen reprobado lo dice y deja volver a intentar', async () => {
    api.courseQuestionsToTake.mockResolvedValue([{ pos: 1, question: '¿Qué usas?', options: ['Nada', 'Arnés'] }])
    api.submitCourseAttempt.mockResolvedValue({ passed: false, score: 0, expires_at: null })
    render(<PortalSafety tenantId="t1" canWork />)
    fireEvent.click(await screen.findByText('Tomar curso'))
    fireEvent.click(await screen.findByLabelText('Nada'))
    fireEvent.click(screen.getByText('Enviar respuestas'))
    expect(await screen.findByText('No aprobado')).toBeTruthy()
    fireEvent.click(screen.getByText('Volver'))
    expect(await screen.findByText('Tomar curso')).toBeTruthy()
  })
  it('un curso de lectura se confirma sin preguntas', async () => {
    api.mySafetyStatus.mockResolvedValue([myCourse({ has_quiz: false, title: 'Reglamento' })])
    api.courseQuestionsToTake.mockResolvedValue([])
    api.submitCourseAttempt.mockResolvedValue({ passed: true, score: null, expires_at: null })
    render(<PortalSafety tenantId="t1" canWork />)
    fireEvent.click(await screen.findByText('Tomar curso'))
    fireEvent.click(await screen.findByText('Confirmo que lo leí'))
    await waitFor(() => expect(api.submitCourseAttempt).toHaveBeenCalledWith('c1', []))
  })
  it('un curso vigente no ofrece volver a tomarlo; por vencer sí', async () => {
    api.mySafetyStatus.mockResolvedValue([myCourse({ state: 'valid', completed_at: '2026-12-01T10:00:00Z', expires_at: '2027-12-01' }), myCourse({ course_id: 'c2', title: 'Primeros auxilios', state: 'expiring', expires_at: '2026-12-20' })])
    render(<PortalSafety tenantId="t1" canWork />)
    await screen.findByText('Primeros auxilios')
    expect(screen.getByText('Vigente')).toBeTruthy()
    expect(screen.getByText('Por vencer')).toBeTruthy()
    expect(screen.queryByText('Tomar curso')).toBeNull()
    expect(screen.getAllByText('Renovar')).toHaveLength(1)
  })
  it('el pase muestra el QR y el código, y se puede cambiar', async () => {
    render(<PortalSafety tenantId="t1" canWork />)
    expect(await screen.findByText('0123-4567-89AB-CDEF')).toBeTruthy()
    expect(await screen.findByAltText('Código QR de mi pase de acceso')).toBeTruthy()
    fireEvent.click(screen.getByText('Generar un código nuevo'))
    expect(await screen.findByText('FEDC-BA98-7654-3210')).toBeTruthy()
  })
  it('quien solo consulta no ve el pase ni puede tomar cursos', async () => {
    render(<PortalSafety tenantId="t1" canWork={false} />)
    await screen.findByText('Trabajo en altura')
    expect(screen.queryByText('Tomar curso')).toBeNull()
    expect(screen.queryByText('Mi pase de acceso')).toBeNull()
    expect(api.myAccessPass).not.toHaveBeenCalled()
  })
})

describe('permisos dentro del trabajo', () => {
  const work = (o: Record<string, unknown> = {}) => ({
    id: 'w1', external_company_id: 'co', company_name: 'Acme', title: 'Cambiar lámpara', description: '', location: '', priority: 'normal', due_on: null,
    checklist: [], requires_evidence: true, external_ref: null, status: 'assigned', assigned_member_id: 'm1', assignee_name: 'Luis', check_in_at: null,
    check_out_at: null, permit_kinds: ['height'], created_at: '', ...o,
  })
  it('el técnico ve qué se exige y pide el permiso', async () => {
    render(<WorkPermits work={work() as never} canManage={false} canRequest onChanged={() => {}} />)
    expect(await screen.findByText(/Se exige: Trabajo en altura/)).toBeTruthy()
    fireEvent.click(screen.getByText('Pedir permiso'))
    fireEvent.change(screen.getByLabelText('Riesgos del trabajo'), { target: { value: 'Caída de 4 m' } })
    fireEvent.change(screen.getByLabelText('Medidas de control'), { target: { value: 'Arnés y línea de vida' } })
    fireEvent.click(screen.getByText('Enviar solicitud'))
    await waitFor(() => expect(api.requestWorkPermit).toHaveBeenCalledWith('w1', 'height', 'Caída de 4 m', 'Arnés y línea de vida'))
  })
  it('el personal define los tipos y aprueba desde aquí', async () => {
    api.listWorkPermits.mockResolvedValue([{ id: 'p1', request_id: 'w1', kind: 'height', hazards: 'x', measures: 'y', status: 'requested', requested_at: '2026-12-13T10:00:00Z', review_note: '', valid_from: null, valid_until: null }])
    render(<WorkPermits work={work({ permit_kinds: [] }) as never} canManage canRequest={false} onChanged={() => {}} />)
    fireEvent.click(await screen.findByLabelText('Trabajo eléctrico'))
    await waitFor(() => expect(api.setWorkPermitKinds).toHaveBeenCalledWith('w1', ['electrical']))
    fireEvent.click(await screen.findByText('Aprobar 12 h'))
    await waitFor(() => expect(api.reviewWorkPermit).toHaveBeenCalledWith('p1', true, '', 12))
  })
  it('un trabajo sin permisos exigidos no muestra nada al técnico que no puede pedirlos', async () => {
    const { container } = render(<WorkPermits work={work({ permit_kinds: [], status: 'completed' }) as never} canManage={false} canRequest={false} onChanged={() => {}} />)
    await waitFor(() => expect(api.listWorkPermits).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })
  it('con el trabajo terminado ya no se ofrece pedir permisos', async () => {
    render(<WorkPermits work={work({ status: 'completed' }) as never} canManage={false} canRequest onChanged={() => {}} />)
    await screen.findByText(/Se exige/)
    expect(screen.queryByText('Pedir permiso')).toBeNull()
  })
  it('con el trabajo ya iniciado no se pueden cambiar los tipos exigidos', async () => {
    render(<WorkPermits work={work({ status: 'in_progress' }) as never} canManage canRequest={false} onChanged={() => {}} />)
    await screen.findByText(/Se exige/)
    expect(screen.queryByLabelText('Trabajo eléctrico')).toBeNull()
    void within
  })
})
