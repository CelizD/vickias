// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OperatorPage } from '../src/pages/OperatorPage'

const a = vi.hoisted(() => ({
  isPlatformOperator: vi.fn(), operatorOverview: vi.fn(), operatorPlans: vi.fn(), operatorDeletionRequests: vi.fn(),
  operatorUpdatePlan: vi.fn(), operatorUpdateSubscription: vi.fn(), exportMyData: vi.fn(), getMyProfile: vi.fn(),
}))
vi.mock('../src/lib/api', () => a)
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ session: { user: { id: 'op', email: 'op@x.com' } }, signOut: vi.fn() }) }))

afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

function setup(isOp: boolean, deletions: unknown[]) {
  a.isPlatformOperator.mockResolvedValue(isOp)
  a.operatorOverview.mockResolvedValue([])
  a.operatorPlans.mockResolvedValue([])
  a.operatorDeletionRequests.mockResolvedValue(deletions)
  render(<MemoryRouter><OperatorPage /></MemoryRouter>)
}

describe('consola del operador: bajas de cuenta', () => {
  it('lista las solicitudes pendientes con correo, motivo e instrucción', async () => {
    setup(true, [
      { id: '1', email: 'ana@x.com', reason: 'me voy', requested_at: '2026-12-13T10:00:00Z' },
      { id: '2', email: 'beto@x.com', reason: '', requested_at: '2026-12-12T10:00:00Z' },
    ])
    expect(await screen.findByText('ana@x.com')).toBeTruthy()
    expect(screen.getByText('me voy')).toBeTruthy()
    expect(screen.getByText('Sin motivo')).toBeTruthy()
    expect(screen.getByText(/Authentication → Users/)).toBeTruthy()
  })
  it('sin solicitudes lo dice', async () => {
    setup(true, [])
    expect(await screen.findByText('No hay solicitudes pendientes.')).toBeTruthy()
  })
  it('quien no es operador no consulta las solicitudes', async () => {
    setup(false, [{ id: '1', email: 'ana@x.com', reason: '', requested_at: 'x' }])
    expect(await screen.findByText(/No tienes acceso/)).toBeTruthy()
    expect(a.operatorDeletionRequests).not.toHaveBeenCalled()
  })
})
