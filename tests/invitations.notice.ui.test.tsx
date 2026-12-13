// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InvitationNotice } from '../src/components/InvitationNotice'

const a = vi.hoisted(() => ({ listMyInvitations: vi.fn(), acceptMyInvitation: vi.fn() }))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })
const inv = (o = {}) => ({ id: 'i1', tenant_name: 'Empresa A', kind: 'external', role: 'ext_admin', company_name: 'Acme', expires_at: '2026-12-20T00:00:00Z', ...o })

describe('aviso de invitación pendiente', () => {
  it('sin invitaciones no muestra nada', async () => {
    a.listMyInvitations.mockResolvedValue([])
    const { container } = render(<InvitationNotice onAccepted={() => {}} />)
    await waitFor(() => expect(a.listMyInvitations).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })
  it('si la consulta falla no estorba (no muestra error)', async () => {
    a.listMyInvitations.mockRejectedValue(new Error('migración pendiente'))
    const { container } = render(<InvitationNotice onAccepted={() => {}} />)
    await waitFor(() => expect(a.listMyInvitations).toHaveBeenCalled())
    expect(container.textContent).toBe('')
  })
  it('muestra empresa, proveedor y rol de la invitación', async () => {
    a.listMyInvitations.mockResolvedValue([inv()])
    render(<InvitationNotice onAccepted={() => {}} />)
    expect(await screen.findByText('Tienes una invitación pendiente')).toBeTruthy()
    expect(screen.getByText(/Empresa A · Acme/)).toBeTruthy()
    expect(screen.getByText('Responsable')).toBeTruthy()
  })
  it('varias invitaciones: cuenta y rol de personal', async () => {
    a.listMyInvitations.mockResolvedValue([inv(), inv({ id: 'i2', kind: 'member', role: 'coordinator', company_name: null, tenant_name: 'Empresa B' })])
    render(<InvitationNotice onAccepted={() => {}} />)
    expect(await screen.findByText('Tienes 2 invitaciones pendientes')).toBeTruthy()
    expect(screen.getByText('Coordinador')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Aceptar invitación' })).toHaveLength(2)
  })
  it('aceptar llama al servidor con el id, recarga la lista y avisa a la app', async () => {
    a.listMyInvitations.mockResolvedValueOnce([inv()]).mockResolvedValue([])
    a.acceptMyInvitation.mockResolvedValue(undefined)
    const done = vi.fn()
    render(<InvitationNotice onAccepted={done} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar invitación' }))
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(a.acceptMyInvitation).toHaveBeenCalledWith('i1')
    await waitFor(() => expect(screen.queryByText('Tienes una invitación pendiente')).toBeNull())
  })
  it('si falla muestra el motivo, no avisa a la app y la invitación sigue ahí', async () => {
    a.listMyInvitations.mockResolvedValue([inv()])
    a.acceptMyInvitation.mockRejectedValue(new Error('Confirma tu correo para aceptar la invitación'))
    const done = vi.fn()
    render(<InvitationNotice onAccepted={done} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar invitación' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Confirma tu correo/)
    expect(done).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Aceptar invitación' })).toBeTruthy()
  })
})
