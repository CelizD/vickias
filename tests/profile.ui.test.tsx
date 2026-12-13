// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../src/components/Shell'

const a = vi.hoisted(() => ({
  getMyProfile: vi.fn(), updateMyProfile: vi.fn(), uploadAvatar: vi.fn(), removeAvatar: vi.fn(), avatarUrl: vi.fn(), loadContext: vi.fn(),
}))
vi.mock('../src/lib/api', () => ({ exportMyData: vi.fn(), ...a }))
vi.mock('../src/lib/auth', () => ({
  useAuth: () => ({ session: { user: { id: 'me', email: 'yo@example.com' } }, signOut: vi.fn() }),
}))

const profile = { id: 'me', email: 'yo@example.com', fullName: 'Ana', phone: '555', jobTitle: 'Técnica', emergencyName: 'Luis', emergencyPhone: '777', avatarPath: '' }

beforeEach(() => {
  a.getMyProfile.mockResolvedValue(profile)
  a.avatarUrl.mockResolvedValue(null)
  a.loadContext.mockResolvedValue({ tenants: [], externals: [] })
})
afterEach(() => {
  cleanup()
  Object.values(a).forEach((f) => f.mockReset())
})

async function open() {
  render(<Shell title="Panel"><p>contenido</p></Shell>)
  fireEvent.click(screen.getByRole('button', { name: 'Mi perfil' }))
  await screen.findByDisplayValue('Ana')
}

describe('Mi perfil: datos', () => {
  it('no se muestra ni consulta nada hasta pulsar el botón', () => {
    render(<Shell title="Panel"><p>x</p></Shell>)
    expect(screen.queryByLabelText('Mi perfil')).toBeNull()
    expect(a.getMyProfile).not.toHaveBeenCalled()
  })
  it('carga los campos; el correo es de solo lectura', async () => {
    await open()
    expect(screen.getByDisplayValue('Técnica')).toBeTruthy()
    expect(screen.getByDisplayValue('555')).toBeTruthy()
    expect(screen.getByDisplayValue('Luis')).toBeTruthy()
    expect(screen.getByDisplayValue('777')).toBeTruthy()
    const email = screen.getByDisplayValue('yo@example.com') as HTMLInputElement
    expect(email.readOnly).toBe(true)
    expect(email.disabled).toBe(true)
  })
  it('guarda todos los campos y lo confirma', async () => {
    a.updateMyProfile.mockResolvedValue(undefined)
    await open()
    fireEvent.change(screen.getByDisplayValue('Ana'), { target: { value: 'Ana Pérez' } })
    fireEvent.change(screen.getByDisplayValue('Luis'), { target: { value: 'Mamá' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(a.updateMyProfile).toHaveBeenCalledWith({ fullName: 'Ana Pérez', phone: '555', jobTitle: 'Técnica', emergencyName: 'Mamá', emergencyPhone: '777' }))
    expect((await screen.findByRole('status')).textContent).toContain('Perfil guardado')
  })
  it('muestra el error si falla al guardar', async () => {
    a.updateMyProfile.mockRejectedValue(new Error('El teléfono solo admite números'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    expect((await screen.findByRole('alert')).textContent).toContain('teléfono')
  })
  it('si no carga, avisa y no deja guardar', async () => {
    a.getMyProfile.mockRejectedValue(new Error('x'))
    render(<Shell title="Panel"><p>x</p></Shell>)
    fireEvent.click(screen.getByRole('button', { name: 'Mi perfil' }))
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo cargar')
    expect((screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('Cerrar oculta el panel', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(screen.queryByLabelText('Mi perfil')).toBeNull()
  })
})

describe('Mi perfil: foto', () => {
  it('sin foto muestra iniciales y ofrece "Subir foto"', async () => {
    await open()
    expect(screen.getByText('A')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Subir foto' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Quitar foto' })).toBeNull()
  })
  it('con foto la muestra y ofrece cambiar y quitar', async () => {
    a.getMyProfile.mockResolvedValue({ ...profile, avatarPath: 'me/a.png' })
    a.avatarUrl.mockResolvedValue('https://s/me/a.png')
    await open()
    expect(((await screen.findByAltText('Tu foto de perfil')) as HTMLImageElement).src).toBe('https://s/me/a.png')
    expect(screen.getByRole('button', { name: 'Cambiar foto' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Quitar foto' })).toBeTruthy()
  })
  it('sube una foto y confirma', async () => {
    a.uploadAvatar.mockResolvedValue('me/n.png')
    await open()
    const f = new File(['x'], 'n.png', { type: 'image/png' })
    fireEvent.change(screen.getByLabelText('Elegir foto'), { target: { files: [f] } })
    await waitFor(() => expect(a.uploadAvatar).toHaveBeenCalledWith(f))
    expect((await screen.findByText('Foto actualizada.')).textContent).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cambiar foto' })).toBeTruthy()
  })
  it('muestra el motivo si la foto no es válida', async () => {
    a.uploadAvatar.mockRejectedValue(new Error('La foto no puede pesar más de 2 MB.'))
    await open()
    fireEvent.change(screen.getByLabelText('Elegir foto'), { target: { files: [new File(['x'], 'g.png', { type: 'image/png' })] } })
    expect((await screen.findByRole('alert')).textContent).toContain('2 MB')
    expect(screen.getByRole('button', { name: 'Subir foto' })).toBeTruthy()
  })
  it('quita la foto', async () => {
    a.getMyProfile.mockResolvedValue({ ...profile, avatarPath: 'me/a.png' })
    a.avatarUrl.mockResolvedValue('https://s/me/a.png')
    a.removeAvatar.mockResolvedValue(undefined)
    await open()
    fireEvent.click(await screen.findByRole('button', { name: 'Quitar foto' }))
    await waitFor(() => expect(a.removeAvatar).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Subir foto' })).toBeTruthy()
  })
})

describe('Mi perfil: organizaciones', () => {
  it('lista empresas y proveedores con su rol', async () => {
    a.loadContext.mockResolvedValue({
      tenants: [{ role: 'admin', tenant: { id: 't1', name: 'Acme' } }],
      externals: [{ id: 'e1', role: 'ext_technician', tenant: { id: 't2', name: 'Planta Norte' }, company: { id: 'c1', name: 'Servicios Eléctricos SA' } }],
    })
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Mis organizaciones' }))
    expect(await screen.findByText('Acme')).toBeTruthy()
    expect(screen.getByText('Servicios Eléctricos SA')).toBeTruthy()
    expect(screen.getByText(/Proveedor de Planta Norte/)).toBeTruthy()
    expect(a.loadContext).toHaveBeenCalledWith('me')
  })
  it('sin organizaciones lo dice; con error avisa', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Mis organizaciones' }))
    expect(await screen.findByText(/no perteneces a ninguna/)).toBeTruthy()
    cleanup()
    a.loadContext.mockRejectedValue(new Error('x'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Mis organizaciones' }))
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cargar')
  })
})
