// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SupportPanel } from '../src/components/SupportPanel'

const a = vi.hoisted(() => ({ listSupportRequests: vi.fn(), createSupportRequest: vi.fn(), resendSupportRequest: vi.fn(), syncSupportRequests: vi.fn() }))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))

const req = (o = {}) => ({ id: 'r1', subject: 'No carga', module: 'otro', description: 'Se queda en blanco', state: 'sent', qss_folio: 'TKT-0001', qss_status: 'in_progress', replies: [], created_at: '2026-12-13T10:00:00Z', ...o })
beforeEach(() => { a.listSupportRequests.mockResolvedValue([req()]); a.syncSupportRequests.mockResolvedValue({ ok: true }) })
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })
const fill = (subject = 'Falla al subir', desc = 'Marca error al subir el PDF') => {
  fireEvent.change(screen.getByLabelText('Asunto'), { target: { value: subject } })
  fireEvent.change(screen.getByLabelText('¿Qué pasó?'), { target: { value: desc } })
}

describe('soporte (UI)', () => {
  it('al abrir trae las respuestas nuevas y lista mis reportes con folio y estado', async () => {
    render(<SupportPanel tenantId="t1" />)
    expect(await screen.findByText('No carga')).toBeTruthy()
    expect(a.syncSupportRequests).toHaveBeenCalledTimes(1)
    expect(screen.getByText('TKT-0001')).toBeTruthy()
    expect(screen.getByText('En atención')).toBeTruthy()
  })
  it('muestra solo las respuestas del staff, no los mensajes propios', async () => {
    a.listSupportRequests.mockResolvedValue([req({ replies: [{ author: 'you', body: 'Mi mensaje original', at: '2026-12-13T10:00:00Z' }, { author: 'staff', body: 'Ya lo revisamos', at: '2026-12-13T11:00:00Z' }] })])
    render(<SupportPanel tenantId="t1" />)
    expect(await screen.findByText(/Ya lo revisamos/)).toBeTruthy()
    expect(screen.queryByText(/Mi mensaje original/)).toBeNull()
  })
  it('sin reportes lo dice', async () => {
    a.listSupportRequests.mockResolvedValue([])
    render(<SupportPanel tenantId="t1" />)
    expect(await screen.findByText('Aún no has enviado reportes.')).toBeTruthy()
  })
  it('el botón de enviar se habilita solo con asunto (3+) y descripción (5+)', async () => {
    render(<SupportPanel tenantId="t1" />)
    await screen.findByText('No carga')
    const btn = screen.getByRole('button', { name: 'Enviar a soporte' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fill('ab', 'abcde'); expect(btn.disabled).toBe(true)
    fill('abc', 'abcd'); expect(btn.disabled).toBe(true)
    fill('abc', 'abcde'); expect(btn.disabled).toBe(false)
  })
  it('envía el reporte con el tema elegido, avisa que llegó y limpia el formulario', async () => {
    a.createSupportRequest.mockResolvedValue({ id: 'n1', sent: true })
    render(<SupportPanel tenantId="t1" />)
    await screen.findByText('No carga')
    fill('  Falla al subir ', ' Marca error al subir el PDF ')
    fireEvent.change(screen.getByLabelText('Tema'), { target: { value: 'seguridad' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar a soporte' }))
    expect(await screen.findByText('Listo: tu reporte llegó al soporte.')).toBeTruthy()
    expect(a.createSupportRequest).toHaveBeenCalledWith({ tenantId: 't1', subject: 'Falla al subir', module: 'seguridad', description: 'Marca error al subir el PDF' })
    expect((screen.getByLabelText('Asunto') as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText('Tema') as HTMLSelectElement).value).toBe('otro')
    expect(a.listSupportRequests.mock.calls.length).toBeGreaterThan(1)
  })
  it('si no llegó a QSS lo dice con el motivo y no pierde el reporte', async () => {
    a.createSupportRequest.mockResolvedValue({ id: 'n1', sent: false, message: 'El soporte aún no está conectado.' })
    render(<SupportPanel tenantId="t1" />)
    await screen.findByText('No carga')
    fill(); fireEvent.click(screen.getByRole('button', { name: 'Enviar a soporte' }))
    expect(await screen.findByText(/quedó guardado, pero aún no llegó al soporte\. El soporte aún no está conectado\./)).toBeTruthy()
  })
  it('errores al guardar (p. ej. límite diario) se muestran y el texto se conserva', async () => {
    a.createSupportRequest.mockRejectedValue(new Error('Llegaste al límite de 10 reportes por día.'))
    render(<SupportPanel tenantId="t1" />)
    await screen.findByText('No carga')
    fill(); fireEvent.click(screen.getByRole('button', { name: 'Enviar a soporte' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/límite de 10/)
    expect((screen.getByLabelText('Asunto') as HTMLInputElement).value).toBe('Falla al subir')
  })
  it('un reporte sin enviar se marca y se puede reintentar', async () => {
    a.listSupportRequests.mockResolvedValue([req({ state: 'queued', qss_folio: null, qss_status: '' })])
    a.resendSupportRequest.mockResolvedValue({ ok: true })
    render(<SupportPanel tenantId="t1" />)
    expect(await screen.findByText('Sin enviar')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar envío' }))
    expect(await screen.findByText('Listo: tu reporte llegó al soporte.')).toBeTruthy()
    expect(a.resendSupportRequest).toHaveBeenCalledWith('r1')
  })
  it('si el reintento falla muestra el motivo', async () => {
    a.listSupportRequests.mockResolvedValue([req({ state: 'queued', qss_folio: null, qss_status: '' })])
    a.resendSupportRequest.mockResolvedValue({ ok: false, message: 'No se pudo enviar al soporte.' })
    render(<SupportPanel tenantId="t1" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar envío' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/No se pudo enviar/)
  })
  it('no muestra "Reintentar" en reportes que ya tienen folio', async () => {
    render(<SupportPanel tenantId="t1" />)
    await screen.findByText('No carga')
    expect(screen.queryByRole('button', { name: 'Reintentar envío' })).toBeNull()
  })
  it('muestra el error de carga', async () => {
    a.listSupportRequests.mockRejectedValue(new Error('Sin conexión'))
    render(<SupportPanel tenantId="t1" />)
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Sin conexión/))
  })
})
