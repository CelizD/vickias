import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]>, result: {} as Record<string, { data: unknown; error: { message: string } | null }> }))
vi.mock('../src/lib/supabase', () => ({
  supabase: { rpc: async (n: string, a: unknown) => { h.calls.push([n, a]); return h.result[n] ?? { data: null, error: null } } },
}))
import { addAvailability, cancelShift, createShift, listSchedule, removeAvailability } from '../src/lib/api'

beforeEach(() => { h.calls.length = 0; h.result = {} })
describe('turnos (api)', () => {
  it('lista con tenant y rango', async () => {
    h.result.list_schedule = { data: [{ id: 'a' }], error: null }
    expect(await listSchedule('t1', '2026-12-14', '2026-12-20')).toHaveLength(1)
    expect(h.calls[0]).toEqual(['list_schedule', { p_tenant: 't1', p_from: '2026-12-14', p_to: '2026-12-20' }])
    h.result.list_schedule = { data: null, error: null }
    expect(await listSchedule('t1', 'a', 'b')).toEqual([])
    h.result.list_schedule = { data: null, error: { message: 'Sin acceso' } }
    await expect(listSchedule('t1', 'a', 'b')).rejects.toThrow(/Sin acceso/)
  })
  it('crea un turno con todos los parámetros y devuelve el id', async () => {
    h.result.create_shift = { data: 's1', error: null }
    expect(await createShift({ memberId: 'm1', start: '2026-12-14T08:00', end: '2026-12-14T16:00', workId: 'w1', location: 'Nave', notes: 'n' })).toBe('s1')
    expect(h.calls[0]).toEqual(['create_shift', { p_member: 'm1', p_starts: '2026-12-14T08:00', p_ends: '2026-12-14T16:00', p_work: 'w1', p_location: 'Nave', p_notes: 'n' }])
    await createShift({ memberId: 'm1', start: '2026-12-14T08:00', end: '2026-12-14T16:00' })
    expect(h.calls[1][1]).toMatchObject({ p_work: null, p_location: '', p_notes: '' })
  })
  it('no llama al servidor si el turno no valida; propaga el error del servidor', async () => {
    await expect(createShift({ memberId: 'm1', start: '2026-12-14T16:00', end: '2026-12-14T08:00' })).rejects.toThrow(/posterior/)
    expect(h.calls).toHaveLength(0)
    h.result.create_shift = { data: null, error: { message: 'La persona ya tiene un turno que se cruza con ese horario' } }
    await expect(createShift({ memberId: 'm1', start: '2026-12-14T08:00', end: '2026-12-14T16:00' })).rejects.toThrow(/se cruza/)
  })
  it('cancela con el motivo', async () => {
    await cancelShift('s1', 'Obra suspendida')
    expect(h.calls[0]).toEqual(['cancel_shift', { p_shift: 's1', p_reason: 'Obra suspendida' }])
    h.result.cancel_shift = { data: null, error: { message: 'El turno ya está cancelado' } }
    await expect(cancelShift('s1', '')).rejects.toThrow(/cancelado/)
  })
  it('registra no disponible y devuelve los turnos afectados', async () => {
    h.result.add_availability_block = { data: { id: 'b1', affected_shifts: 2 }, error: null }
    expect(await addAvailability({ memberId: 'm1', from: '2026-12-14', to: '2026-12-16', kind: 'sick', note: 'Gripe' })).toEqual({ id: 'b1', affected_shifts: 2 })
    expect(h.calls[0]).toEqual(['add_availability_block', { p_member: 'm1', p_from: '2026-12-14', p_to: '2026-12-16', p_kind: 'sick', p_note: 'Gripe' }])
    await addAvailability({ memberId: 'm1', from: '2026-12-14', to: '2026-12-16', kind: 'other' })
    expect(h.calls[1][1]).toMatchObject({ p_note: '' })
  })
  it('no llama al servidor si el periodo no valida; propaga el error', async () => {
    await expect(addAvailability({ memberId: 'm1', from: '2026-12-16', to: '2026-12-14', kind: 'other' })).rejects.toThrow(/anterior/)
    expect(h.calls).toHaveLength(0)
    h.result.add_availability_block = { data: null, error: { message: 'No tienes permiso para registrar la disponibilidad de esta persona' } }
    await expect(addAvailability({ memberId: 'm1', from: '2026-12-14', to: '2026-12-16', kind: 'other' })).rejects.toThrow(/permiso/)
  })
  it('quita un periodo', async () => {
    await removeAvailability('b1')
    expect(h.calls[0]).toEqual(['remove_availability_block', { p_block: 'b1' }])
    h.result.remove_availability_block = { data: null, error: { message: 'No tienes permiso para quitar este periodo' } }
    await expect(removeAvailability('b1')).rejects.toThrow(/permiso/)
  })
})
