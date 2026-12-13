// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RatingsPanel, stars } from '../src/components/RatingsPanel'

const a = vi.hoisted(() => ({ unratedWork: vi.fn(), ratingSummary: vi.fn(), listWorkRatings: vi.fn(), rateWork: vi.fn() }))
vi.mock('../src/lib/api', () => a)

const pending = [{ request_id: 'w1', title: 'Cambio de bomba', company_id: 'c1', company_name: 'Acme', completed_at: '2026-12-01T10:00:00Z' }]
const summary = [{ company_id: 'c1', company_name: 'Acme', ratings: 3, quality: 4.5, punctuality: 4, safety: 5, overall: 4.5 }]
const history = [{ id: 'r1', request_id: 'w0', title: 'Pintura', company_id: 'c1', company_name: 'Acme', quality: 4, punctuality: 5, safety: 3, comment: 'Muy bien', created_at: '2026-12-02T10:00:00Z' }]

beforeEach(() => {
  a.unratedWork.mockResolvedValue(pending)
  a.ratingSummary.mockResolvedValue(summary)
  a.listWorkRatings.mockResolvedValue(history)
})
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

describe('estrellas', () => {
  it('redondea y completa a 5', () => {
    expect(stars(4.5)).toBe('★★★★★'.slice(0, 5)) // 4.5 redondea a 5
    expect(stars(4.4)).toBe('★★★★☆')
    expect(stars(1)).toBe('★☆☆☆☆')
  })
})

describe('evaluaciones (personal que gestiona)', () => {
  it('muestra pendientes, resumen e historial', async () => {
    render(<RatingsPanel tenantId="t1" canManage />)
    expect(await screen.findByText('Cambio de bomba')).toBeTruthy()
    expect(screen.getByText('4.50')).toBeTruthy()
    expect(screen.getByText('3 evaluación(es)')).toBeTruthy()
    expect(screen.getByText('Muy bien')).toBeTruthy()
    expect(a.unratedWork).toHaveBeenCalledWith('t1')
  })
  it('guarda una evaluación con los tres criterios y el comentario, y recarga', async () => {
    a.rateWork.mockResolvedValue(undefined)
    render(<RatingsPanel tenantId="t1" canManage />)
    const card = (await screen.findByText('Cambio de bomba')).closest('li') as HTMLElement
    const [q, p, s] = within(card).getAllByRole('combobox')
    fireEvent.change(q, { target: { value: '4' } })
    fireEvent.change(p, { target: { value: '5' } })
    fireEvent.change(s, { target: { value: '3' } })
    fireEvent.change(within(card).getByLabelText(/Comentario/), { target: { value: 'Todo en orden' } })
    fireEvent.click(within(card).getByRole('button', { name: 'Guardar evaluación' }))
    await waitFor(() => expect(a.rateWork).toHaveBeenCalledWith('w1', { quality: 4, punctuality: 5, safety: 3, comment: 'Todo en orden' }))
    await waitFor(() => expect(a.unratedWork).toHaveBeenCalledTimes(2)) // recargó
  })
  it('muestra el error del servidor y no recarga', async () => {
    a.rateWork.mockRejectedValue(new Error('Las calificaciones van de 1 a 5.'))
    render(<RatingsPanel tenantId="t1" canManage />)
    const card = (await screen.findByText('Cambio de bomba')).closest('li') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Guardar evaluación' }))
    expect((await within(card).findByRole('alert')).textContent).toContain('1 a 5')
    expect(a.unratedWork).toHaveBeenCalledTimes(1)
  })
  it('sin pendientes lo dice; sin evaluaciones también', async () => {
    a.unratedWork.mockResolvedValue([])
    a.ratingSummary.mockResolvedValue([])
    a.listWorkRatings.mockResolvedValue([])
    render(<RatingsPanel tenantId="t1" canManage />)
    expect(await screen.findByText('No hay trabajos completados sin evaluar.')).toBeTruthy()
    expect(screen.getByText('Todavía no hay evaluaciones.')).toBeTruthy()
    expect(screen.getByText('Sin evaluaciones registradas.')).toBeTruthy()
  })
})

describe('evaluaciones (solo lectura)', () => {
  it('sin permiso para gestionar no pide ni muestra pendientes ni formularios', async () => {
    render(<RatingsPanel tenantId="t1" canManage={false} />)
    expect(await screen.findByText('Muy bien')).toBeTruthy()
    expect(a.unratedWork).not.toHaveBeenCalled()
    expect(screen.queryByText('Pendientes de evaluar')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Guardar evaluación' })).toBeNull()
  })
  it('avisa si no puede cargar', async () => {
    a.ratingSummary.mockRejectedValue(new Error('Sin acceso'))
    render(<RatingsPanel tenantId="t1" canManage={false} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Sin acceso')
  })
})
