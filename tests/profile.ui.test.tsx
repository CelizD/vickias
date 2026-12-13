// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../src/components/Shell'

const a = vi.hoisted(() => ({
  getMyProfile: vi.fn(), updateMyProfile: vi.fn(), uploadAvatar: vi.fn(), removeAvatar: vi.fn(), avatarUrl: vi.fn(), loadContext: vi.fn(),
  getNotificationPrefs: vi.fn(), setNotificationPrefs: vi.fn(),
  changePassword: vi.fn(), signOutEverywhere: vi.fn(), requestAccountDeletion: vi.fn(), cancelAccountDeletion: vi.fn(), myDeletionRequest: vi.fn(),
  signOutSpy: vi.fn(), listMfaFactors: vi.fn(), startMfaEnrollment: vi.fn(), verifyMfaCode: vi.fn(), cancelMfaEnrollment: vi.fn(), removeMfaFactor: vi.fn(),
}))
vi.mock('../src/lib/api', () => ({ MFA_REQUIRED_EVENT: 'qssc:mfa-required', exportMyData: vi.fn(), PASSWORD_MIN: 10, MAX_SKILLS: 10, MAX_SKILL_LENGTH: 40,
  NOTIFICATION_KINDS: [{ value: 'message', label: 'Mensajes' }, { value: 'announcement', label: 'Comunicados' }, { value: 'document_review', label: 'Revisión de documentos' }, { value: 'document_alert', label: 'Documentos por vencer' }, { value: 'work', label: 'Trabajos' }],
  ...a }))
vi.mock('../src/lib/auth', () => ({
  useAuth: () => ({ session: { user: { id: 'me', email: 'yo@example.com' } }, signOut: a.signOutSpy }),
}))

const profile = { id: 'me', email: 'yo@example.com', fullName: 'Ana', phone: '555', jobTitle: 'Técnica', emergencyName: 'Luis', emergencyPhone: '777', avatarPath: '', skills: ['Soldadura', 'Electricidad'], yearsExperience: 8 }

beforeEach(() => {
  a.listMfaFactors.mockResolvedValue([])
  a.getMyProfile.mockResolvedValue(profile)
  a.avatarUrl.mockResolvedValue(null)
  a.loadContext.mockResolvedValue({ tenants: [], externals: [] })
  a.myDeletionRequest.mockResolvedValue(null)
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
    expect(screen.getByDisplayValue('Soldadura, Electricidad')).toBeTruthy()
    expect(screen.getByDisplayValue('8')).toBeTruthy()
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
    await waitFor(() => expect(a.updateMyProfile).toHaveBeenCalledWith({ fullName: 'Ana Pérez', phone: '555', jobTitle: 'Técnica', emergencyName: 'Mamá', emergencyPhone: '777', skills: ['Soldadura', 'Electricidad'], yearsExperience: 8 }))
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

describe('Mi perfil: seguridad', () => {
  async function security() {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Seguridad' }))
    await waitFor(() => expect(a.myDeletionRequest).toHaveBeenCalled())
  }
  it('cambia la contraseña y limpia los campos', async () => {
    a.changePassword.mockResolvedValue(undefined)
    await security()
    const [n1, n2] = screen.getAllByLabelText(/contraseña/i) as HTMLInputElement[]
    fireEvent.change(n1, { target: { value: 'abcdefgh12' } })
    fireEvent.change(n2, { target: { value: 'abcdefgh12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar contraseña' }))
    await waitFor(() => expect(a.changePassword).toHaveBeenCalledWith('abcdefgh12', 'abcdefgh12'))
    expect((await screen.findByRole('status')).textContent).toContain('Contraseña actualizada')
    expect(n1.value).toBe('')
    expect(n2.value).toBe('')
  })
  it('muestra el error al cambiar la contraseña y conserva lo escrito', async () => {
    a.changePassword.mockRejectedValue(new Error('Las contraseñas no coinciden.'))
    await security()
    const [n1] = screen.getAllByLabelText(/contraseña/i) as HTMLInputElement[]
    fireEvent.change(n1, { target: { value: 'abcdefgh12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar contraseña' }))
    expect((await screen.findByRole('alert')).textContent).toContain('no coinciden')
    expect(n1.value).toBe('abcdefgh12')
  })
  it('el botón de cambiar contraseña está desactivado si no hay nada escrito', async () => {
    await security()
    expect((screen.getByRole('button', { name: 'Cambiar contraseña' }) as HTMLButtonElement).disabled).toBe(true)
  })
  it('cerrar sesión en todos los dispositivos también sale de esta', async () => {
    a.signOutEverywhere.mockResolvedValue(undefined)
    await security()
    fireEvent.click(screen.getByRole('button', { name: /todos los dispositivos/ }))
    await waitFor(() => expect(a.signOutSpy).toHaveBeenCalled())
    expect(a.signOutEverywhere).toHaveBeenCalled()
  })
  it('si falla cerrar las sesiones, avisa y no sale', async () => {
    a.signOutEverywhere.mockRejectedValue(new Error('No se pudieron cerrar las sesiones. Intenta de nuevo.'))
    await security()
    fireEvent.click(screen.getByRole('button', { name: /todos los dispositivos/ }))
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cerrar')
    expect(a.signOutSpy).not.toHaveBeenCalled()
  })
  it('pedir la baja exige confirmar y envía el motivo', async () => {
    a.requestAccountDeletion.mockResolvedValue(undefined)
    await security()
    expect(a.requestAccountDeletion).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Pedir la baja de mi cuenta' }))
    expect(a.requestAccountDeletion).not.toHaveBeenCalled() // todavía solo pide confirmación
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'me voy' } })
    a.myDeletionRequest.mockResolvedValue('2026-12-13T10:00:00Z')
    fireEvent.click(screen.getByRole('button', { name: 'Sí, pedir la baja' }))
    await waitFor(() => expect(a.requestAccountDeletion).toHaveBeenCalledWith('me voy'))
    expect(await screen.findByRole('button', { name: 'Retirar la solicitud' })).toBeTruthy()
  })
  it('"No, volver" cancela la confirmación sin enviar nada', async () => {
    await security()
    fireEvent.click(screen.getByRole('button', { name: 'Pedir la baja de mi cuenta' }))
    fireEvent.click(screen.getByRole('button', { name: 'No, volver' }))
    expect(a.requestAccountDeletion).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Pedir la baja de mi cuenta' })).toBeTruthy()
  })
  it('con solicitud pendiente permite retirarla', async () => {
    a.myDeletionRequest.mockResolvedValue('2026-12-13T10:00:00Z')
    a.cancelAccountDeletion.mockResolvedValue(undefined)
    await security()
    expect(screen.queryByRole('button', { name: 'Pedir la baja de mi cuenta' })).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Retirar la solicitud' }))
    await waitFor(() => expect(a.cancelAccountDeletion).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Pedir la baja de mi cuenta' })).toBeTruthy()
  })
  it('si falla pedir la baja, lo dice y deja la confirmación abierta', async () => {
    a.requestAccountDeletion.mockRejectedValue(new Error('No se pudo enviar la solicitud.'))
    await security()
    fireEvent.click(screen.getByRole('button', { name: 'Pedir la baja de mi cuenta' }))
    fireEvent.click(screen.getByRole('button', { name: 'Sí, pedir la baja' }))
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo enviar')
    expect(screen.getByRole('button', { name: 'Sí, pedir la baja' })).toBeTruthy()
  })
})

describe('Mi perfil: especialidades y experiencia', () => {
  it('convierte el texto en lista (recorta, quita vacías) y los años en número', async () => {
    a.updateMyProfile.mockResolvedValue(undefined)
    await open()
    fireEvent.change(screen.getByDisplayValue('Soldadura, Electricidad'), { target: { value: ' Plomería ,, Frío  ,' } })
    fireEvent.change(screen.getByDisplayValue('8'), { target: { value: '12' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(a.updateMyProfile).toHaveBeenCalled())
    expect(a.updateMyProfile.mock.calls[0][0]).toMatchObject({ skills: ['Plomería', 'Frío'], yearsExperience: 12 })
  })
  it('los años vacíos se guardan como "sin dato"', async () => {
    a.updateMyProfile.mockResolvedValue(undefined)
    await open()
    fireEvent.change(screen.getByDisplayValue('8'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(a.updateMyProfile).toHaveBeenCalled())
    expect(a.updateMyProfile.mock.calls[0][0].yearsExperience).toBeNull()
  })
})

describe('Mi perfil: avisos', () => {
  async function notices(prefs = { emailEnabled: true, pushEnabled: true, mutedKinds: [] as string[] }) {
    a.getNotificationPrefs.mockResolvedValue(prefs)
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Avisos' }))
    await screen.findByLabelText('Recibir avisos por correo')
  }
  it('muestra el estado actual y consulta con el usuario correcto', async () => {
    await notices({ emailEnabled: false, pushEnabled: true, mutedKinds: ['work'] })
    expect(a.getNotificationPrefs).toHaveBeenCalledWith('me')
    expect((screen.getByLabelText('Recibir avisos por correo') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText(/push/) as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('Trabajos') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText('Mensajes') as HTMLInputElement).checked).toBe(true)
  })
  it('apagar el correo guarda el cambio', async () => {
    a.setNotificationPrefs.mockResolvedValue(undefined)
    await notices()
    fireEvent.click(screen.getByLabelText('Recibir avisos por correo'))
    await waitFor(() => expect(a.setNotificationPrefs).toHaveBeenCalledWith('me', { emailEnabled: false, pushEnabled: true, mutedKinds: [] }))
    expect((await screen.findByRole('status')).textContent).toContain('guardadas')
  })
  it('silenciar y reactivar una categoría', async () => {
    a.setNotificationPrefs.mockResolvedValue(undefined)
    await notices()
    fireEvent.click(screen.getByLabelText('Comunicados'))
    await waitFor(() => expect(a.setNotificationPrefs).toHaveBeenLastCalledWith('me', { emailEnabled: true, pushEnabled: true, mutedKinds: ['announcement'] }))
    await waitFor(() => expect((screen.getByLabelText('Comunicados') as HTMLInputElement).disabled).toBe(false))
    fireEvent.click(screen.getByLabelText('Comunicados'))
    await waitFor(() => expect(a.setNotificationPrefs).toHaveBeenLastCalledWith('me', { emailEnabled: true, pushEnabled: true, mutedKinds: [] }))
  })
  it('si falla guardar, avisa y deshace el cambio', async () => {
    a.setNotificationPrefs.mockRejectedValue(new Error('x'))
    await notices()
    fireEvent.click(screen.getByLabelText('Recibir avisos por correo'))
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo guardar')
    await waitFor(() => expect((screen.getByLabelText('Recibir avisos por correo') as HTMLInputElement).checked).toBe(true))
  })
  it('si no cargan, lo dice', async () => {
    a.getNotificationPrefs.mockRejectedValue(new Error('x'))
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Avisos' }))
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudieron cargar')
  })
})
