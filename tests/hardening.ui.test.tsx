// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ErrorBoundary } from '../src/components/ErrorBoundary'
import { Shell } from '../src/components/Shell'

const exportMyData = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/api', () => ({ exportMyData }))
vi.mock('../src/lib/auth', () => ({
  useAuth: () => ({ session: { user: { id: 'me', email: 'yo@example.com' } }, signOut: vi.fn() }),
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  exportMyData.mockReset()
})

describe('pantalla de error', () => {
  it('muestra un aviso en vez de pantalla en blanco y no revela el detalle técnico', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const Boom = () => {
      throw new Error('secreto-interno')
    }
    render(
      <ErrorBoundary>
        <Boom />
      </ErrorBoundary>,
    )
    expect(screen.getByRole('alert').textContent).toContain('Algo salió mal')
    expect(document.body.textContent).not.toContain('secreto-interno')
  })
  it('sin errores muestra el contenido', () => {
    render(
      <ErrorBoundary>
        <p>todo bien</p>
      </ErrorBoundary>,
    )
    expect(screen.getByText('todo bien')).toBeTruthy()
  })
})

describe('descargar mis datos', () => {
  it('genera un archivo con lo que devuelve el servidor', async () => {
    exportMyData.mockResolvedValue({ profile: { email: 'yo@example.com' } })
    const blobs: Blob[] = []
    URL.createObjectURL = vi.fn((b: Blob) => (blobs.push(b), 'blob:x')) as never
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(
      <Shell title="Panel">
        <p />
      </Shell>,
    )
    fireEvent.click(screen.getByText('Descargar mis datos'))
    await waitFor(() => expect(click).toHaveBeenCalled())
    expect(await blobs[0].text()).toContain('yo@example.com')
  })
  it('si falla avisa sin descargar nada', async () => {
    exportMyData.mockRejectedValue(new Error('x'))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    render(
      <Shell title="Panel">
        <p />
      </Shell>,
    )
    fireEvent.click(screen.getByText('Descargar mis datos'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('No se pudieron descargar'))
    expect(click).not.toHaveBeenCalled()
  })
})
