// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ScheduleTab, SchedulePanel } from '../src/components/SchedulePanel'

const a = vi.hoisted(() => ({ listSchedule: vi.fn(), createShift: vi.fn(), cancelShift: vi.fn(), addAvailability: vi.fn(), removeAvailability: vi.fn(), listExternalPeople: vi.fn() }))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))

const entry = (o = {}) => ({
  entry: 'shift', id: 's1', member_id: 'm1', member_name: 'Luis', company_id: 'c1', company_name: 'Acme', starts_at: '2026-12-16T08:00:00', ends_at: '2026-12-16T16:00:00',
  status: 'scheduled', kind: null, note: null, work_title: null, location: 'Nave 3', conflict: false, can_edit: true, ...o,
})
const people = [{ id: 'm1', name: 'Luis' }, { id: 'm2', name: 'Ana' }]

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 16, 12, 0, 0))
  a.listSchedule.mockResolvedValue([entry()])
})
afterEach(() => { cleanup(); vi.useRealTimers(); Object.values(a).forEach((f) => f.mockReset()) })

describe('agenda semanal', () => {
  it('muestra la semana actual (lunes a domingo), personas y turnos', async () => {
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock={false} />)
    expect(await screen.findByRole('button', { name: /Luis: 08:00–16:00 Nave 3/ })).toBeTruthy()
    expect(a.listSchedule).toHaveBeenCalledWith('t1', '2026-12-14', '2026-12-20')
    expect(screen.getByText('2026-12-14 al 2026-12-20')).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'lun 14/12' })).toBeTruthy()
    expect(screen.getByRole('columnheader', { name: 'dom 20/12' })).toBeTruthy()
    expect(screen.getByRole('rowheader', { name: 'Ana' })).toBeTruthy() // sin turnos, pero aparece
    // el turno está en la columna del miércoles
    const row = screen.getByRole('rowheader', { name: 'Luis' }).closest('tr') as HTMLElement
    const cells = within(row).getAllByRole('cell')
    expect(within(cells[2]).getByRole('button')).toBeTruthy()
    expect(cells.filter((c) => c.querySelector('button'))).toHaveLength(1)
  })
  it('navega entre semanas y vuelve a esta semana', async () => {
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock={false} />)
    await screen.findByText('Luis')
    fireEvent.click(screen.getByRole('button', { name: 'Semana siguiente' }))
    await waitFor(() => expect(a.listSchedule).toHaveBeenLastCalledWith('t1', '2026-12-21', '2026-12-27'))
    fireEvent.click(screen.getByRole('button', { name: 'Semana anterior' }))
    fireEvent.click(screen.getByRole('button', { name: 'Semana anterior' }))
    await waitFor(() => expect(a.listSchedule).toHaveBeenLastCalledWith('t1', '2026-12-07', '2026-12-13'))
    fireEvent.click(screen.getByRole('button', { name: 'Esta semana' }))
    await waitFor(() => expect(a.listSchedule).toHaveBeenLastCalledWith('t1', '2026-12-14', '2026-12-20'))
  })
  it('un turno nocturno aparece en los dos días; un periodo, en todos los suyos', async () => {
    a.listSchedule.mockResolvedValue([
      entry({ id: 'n', starts_at: '2026-12-14T22:00:00', ends_at: '2026-12-15T06:00:00', location: '' }),
      entry({ id: 'b', entry: 'block', member_id: 'm2', member_name: 'Ana', starts_at: '2026-12-17T00:00:00', ends_at: '2026-12-19T00:00:00', status: 'unavailable', kind: 'vacation', can_edit: false, location: '' }),
    ])
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock={false} />)
    expect(await screen.findAllByRole('button', { name: /Luis: 22:00–06:00/ })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /Ana: No disponible \(Vacaciones\)/ })).toHaveLength(2)
  })
  it('sin tipo visible muestra solo "No disponible"', async () => {
    a.listSchedule.mockResolvedValue([entry({ entry: 'block', status: 'unavailable', kind: null, can_edit: false, location: '' })])
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock={false} />)
    expect(await screen.findByRole('button', { name: 'Luis: No disponible' })).toBeTruthy()
  })
  it('un turno cancelado se marca y no se puede abrir; uno sin permiso tampoco', async () => {
    a.listSchedule.mockResolvedValue([entry({ status: 'cancelled' }), entry({ id: 's2', starts_at: '2026-12-17T08:00:00', ends_at: '2026-12-17T16:00:00', can_edit: false })])
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    const cancelled = await screen.findByRole('button', { name: /\(cancelado\)/ })
    expect((cancelled as HTMLButtonElement).disabled).toBe(true)
    const noPerm = screen.getAllByRole('button').find((b) => b.getAttribute('aria-label')?.includes('Luis') && !b.getAttribute('aria-label')?.includes('cancelado')) as HTMLButtonElement
    expect(noPerm.disabled).toBe(true)
  })
  it('avisa cuántos turnos activos caen en días no disponibles', async () => {
    a.listSchedule.mockResolvedValue([entry({ conflict: true }), entry({ id: 's2', conflict: true, status: 'cancelled' }), entry({ id: 's3', conflict: false })])
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock={false} />)
    expect((await screen.findByRole('alert')).textContent).toMatch(/1 turno\(s\) caen en días no disponibles/)
    expect(screen.getAllByRole('button', { name: /\(conflicto\)/ })).toHaveLength(1)
  })
  it('sin conflictos no hay alerta; sin personas lo dice; el error de carga se muestra', async () => {
    a.listSchedule.mockResolvedValue([])
    const { unmount } = render(<SchedulePanel tenantId="t1" people={[]} canSchedule canBlock />)
    expect(await screen.findByText('No hay personas para mostrar.')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Programar turno' })).toBeNull() // sin personas no hay a quién programar
    unmount()
    a.listSchedule.mockRejectedValue(new Error('Sin acceso'))
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock={false} />)
    expect(await screen.findByText('Sin acceso')).toBeTruthy()
  })
})

describe('programar turno', () => {
  const fill = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Programar turno' }))
    fireEvent.change(screen.getByLabelText('Persona'), { target: { value: 'm2' } })
    fireEvent.change(screen.getByLabelText('Entrada'), { target: { value: '2026-12-18T08:00' } })
    fireEvent.change(screen.getByLabelText('Salida'), { target: { value: '2026-12-18T16:00' } })
    fireEvent.change(screen.getByLabelText(/Lugar/), { target: { value: 'Nave 9' } })
    fireEvent.change(screen.getByLabelText(/Notas/), { target: { value: 'Traer EPP' } })
  }
  it('solo se ofrece a quien puede programar', async () => {
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock />)
    await screen.findByText('Luis')
    expect(screen.queryByRole('button', { name: 'Programar turno' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Marcar no disponible' })).toBeTruthy()
  })
  it('envía los datos, avisa y recarga', async () => {
    a.createShift.mockResolvedValue('s9')
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar turno' }))
    await waitFor(() => expect(a.createShift).toHaveBeenCalledWith({ memberId: 'm2', start: '2026-12-18T08:00', end: '2026-12-18T16:00', location: 'Nave 9', notes: 'Traer EPP' }))
    expect(await screen.findByText('Turno programado.')).toBeTruthy()
    await waitFor(() => expect(a.listSchedule).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Guardar turno' })).toBeNull() // el formulario se cierra
  })
  it('por omisión programa a la primera persona', async () => {
    a.createShift.mockResolvedValue('s9')
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Programar turno' }))
    fireEvent.change(screen.getByLabelText('Entrada'), { target: { value: '2026-12-18T08:00' } })
    fireEvent.change(screen.getByLabelText('Salida'), { target: { value: '2026-12-18T16:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar turno' }))
    await waitFor(() => expect(a.createShift).toHaveBeenCalledWith(expect.objectContaining({ memberId: 'm1' })))
  })
  it('muestra el error del servidor y mantiene el formulario', async () => {
    a.createShift.mockRejectedValue(new Error('La persona ya tiene un turno que se cruza con ese horario'))
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar turno' }))
    expect(await screen.findByText(/se cruza con ese horario/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Guardar turno' })).toBeTruthy()
    expect(a.listSchedule).toHaveBeenCalledTimes(1)
  })
  it('Cancelar cierra el formulario sin enviar', async () => {
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('button', { name: 'Guardar turno' })).toBeNull()
    expect(a.createShift).not.toHaveBeenCalled()
  })
})

describe('marcar no disponible', () => {
  const fill = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar no disponible' }))
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-21' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-23' } })
    fireEvent.change(screen.getByLabelText('Motivo'), { target: { value: 'sick' } })
    fireEvent.change(screen.getByLabelText(/Nota/), { target: { value: 'Gripe' } })
  }
  it('envía el periodo y recarga', async () => {
    a.addAvailability.mockResolvedValue({ id: 'b1', affected_shifts: 0 })
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock />)
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(a.addAvailability).toHaveBeenCalledWith({ memberId: 'm1', from: '2026-12-21', to: '2026-12-23', kind: 'sick', note: 'Gripe' }))
    expect(await screen.findByText('Registrado.')).toBeTruthy()
    await waitFor(() => expect(a.listSchedule).toHaveBeenCalledTimes(2))
  })
  it('avisa cuando hay turnos afectados', async () => {
    a.addAvailability.mockResolvedValue({ id: 'b1', affected_shifts: 2 })
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock />)
    await fill()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/Hay 2 turno\(s\) programado\(s\) en esas fechas; se avisó al personal/)).toBeTruthy()
  })
  it('explica quién ve el motivo y muestra el error del servidor', async () => {
    a.addAvailability.mockRejectedValue(new Error('Ya hay un periodo no disponible que se cruza con esas fechas'))
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock />)
    await fill()
    expect(screen.getByText(/solo la persona y su responsable/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect(await screen.findByText(/se cruza con esas fechas/)).toBeTruthy()
    expect(a.listSchedule).toHaveBeenCalledTimes(1)
  })
})

describe('abrir una entrada', () => {
  it('cancela un turno con motivo y recarga', async () => {
    a.cancelShift.mockResolvedValue(undefined)
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /Luis: 08:00–16:00/ }))
    fireEvent.change(screen.getByLabelText(/Motivo de la cancelación/), { target: { value: 'Obra suspendida' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar turno' }))
    await waitFor(() => expect(a.cancelShift).toHaveBeenCalledWith('s1', 'Obra suspendida'))
    expect(await screen.findByText('Turno cancelado.')).toBeTruthy()
    await waitFor(() => expect(a.listSchedule).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('button', { name: 'Cancelar turno' })).toBeNull()
  })
  it('muestra el trabajo del turno y el error al cancelar', async () => {
    a.listSchedule.mockResolvedValue([entry({ work_title: 'Cambio de bomba' })])
    a.cancelShift.mockRejectedValue(new Error('El turno ya está cancelado'))
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /Luis: 08:00–16:00/ }))
    expect(screen.getByText('Trabajo: Cambio de bomba')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar turno' }))
    expect(await screen.findByText('El turno ya está cancelado')).toBeTruthy()
  })
  it('quita un periodo y muestra la nota solo si viene', async () => {
    a.listSchedule.mockResolvedValue([entry({ entry: 'block', id: 'b1', status: 'unavailable', kind: 'sick', note: 'Gripe fuerte', location: '' })])
    a.removeAvailability.mockResolvedValue(undefined)
    render(<SchedulePanel tenantId="t1" people={people} canSchedule={false} canBlock />)
    fireEvent.click(await screen.findByRole('button', { name: /No disponible \(Incapacidad\)/ }))
    expect(screen.getByText('Gripe fuerte')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Quitar periodo' }))
    await waitFor(() => expect(a.removeAvailability).toHaveBeenCalledWith('b1'))
    expect(await screen.findByText('Periodo quitado.')).toBeTruthy()
  })
  it('Cerrar oculta el detalle', async () => {
    render(<SchedulePanel tenantId="t1" people={people} canSchedule canBlock={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /Luis: 08:00–16:00/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByRole('button', { name: 'Cancelar turno' })).toBeNull()
  })
})

describe('ScheduleTab según quién lo usa', () => {
  const ext = (id: string, name: string, company: string, role: string, status = 'active') => ({ id, user_id: `u-${id}`, external_company_id: company, role, status, name, email: '' })
  beforeEach(() => {
    a.listExternalPeople.mockResolvedValue([
      ext('m1', 'Luis', 'c1', 'ext_technician'), ext('m2', 'Pedro', 'c1', 'ext_admin'), ext('m3', 'Visor', 'c1', 'ext_viewer'),
      ext('m4', 'Baja', 'c1', 'ext_technician', 'disabled'), ext('m5', 'Otro', 'c2', 'ext_technician'),
    ])
    a.listSchedule.mockResolvedValue([])
  })
  const names = () => screen.queryAllByRole('rowheader').map((x) => x.textContent)
  it('personal: ve a las personas activas que trabajan, con su proveedor; programa si gestiona', async () => {
    render(<ScheduleTab tenantId="t1" mode="staff" canManage companies={[{ id: 'c1', name: 'Acme' }, { id: 'c2', name: 'Beta' }]} />)
    await screen.findByRole('button', { name: 'Programar turno' })
    expect(names()).toEqual(['Luis (Acme)', 'Otro (Beta)', 'Pedro (Acme)'])
    expect(screen.queryByRole('button', { name: 'Marcar no disponible' })).toBeNull() // el personal no marca disponibilidad ajena
  })
  it('personal que solo mira no programa', async () => {
    render(<ScheduleTab tenantId="t1" mode="staff" canManage={false} companies={[]} />)
    await screen.findAllByRole('rowheader')
    expect(screen.queryByRole('button', { name: 'Programar turno' })).toBeNull()
    expect(names()).toEqual(['Luis', 'Otro', 'Pedro'])
  })
  it('responsable: su equipo, programa y marca', async () => {
    render(<ScheduleTab tenantId="t1" mode="lead" companyId="c1" companies={[{ id: 'c1', name: 'Acme' }]} />)
    await screen.findByRole('button', { name: 'Programar turno' })
    expect(names()).toEqual(['Luis', 'Pedro'])
    expect(screen.getByRole('button', { name: 'Marcar no disponible' })).toBeTruthy()
  })
  it('técnico: solo marca lo suyo, sin pedir al equipo', async () => {
    render(<ScheduleTab tenantId="t1" mode="self" companyId="c1" selfMemberId="m1" />)
    await screen.findByRole('button', { name: 'Marcar no disponible' })
    expect(a.listExternalPeople).not.toHaveBeenCalled()
    expect(names()).toEqual(['Yo'])
    expect(screen.queryByRole('button', { name: 'Programar turno' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Marcar no disponible' }))
    expect(screen.queryByLabelText('Persona')).toBeTruthy()
  })
  it('lector: solo consulta', async () => {
    a.listSchedule.mockResolvedValue([entry({ can_edit: false })])
    render(<ScheduleTab tenantId="t1" mode="viewer" companyId="c1" selfMemberId="m3" />)
    await screen.findByRole('button', { name: /Luis/ })
    expect(a.listExternalPeople).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Programar turno' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Marcar no disponible' })).toBeNull()
  })
  it('muestra el error al cargar a las personas', async () => {
    a.listExternalPeople.mockRejectedValue(new Error('Sin acceso'))
    render(<ScheduleTab tenantId="t1" mode="staff" canManage />)
    expect(await screen.findByText('Sin acceso')).toBeTruthy()
  })
})
