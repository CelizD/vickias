// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../src/components/Shell'

const getMyProfile = vi.hoisted(() => vi.fn())
const updateMyName = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/api', () => ({ exportMyData: vi.fn(), getMyProfile, updateMyName }))
vi.mock('../src/lib/auth', () => ({
  useAuth: () => ({ session: { user: { id: 'me', email: 'yo@example.com' } }, signOut: vi.fn() }),
}))

afterEach(() => {
  cleanup()
  getMyProfile.mockReset()
  updateMyName.mockReset()
})

function open() {
  render(<Shell title="Panel"><p>contenido</p></Shell>)
  fireEvent.click(screen.getByRole('button', { name: 'Mi perfil' }))
}

describe('Mi perfil', () => {
  it('no se muestra hasta pulsar el botón', () => {
    render(<Shell title="Panel"><p>x</p></Shell>)
    expect(screen.queryByLabelText('Mi perfil')).toBeNull()
    expect(getMyProfile).not.toHaveBeenCalled()
  })
  it('carga correo (solo lectura) y nombre', async () => {
    getMyProfile.mockResolvedValue({ id: 'me', email: 'yo@example.com', fullName: 'Ana Pérez' })
    open()
    const name = (await screen.findByDisplayValue('Ana Pérez')) as HTMLInputElement
    expect(name.disabled).toBe(false)
    const email = screen.getByDisplayValue('yo@example.com') as HTMLInputElement
    expect(email.readOnly).toBe(true)
    expect(email.disabled).toBe(true)
  })
  it('guarda el nombre y lo confirma', async () => {
    getMyProfile.mockResolvedValue({ id: 'me', email: 'yo@example.com', fullName: 'Ana' })
    updateMyName.mockResolvedValue(undefined)
    open()
    const name = await screen.findByDisplayValue('Ana')
    fireEvent.change(name, { target: { value: 'Ana Pérez' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(updateMyName).toHaveBeenCalledWith('Ana Pérez'))
    expect((await screen.findByRole('status')).textContent).toContain('Perfil guardado')
  })
  it('muestra el error si falla al guardar', async () => {
    getMyProfile.mockResolvedValue({ id: 'me', email: 'yo@example.com', fullName: 'Ana' })
    updateMyName.mockRejectedValue(new Error('El nombre debe tener entre 2 y 120 caracteres.'))
    open()
    await screen.findByDisplayValue('Ana')
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect((await screen.findByRole('alert')).textContent).toContain('entre 2 y 120')
  })
  it('si no carga, avisa y no deja guardar', async () => {
    getMyProfile.mockRejectedValue(new Error('x'))
    open()
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo cargar')
    expect((screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('Cerrar oculta el panel', async () => {
    getMyProfile.mockResolvedValue({ id: 'me', email: 'a@b.c', fullName: 'Ana' })
    open()
    await screen.findByDisplayValue('Ana')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByLabelText('Mi perfil')).toBeNull()
  })
})
