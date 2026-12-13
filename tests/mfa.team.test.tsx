// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const a = vi.hoisted(() => ({ listTeam: vi.fn(), listInvitations: vi.fn(), revokeInvitation: vi.fn(), tenant2faStatus: vi.fn(), setTenant2faRequired: vi.fn() }))
vi.mock('../src/lib/api', () => a)
vi.mock('../src/components/InviteBox', () => ({ InviteBox: () => null }))
import { TeamPanel } from '../src/components/TeamPanel'

const status = (o = {}) => ({ required: false, staff_total: 3, staff_enrolled: 1, externals_total: 5, externals_enrolled: 2, ...o })
beforeEach(() => { a.listTeam.mockResolvedValue([]); a.listInvitations.mockResolvedValue([]); a.tenant2faStatus.mockResolvedValue(status()) })
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

describe('exigir 2FA (panel del equipo)', () => {
  it('el admin ve el estado con conteos y puede exigirla', async () => {
    a.setTenant2faRequired.mockResolvedValue(undefined)
    render(<TeamPanel tenant={{ id: 't1', name: 'T' }} isAdmin />)
    expect(await screen.findByText(/Opcional/)).toBeTruthy()
    expect(screen.getByText(/Equipo: 1 de 3.*Proveedores: 2 de 5/)).toBeTruthy()
    a.tenant2faStatus.mockResolvedValue(status({ required: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Exigirla a todos' }))
    await waitFor(() => expect(a.setTenant2faRequired).toHaveBeenCalledWith('t1', true))
    expect(await screen.findByText(/Exigida/)).toBeTruthy()
    a.tenant2faStatus.mockResolvedValue(status())
    fireEvent.click(screen.getByRole('button', { name: 'Dejar de exigirla' }))
    await waitFor(() => expect(a.setTenant2faRequired).toHaveBeenLastCalledWith('t1', false))
  })
  it('si el servidor lo rechaza (no tiene la suya activa), lo muestra', async () => {
    a.setTenant2faRequired.mockRejectedValue(new Error('Activa primero tu propia verificación en dos pasos'))
    render(<TeamPanel tenant={{ id: 't1', name: 'T' }} isAdmin />)
    fireEvent.click(await screen.findByRole('button', { name: 'Exigirla a todos' }))
    expect(await screen.findByText(/Activa primero/)).toBeTruthy()
  })
  it('quien no es admin no ve ni consulta nada de esto', async () => {
    render(<TeamPanel tenant={{ id: 't1', name: 'T' }} isAdmin={false} />)
    await waitFor(() => expect(a.listTeam).toHaveBeenCalled())
    expect(screen.queryByText('Verificación en dos pasos')).toBeNull()
    expect(a.tenant2faStatus).not.toHaveBeenCalled()
  })
})
