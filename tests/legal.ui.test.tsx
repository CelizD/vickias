// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ signIn: vi.fn(), signUp: vi.fn() }))
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ signIn: h.signIn, signUp: h.signUp }) }))
import { AuthForm } from '../src/components/AuthForm'
import { LegalLinks } from '../src/components/LegalLinks'
import { LegalPage } from '../src/pages/LegalPage'

afterEach(() => { cleanup(); h.signIn.mockReset(); h.signUp.mockReset() })

describe('páginas legales', () => {
  it('muestran el borrador con la advertencia de datos faltantes', () => {
    render(<MemoryRouter><LegalPage kind="privacy" /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1, name: 'Aviso de privacidad' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toMatch(/No publicar así/)
    expect(screen.getByRole('link', { name: 'Términos de uso' }).getAttribute('href')).toBe('/terminos')
  })
  it('términos enlazan al aviso', () => {
    render(<MemoryRouter><LegalPage kind="terms" /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 1, name: 'Términos de uso' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Aviso de privacidad' }).getAttribute('href')).toBe('/privacidad')
  })
  it('los enlaces del pie abren en pestaña nueva sin opener', () => {
    render(<LegalLinks />)
    for (const [name, href] of [['Aviso de privacidad', '/privacidad'], ['Términos de uso', '/terminos']]) {
      const a = screen.getByRole('link', { name })
      expect(a.getAttribute('href')).toBe(href)
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toContain('noopener')
    }
  })
})
describe('aceptación al registrarse', () => {
  const register = () => {
    render(<AuthForm defaultMode="register" />)
    fireEvent.change(screen.getByLabelText('Nombre completo'), { target: { value: 'Ana' } })
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'una-clave-larga-1' } })
  }
  it('sin aceptar no se crea la cuenta', async () => {
    register()
    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }))
    expect(await screen.findByText(/Debes aceptar los términos/)).toBeTruthy()
    expect(h.signUp).not.toHaveBeenCalled()
  })
  it('aceptando, se registra', async () => {
    h.signUp.mockResolvedValue(null)
    register()
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByRole('button', { name: 'Crear cuenta' }))
    await waitFor(() => expect(h.signUp).toHaveBeenCalledWith('ana@example.com', 'una-clave-larga-1', 'Ana'))
  })
  it('iniciar sesión no pide aceptar nada', async () => {
    h.signIn.mockResolvedValue(null)
    render(<AuthForm />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'ana@example.com' } })
    fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: 'Entrar' }))
    await waitFor(() => expect(h.signIn).toHaveBeenCalled())
  })
})
