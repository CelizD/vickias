// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  listQssOrders: vi.fn(async () => []),
  offerQssOrder: vi.fn(),
  qssConnect: vi.fn(),
  qssConnection: vi.fn(),
  qssDisconnect: vi.fn(),
  qssOutbox: vi.fn(),
  qssRetryFailed: vi.fn(async () => 2),
  qssSyncNow: vi.fn(),
}))
vi.mock('../src/lib/api', () => api)
import { QssPanel } from '../src/components/QssPanel'

afterEach(() => { cleanup(); vi.clearAllMocks() })
const conn = { tenant_id: 't1', base_url: 'https://qss.example.com', status: 'ok', writeback: true, last_event_at: null, last_polled_at: null, last_error: null }

describe('envíos fallidos a QSS', () => {
  it('muestra qué falló y permite reintentar', async () => {
    api.qssConnection.mockResolvedValue(conn)
    api.qssOutbox.mockResolvedValue([
      { id: 'o1', action: 'complete', state: 'failed', attempts: 5, last_error: 'QSS respondió 500' },
      { id: 'o2', action: 'evidence:abc', state: 'failed', attempts: 5, last_error: 'No se encontró la evidencia' },
      { id: 'o3', action: 'start', state: 'pending', attempts: 1, last_error: null },
    ])
    render(<QssPanel tenantId="t1" isAdmin canOffer companies={[]} />)
    expect(await screen.findByText(/2 cambio\(s\) no se pudieron enviar a QSS/)).toBeTruthy()
    expect(screen.getByText(/Trabajo completado — QSS respondió 500/)).toBeTruthy()
    expect(screen.getByText(/Evidencia — No se encontró la evidencia/)).toBeTruthy()
    expect(screen.getByText(/1 cambio\(s\) por enviar/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar envíos fallidos' }))
    await waitFor(() => expect(api.qssRetryFailed).toHaveBeenCalledWith('t1'))
  })

  it('sin fallidos no aparece el botón', async () => {
    api.qssConnection.mockResolvedValue(conn)
    api.qssOutbox.mockResolvedValue([{ id: 'o3', action: 'start', state: 'pending', attempts: 1, last_error: null }])
    render(<QssPanel tenantId="t1" isAdmin canOffer companies={[]} />)
    await screen.findByText(/1 cambio\(s\) por enviar/)
    expect(screen.queryByRole('button', { name: 'Reintentar envíos fallidos' })).toBeNull()
  })
})
