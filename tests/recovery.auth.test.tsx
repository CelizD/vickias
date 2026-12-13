// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  listener: null as null | ((event: string, session: unknown) => void),
  resetPasswordForEmail: vi.fn(),
  getSession: vi.fn(),
}))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      resetPasswordForEmail: h.resetPasswordForEmail,
      getSession: h.getSession,
      onAuthStateChange: (cb: (e: string, s: unknown) => void) => { h.listener = cb; return { data: { subscription: { unsubscribe: () => {} } } } },
      signOut: vi.fn(),
    },
  },
  isSupabaseConfigured: true,
}))
import { AuthProvider, useAuth } from '../src/lib/auth'

let latest!: ReturnType<typeof useAuth>
function Probe() { latest = useAuth(); return <p>{latest.recovering ? 'RECUPERANDO' : 'NORMAL'}</p> }
const session = { user: { id: 'u1' } }
const mount = () => render(<AuthProvider><Probe /></AuthProvider>)

beforeEach(() => { h.getSession.mockResolvedValue({ data: { session } }); h.resetPasswordForEmail.mockResolvedValue({ error: null }); window.history.replaceState(null, '', '/') })
afterEach(() => { cleanup(); vi.resetModules(); h.resetPasswordForEmail.mockReset(); h.getSession.mockReset() })

describe('recuperar contraseña: envío del correo', () => {
  it('pide el enlace con el correo sin espacios y vuelve a esta misma dirección', async () => {
    mount()
    expect(await latest.requestPasswordReset('  ana@example.com ')).toBeNull()
    expect(h.resetPasswordForEmail).toHaveBeenCalledWith('ana@example.com', { redirectTo: window.location.origin })
  })
  it('no revela si el correo existe: un error de usuario no encontrado también devuelve éxito', async () => {
    h.resetPasswordForEmail.mockResolvedValue({ error: { message: 'User not found' } })
    mount()
    expect(await latest.requestPasswordReset('nadie@example.com')).toBeNull()
  })
  it('avisa si es un límite de envíos o un fallo de red', async () => {
    mount()
    h.resetPasswordForEmail.mockResolvedValue({ error: { message: 'email rate limit exceeded' } })
    expect(await latest.requestPasswordReset('a@b.co')).toMatch(/No se pudo enviar/)
    h.resetPasswordForEmail.mockResolvedValue({ error: { message: 'Failed to fetch' } })
    expect(await latest.requestPasswordReset('a@b.co')).toMatch(/No se pudo enviar/)
    h.resetPasswordForEmail.mockResolvedValue({ error: { message: 'Network request failed' } })
    expect(await latest.requestPasswordReset('a@b.co')).toMatch(/No se pudo enviar/)
  })
})

describe('recuperar contraseña: estado de la sesión de recuperación', () => {
  it('sin enlace de recuperación no está recuperando', async () => {
    const view = mount()
    await waitFor(() => expect(h.listener).not.toBeNull())
    expect(view.getByText('NORMAL')).toBeTruthy()
  })
  it('el evento PASSWORD_RECOVERY activa la pantalla; SIGNED_OUT la quita', async () => {
    const view = mount()
    await waitFor(() => expect(latest.session).not.toBeNull())
    act(() => h.listener!('PASSWORD_RECOVERY', session))
    expect(view.getByText('RECUPERANDO')).toBeTruthy()
    act(() => h.listener!('SIGNED_OUT', null))
    expect(view.getByText('NORMAL')).toBeTruthy()
  })
  it('después de cerrar sesión, un nuevo acceso normal no vuelve a mostrar la recuperación', async () => {
    const view = mount()
    await waitFor(() => expect(latest.session).not.toBeNull())
    act(() => h.listener!('PASSWORD_RECOVERY', session))
    act(() => h.listener!('SIGNED_OUT', null))
    act(() => h.listener!('SIGNED_IN', session))
    expect(view.getByText('NORMAL')).toBeTruthy()
  })
  it('otros eventos (por ejemplo SIGNED_IN) no activan la recuperación', async () => {
    const view = mount()
    await waitFor(() => expect(latest.session).not.toBeNull())
    act(() => h.listener!('SIGNED_IN', session))
    act(() => h.listener!('TOKEN_REFRESHED', session))
    expect(view.getByText('NORMAL')).toBeTruthy()
  })
  it('sin sesión no se considera en recuperación aunque llegue el evento', async () => {
    h.getSession.mockResolvedValue({ data: { session: null } })
    const view = mount()
    await waitFor(() => expect(h.listener).not.toBeNull())
    act(() => h.listener!('PASSWORD_RECOVERY', null))
    expect(view.getByText('NORMAL')).toBeTruthy()
  })
  it('finishRecovery termina la recuperación y limpia el enlace de la dirección', async () => {
    const view = mount()
    await waitFor(() => expect(latest.session).not.toBeNull())
    act(() => h.listener!('PASSWORD_RECOVERY', session))
    window.history.replaceState(null, '', '/#access_token=x&type=recovery')
    act(() => latest.finishRecovery())
    expect(view.getByText('NORMAL')).toBeTruthy()
    expect(window.location.hash).toBe('')
  })
  it('finishRecovery no toca una dirección que no es de recuperación', async () => {
    mount()
    await waitFor(() => expect(latest.session).not.toBeNull())
    window.history.replaceState(null, '', '/#algo=1')
    act(() => latest.finishRecovery())
    expect(window.location.hash).toBe('#algo=1')
  })
})

describe('recoveryHint', () => {
  const hint = async () => (await import('../src/lib/recoveryHint')).RECOVERY_HINT
  it('detecta el enlace de recuperación en el hash (flujo implícito) o en la consulta', async () => {
    window.history.replaceState(null, '', '/#access_token=abc&refresh_token=d&type=recovery')
    expect(await hint()).toBe(true)
    vi.resetModules()
    window.history.replaceState(null, '', '/?type=recovery&code=x')
    expect(await hint()).toBe(true)
    vi.resetModules()
    window.history.replaceState(null, '', '/#type=recovery')
    expect(await hint()).toBe(true)
  })
  it('no confunde otros enlaces', async () => {
    for (const u of ['/', '/#access_token=abc&type=signup', '/?x=type=recovery', '/#mytype=recovery', '/#type=recoveryx']) {
      vi.resetModules()
      window.history.replaceState(null, '', u)
      expect(await hint(), u).toBe(false)
    }
  })
  it('con la sesión abierta desde el enlace, empieza en recuperación', async () => {
    window.history.replaceState(null, '', '/#access_token=abc&type=recovery')
    vi.resetModules()
    const { AuthProvider: P, useAuth: use } = await import('../src/lib/auth')
    let seen = ''
    function Q() { seen = use().recovering ? 'SI' : 'NO'; return null }
    render(<P><Q /></P>)
    await waitFor(() => expect(seen).toBe('SI'))
  })
})
