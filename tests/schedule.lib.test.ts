import { describe, expect, it } from 'vitest'
import { addDays, buildGrid, checkAvailability, checkShift, entryDays, entryLabel, hm, isoDay, weekDays, weekStart, type ScheduleEntry } from '../src/lib/schedule'

const e = (o: Partial<ScheduleEntry> = {}): ScheduleEntry => ({
  entry: 'shift', id: 'e1', member_id: 'm1', member_name: 'Luis', company_id: 'c1', company_name: 'Acme', starts_at: '2026-12-14T08:00:00', ends_at: '2026-12-14T16:00:00',
  status: 'scheduled', kind: null, note: null, work_title: null, location: '', conflict: false, can_edit: false, ...o,
})

describe('fechas', () => {
  it('isoDay y addDays cruzan mes y año', () => {
    expect(isoDay(new Date(2026, 0, 5))).toBe('2026-01-05')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2026-12-14', 0)).toBe('2026-12-14')
  })
  it('la semana empieza en lunes', () => {
    expect(weekStart('2026-12-14')).toBe('2026-12-14') // lunes
    expect(weekStart('2026-12-20')).toBe('2026-12-14') // domingo
    expect(weekStart('2026-12-17')).toBe('2026-12-14')
    expect(weekStart('2026-12-21')).toBe('2026-12-21')
    expect(weekDays('2026-12-28')).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'])
  })
  it('hm toma la hora y minutos', () => { expect(hm('2026-12-14T08:05:00')).toBe('08:05'); expect(hm('2026-12-14 17:30:00')).toBe('17:30') })
})
describe('entryDays', () => {
  it('un turno de un día toca un día', () => expect(entryDays(e())).toEqual(['2026-12-14']))
  it('un turno nocturno toca dos días', () => expect(entryDays(e({ starts_at: '2026-12-14T22:00:00', ends_at: '2026-12-15T06:00:00' }))).toEqual(['2026-12-14', '2026-12-15']))
  it('un turno que termina justo a medianoche no toca el día siguiente', () => expect(entryDays(e({ starts_at: '2026-12-14T16:00:00', ends_at: '2026-12-15T00:00:00' }))).toEqual(['2026-12-14']))
  it('un periodo (fin exclusivo) toca todos sus días', () => {
    expect(entryDays(e({ entry: 'block', starts_at: '2026-12-14T00:00:00', ends_at: '2026-12-17T00:00:00' }))).toEqual(['2026-12-14', '2026-12-15', '2026-12-16'])
    expect(entryDays(e({ entry: 'block', starts_at: '2026-12-14T00:00:00', ends_at: '2026-12-15T00:00:00' }))).toEqual(['2026-12-14'])
  })
  it('acepta el formato con espacio', () => expect(entryDays(e({ starts_at: '2026-12-14 22:00:00', ends_at: '2026-12-15 06:00:00' }))).toEqual(['2026-12-14', '2026-12-15']))
})
describe('entryLabel', () => {
  it('turno con y sin lugar', () => {
    expect(entryLabel(e())).toBe('08:00–16:00')
    expect(entryLabel(e({ location: 'Nave 3' }))).toBe('08:00–16:00 Nave 3')
  })
  it('periodo con y sin motivo visible', () => {
    expect(entryLabel(e({ entry: 'block', kind: null }))).toBe('No disponible')
    expect(entryLabel(e({ entry: 'block', kind: 'sick' }))).toBe('No disponible (Incapacidad)')
    expect(entryLabel(e({ entry: 'block', kind: 'vacation' }))).toBe('No disponible (Vacaciones)')
  })
})
describe('buildGrid', () => {
  const days = weekDays('2026-12-14')
  it('una fila por persona aunque no tenga nada, ordenadas por nombre', () => {
    const g = buildGrid([], [{ id: 'b', name: 'Zoe' }, { id: 'a', name: 'Álvaro' }], days)
    expect(g.map((r) => r.person.name)).toEqual(['Álvaro', 'Zoe'])
    expect(g[0].cells).toHaveLength(7)
    expect(g[0].cells.every((c) => c.length === 0)).toBe(true)
  })
  it('agrega a quien solo aparece en la agenda', () => {
    const g = buildGrid([e({ member_id: 'x', member_name: 'Nuevo' }), e({ id: 'e2', member_id: 'y', member_name: '' })], [], days)
    expect(g.map((r) => r.person.name).sort()).toEqual(['(sin nombre)', 'Nuevo'])
  })
  it('coloca cada entrada en sus días y ordena periodos primero y luego por hora', () => {
    const night = e({ id: 'n', starts_at: '2026-12-15T22:00:00', ends_at: '2026-12-16T06:00:00' })
    const early = e({ id: 'a', starts_at: '2026-12-16T06:00:00', ends_at: '2026-12-16T12:00:00' })
    const late = e({ id: 'z', starts_at: '2026-12-16T14:00:00', ends_at: '2026-12-16T18:00:00' })
    const blk = e({ id: 'b', entry: 'block', starts_at: '2026-12-16T00:00:00', ends_at: '2026-12-18T00:00:00' })
    const [row] = buildGrid([late, night, early, blk], [{ id: 'm1', name: 'Luis' }], days)
    expect(row.cells[0]).toEqual([])
    expect(row.cells[1].map((x) => x.id)).toEqual(['n'])
    expect(row.cells[2].map((x) => x.id)).toEqual(['b', 'n', 'a', 'z'])
    expect(row.cells[3].map((x) => x.id)).toEqual(['b'])
    expect(row.cells[4]).toEqual([])
  })
  it('ignora lo que cae fuera de la semana', () => {
    const [row] = buildGrid([e({ starts_at: '2026-12-30T08:00:00', ends_at: '2026-12-30T16:00:00' })], [{ id: 'm1', name: 'Luis' }], days)
    expect(row.cells.flat()).toHaveLength(0)
  })
})
describe('checkShift', () => {
  const ok = { memberId: 'm1', start: '2026-12-14T08:00', end: '2026-12-14T16:00' }
  it('acepta un turno válido, nocturno y de exactamente 16 horas', () => {
    expect(checkShift(ok)).toBeNull()
    expect(checkShift({ ...ok, start: '2026-12-14T22:00', end: '2026-12-15T06:00' })).toBeNull()
    expect(checkShift({ ...ok, start: '2026-12-14T06:00', end: '2026-12-14T22:00' })).toBeNull()
  })
  it('rechaza lo inválido', () => {
    expect(checkShift({ ...ok, memberId: '' })).toMatch(/persona/)
    expect(checkShift({ ...ok, start: '' })).toMatch(/entrada y la salida/)
    expect(checkShift({ ...ok, end: '' })).toMatch(/entrada y la salida/)
    expect(checkShift({ ...ok, start: 'x', end: 'y' })).toMatch(/no son válidas/)
    expect(checkShift({ ...ok, end: '2026-12-14T08:00' })).toMatch(/posterior/)
    expect(checkShift({ ...ok, end: '2026-12-14T07:00' })).toMatch(/posterior/)
    expect(checkShift({ ...ok, start: '2026-12-14T06:00', end: '2026-12-14T22:01' })).toMatch(/16 horas/)
    expect(checkShift({ ...ok, location: 'x'.repeat(201) })).toMatch(/lugar/)
    expect(checkShift({ ...ok, notes: 'x'.repeat(501) })).toMatch(/notas/)
    expect(checkShift({ ...ok, location: 'x'.repeat(200), notes: 'x'.repeat(500) })).toBeNull()
  })
})
describe('checkAvailability', () => {
  const ok = { memberId: 'm1', from: '2026-12-14', to: '2026-12-16' }
  it('acepta un día, varios y hasta 365 días', () => {
    expect(checkAvailability(ok)).toBeNull()
    expect(checkAvailability({ ...ok, to: ok.from })).toBeNull()
    expect(checkAvailability({ ...ok, from: '2026-01-01', to: '2027-01-01' })).toBeNull()
  })
  it('rechaza lo inválido', () => {
    expect(checkAvailability({ ...ok, memberId: '' })).toMatch(/persona/)
    expect(checkAvailability({ ...ok, from: '' })).toMatch(/desde cuándo/)
    expect(checkAvailability({ ...ok, to: '' })).toMatch(/desde cuándo/)
    expect(checkAvailability({ ...ok, to: '2026-12-13' })).toMatch(/anterior/)
    expect(checkAvailability({ ...ok, from: '2026-01-01', to: '2027-01-02' })).toMatch(/365/)
    expect(checkAvailability({ ...ok, note: 'x'.repeat(301) })).toMatch(/nota/)
    expect(checkAvailability({ ...ok, note: 'x'.repeat(300) })).toBeNull()
  })
})
