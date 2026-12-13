// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  auth: { signIn: vi.fn(), signUp: vi.fn(), signOut: vi.fn(), requestPasswordReset: vi.fn(), finishRecovery: vi.fn(), recovering: false, session: { user: { id: 'u1' } } as unknown, loading: false },
  api: { changePassword: vi.fn(), signOutOthers: vi.fn(), getMfaState: vi.fn(), loadContext: vi.fn() },
}))
vi.mock('../src/lib/auth', () => ({ useAuth: () => h.auth, AuthProvider: ({ children }: { children: unknown }) => <>{children as never}</> }))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...h.api }))
vi.mock('../src/lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }))
vi.mock('../src/components/MfaPanel', () => ({ MfaGate: () => <p>PANTALLA-2FA</p> }))
vi.mock('../src/pages/PanelPage', () => ({ PanelPage: () => <p>PANEL</p> }))
import { App } from '../src/App'
import { AuthForm } from '../src/components/AuthForm'
import { RecoveryPage } from '../src/components/RecoveryPage'

beforeEach(() => { h.auth.recovering = false; h.auth.requestPasswordReset.mockResolvedValue(null); h.auth.signUp.mockResolvedValue(null); h.api.changePassword.mockResolvedValue(undefined); h.api.signOutOthers.mockResolvedValue(undefined) })
afterEach(() => { cleanup(); Object.values(h.auth).forEach((f) => typeof f === 'function' && (f as ReturnType<typeof vi.fn>).mockReset()); Object.values(h.api).forEach((f) => f.mockReset()) })

describe('formulario: olvidé mi contraseña', () => {
  it('desde el acceso se abre la recuperación, sin campo de contraseña', () => {
    render(<AuthForm />)
    fireEvent.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }))
    expect(screen.getByRole('heading', { name: 'Recuperar contraseña' })).toBeTruthy()
    expect(screen.queryByLabelText('Contraseña')).toBeNull()
    expect(screen.getByRole('button', { name: 'Enviar enlace' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '¿Olvidaste tu contraseña?' })).toBeNull()
  })
  it('envía el correo y muestra siempre el mismo mensaje', async () => {
    render(<AuthForm />)
    fireEvent.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }))
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }))
    await waitFor(() => expect(h.auth.requestPasswordReset).toHaveBeenCalledWith('ana@example.com'))
    expect(await screen.findByText(/Si ese correo tiene una cuenta/)).toBeTruthy()
    expect(h.auth.signIn).not.toHaveBeenCalled()
  })
  it('muestra el error cuando no se pudo enviar y no dice que se envió', async () => {
    h.auth.requestPasswordReset.mockResolvedValue('No se pudo enviar el correo ahora. Espera un minuto e inténtalo de nuevo.')
    render(<AuthForm />)
    fireEvent.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }))
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }))
    expect(await screen.findByText(/No se pudo enviar/)).toBeTruthy()
    expect(screen.queryByText(/Si ese correo tiene una cuenta/)).toBeNull()
  })
  it('se puede volver al acceso y el aviso se limpia', async () => {
    render(<AuthForm />)
    fireEvent.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }))
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar enlace' }))
    await screen.findByText(/Si ese correo/)
    fireEvent.click(screen.getByRole('button', { name: 'Volver a iniciar sesión' }))
    expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeTruthy()
    expect(screen.queryByText(/Si ese correo/)).toBeNull()
    expect(screen.getByLabelText('Contraseña')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '¿Olvidaste tu contraseña?' }))
    expect(screen.queryByText(/Si ese correo/)).toBeNull()
  })
  it('el registro exige letras y números además de 10 caracteres', async () => {
    render(<AuthForm defaultMode="register" />)
    fireEvent.change(screen.getByLabelText('Nombre completo'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } })
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'sololetrasaqui' } })
    fireEvent.submit(screen.getByRole('button', { name: 'Crear cuenta' }).closest('form')!)
    expect(await screen.findByText('Usa letras y números.')).toBeTruthy()
    expect(h.auth.signUp).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'letras12345' } })
    fireEvent.submit(screen.getByRole('button', { name: 'Crear cuenta' }).closest('form')!)
    await waitFor(() => expect(h.auth.signUp).toHaveBeenCalledWith('ana@example.com', 'letras12345', 'Ana'))
  })
  it('el acceso no exige reglas a una contraseña existente', async () => {
    h.auth.signIn.mockResolvedValue(null)
    render(<AuthForm />)
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'corta' } })
    fireEvent.submit(screen.getByRole('button', { name: 'Entrar' }).closest('form')!)
    await waitFor(() => expect(h.auth.signIn).toHaveBeenCalledWith('ana@example.com', 'corta'))
  })
})

describe('pantalla de nueva contraseña', () => {
  const fill = (p: string, c: string) => {
    fireEvent.change(screen.getByLabelText('Nueva contraseña'), { target: { value: p } })
    fireEvent.change(screen.getByLabelText('Repite la contraseña'), { target: { value: c } })
    fireEvent.click(screen.getByRole('button', { name: 'Guardar contraseña' }))
  }
  it('guarda, cierra las otras sesiones y termina la recuperación', async () => {
    render(<RecoveryPage />)
    fill('nueva-clave-123', 'nueva-clave-123')
    await waitFor(() => expect(h.auth.finishRecovery).toHaveBeenCalled())
    expect(h.api.changePassword).toHaveBeenCalledWith('nueva-clave-123', 'nueva-clave-123')
    expect(h.api.signOutOthers).toHaveBeenCalled()
  })
  it('si no se pueden cerrar las otras sesiones, igual termina', async () => {
    h.api.signOutOthers.mockRejectedValue(new Error('x'))
    render(<RecoveryPage />)
    fill('nueva-clave-123', 'nueva-clave-123')
    await waitFor(() => expect(h.auth.finishRecovery).toHaveBeenCalled())
  })
  it('si la contraseña no es válida muestra el error y no termina ni cierra sesiones', async () => {
    h.api.changePassword.mockRejectedValue(new Error('Las contraseñas no coinciden.'))
    render(<RecoveryPage />)
    fill('nueva-clave-123', 'otra')
    expect(await screen.findByText('Las contraseñas no coinciden.')).toBeTruthy()
    expect(h.api.changePassword).toHaveBeenCalledWith('nueva-clave-123', 'otra')
    expect(h.auth.finishRecovery).not.toHaveBeenCalled()
    expect(h.api.signOutOthers).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: 'Guardar contraseña' }) as HTMLButtonElement).disabled).toBe(false)
  })
  it('permite cancelar y salir', () => {
    render(<RecoveryPage />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar y salir' }))
    expect(h.auth.signOut).toHaveBeenCalled()
  })
})

describe('la app y la recuperación', () => {
  const renderApp = () => render(<MemoryRouter><App /></MemoryRouter>)
  beforeEach(() => { h.api.loadContext.mockResolvedValue({ tenants: [{ role: 'admin', tenant: { id: 't', name: 'T' } }], externals: [] }); h.api.getMfaState.mockResolvedValue({ ok: true, required: false, enrolled: false, aal: 'aal1' }) })
  it('con el enlace de recuperación muestra la nueva contraseña y no el panel', async () => {
    h.auth.recovering = true
    renderApp()
    expect(await screen.findByRole('heading', { name: 'Elige tu nueva contraseña' })).toBeTruthy()
    expect(screen.queryByText('PANEL')).toBeNull()
  })
  it('sin recuperación entra al panel', async () => {
    renderApp()
    expect(await screen.findByText('PANEL')).toBeTruthy()
  })
  it('si la persona tiene 2FA, primero pide el código y luego la contraseña', async () => {
    h.auth.recovering = true
    h.api.getMfaState.mockResolvedValue({ ok: false, required: true, enrolled: true, aal: 'aal1' })
    renderApp()
    expect(await screen.findByText('PANTALLA-2FA')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Elige tu nueva contraseña' })).toBeNull()
  })
})
