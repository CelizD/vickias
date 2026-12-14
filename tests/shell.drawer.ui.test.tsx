// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../src/components/Shell'

vi.mock('../src/lib/auth', () => ({
  useAuth: () => ({
    session: { user: { id: 'u-1', email: 'ana@empresa.test' } },
    signOut: vi.fn(),
  }),
}))

afterEach(() => {
  cleanup()
  document.body.style.overflow = ''
  vi.restoreAllMocks()
})

describe('Shell móvil / PWA con menú de hamburguesa', () => {
  it('abre y cierra el cajón con el botón de hamburguesa, Escape y al elegir una sección', () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const onSelect = vi.fn()
    render(
      <Shell
        title="Planta Norte"
        subtitle="Panel de la empresa"
        section="Trabajos"
        nav={
          <nav className="tabs main" aria-label="Secciones">
            <button type="button" onClick={onSelect}>Trabajos</button>
            <button type="button" onClick={onSelect}>Turnos</button>
          </nav>
        }
      >
        <p>Contenido principal</p>
      </Shell>,
    )

    const toggle = screen.getByRole('button', { name: 'Abrir menú' })
    const drawer = document.getElementById('app-drawer')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(drawer.className).not.toContain('is-open')
    expect(screen.getByText('Trabajos', { selector: '.section-pill' })).toBeTruthy()

    // Abrir con hamburguesa
    fireEvent.click(toggle)
    expect(drawer.className).toContain('is-open')
    expect(document.body.style.overflow).toBe('hidden')

    // Cerrar al elegir una sección del menú
    fireEvent.click(screen.getByRole('button', { name: 'Turnos' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(drawer.className).not.toContain('is-open')
    expect(document.body.style.overflow).toBe('')

    // Reabrir y cerrar con Escape
    fireEvent.click(screen.getByRole('button', { name: 'Abrir menú' }))
    expect(drawer.className).toContain('is-open')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(drawer.className).not.toContain('is-open')
  })
})
