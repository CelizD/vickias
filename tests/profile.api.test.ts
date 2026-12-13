import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ rows: [{ id: 'me' }] as unknown[], updated: null as unknown, user: { id: 'me', email: 'yo@example.com' } as { id: string; email: string } | null }))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: state.user }, error: null }) },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { email: 'yo@example.com', full_name: 'Ana' }, error: null }) }) }),
      update: (v: unknown) => { state.updated = v; return { eq: () => ({ select: async () => ({ data: state.rows, error: null }) }) } },
    }),
  },
}))
import { getMyProfile, updateMyName } from '../src/lib/api'

describe('perfil (api)', () => {
  it('lee el perfil propio', async () => {
    expect(await getMyProfile()).toEqual({ id: 'me', email: 'yo@example.com', fullName: 'Ana' })
  })
  it('recorta el nombre y solo envía full_name', async () => {
    await updateMyName('  Ana Pérez  ')
    expect(state.updated).toEqual({ full_name: 'Ana Pérez' })
  })
  it('rechaza nombres vacíos, de 1 carácter o de más de 120', async () => {
    for (const n of ['', ' ', 'A', 'x'.repeat(121)]) await expect(updateMyName(n)).rejects.toThrow('entre 2 y 120')
  })
  it('límites válidos: 2 y 120', async () => {
    await updateMyName('Al')
    await updateMyName('x'.repeat(120))
  })
  it('avisa si no se actualizó ninguna fila', async () => {
    state.rows = []
    await expect(updateMyName('Ana')).rejects.toThrow('No se pudo guardar')
    state.rows = [{ id: 'me' }]
  })
  it('sin sesión falla', async () => {
    state.user = null
    await expect(updateMyName('Ana')).rejects.toThrow('No hay sesión')
    await expect(getMyProfile()).rejects.toThrow('No hay sesión')
  })
})
