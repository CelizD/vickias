// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReportsPanel } from '../src/components/ReportsPanel'

const h = vi.hoisted(() => ({ load: vi.fn(), download: vi.fn(), pdf: vi.fn(), blob: vi.fn() }))
vi.mock('../src/lib/reports', async (orig) => {
  const real = await orig<typeof import('../src/lib/reports')>()
  return { ...real, REPORTS: [{ key: 'incidentes', label: 'Incidentes y accidentes', description: 'd', load: h.load }, { key: 'otro', label: 'Otro', description: 'd', load: h.load }] }
})
vi.mock('../src/lib/pdf', async (orig) => ({ ...(await orig<object>()), buildReportPdf: h.pdf, downloadBlob: h.blob }))
vi.mock('../src/lib/csv', async (orig) => ({ ...(await orig<object>()), downloadCsv: h.download }))

beforeEach(() => { h.load.mockResolvedValue({ headers: ['Fecha', 'Título'], rows: [['2026-12-01', 'A'], ['2026-12-20', 'B'], ['2026-11-01', 'C']], dateColumn: 0 }) })
afterEach(() => { cleanup(); h.load.mockReset(); h.download.mockReset(); h.pdf.mockReset(); h.blob.mockReset() })

describe('reportes (UI)', () => {
  it('descarga el CSV con todas las filas y avisa cuántas', async () => {
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar CSV' })[0])
    await waitFor(() => expect(h.download).toHaveBeenCalledTimes(1))
    const [name, content] = h.download.mock.calls[0]
    expect(name).toMatch(/^incidentes-y-accidentes-\d{4}-\d{2}-\d{2}\.csv$/)
    expect(content).toBe('﻿Fecha,Título\r\n2026-12-01,A\r\n2026-12-20,B\r\n2026-11-01,C\r\n')
    expect(h.load).toHaveBeenCalledWith('t1')
    expect(await screen.findByText(/3 fila\(s\) descargadas/)).toBeTruthy()
  })
  it('aplica el rango de fechas', async () => {
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-10' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar CSV' })[0])
    await waitFor(() => expect(h.download).toHaveBeenCalled())
    expect(h.download.mock.calls[0][1]).toBe('﻿Fecha,Título\r\n2026-12-01,A\r\n')
  })
  it('rango invertido: error y no descarga ni consulta', async () => {
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-10' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-01' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar CSV' })[0])
    expect(await screen.findByText(/no puede ser anterior/)).toBeTruthy()
    expect(h.load).not.toHaveBeenCalled()
    expect(h.download).not.toHaveBeenCalled()
  })
  it('si falla la carga muestra el error y no descarga', async () => {
    h.load.mockRejectedValue(new Error('Sin acceso'))
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar CSV' })[0])
    expect(await screen.findByText('Sin acceso')).toBeTruthy()
    expect(h.download).not.toHaveBeenCalled()
    expect((screen.getAllByRole('button', { name: 'Descargar CSV' })[0] as HTMLButtonElement).disabled).toBe(false)
  })
  it('bloquea los botones mientras genera', async () => {
    let done!: (v: unknown) => void
    h.load.mockReturnValue(new Promise((r) => { done = r }))
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar CSV' })[0])
    expect(await screen.findByText('Generando…')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Descargar CSV' }) as HTMLButtonElement).disabled).toBe(true)
    done({ headers: ['A'], rows: [], dateColumn: null })
    await waitFor(() => expect(h.download).toHaveBeenCalled())
  })
})

describe('reportes en PDF (UI)', () => {
  const fakeBlob = new Blob(['%PDF-'])
  it('genera el PDF con título, empresa, filas y rango, y lo descarga con nombre .pdf', async () => {
    h.pdf.mockResolvedValue(fakeBlob)
    render(<ReportsPanel tenantId="t1" tenantName="Empresa Demo" />)
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-10' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar PDF' })[0])
    await waitFor(() => expect(h.blob).toHaveBeenCalledTimes(1))
    expect(h.pdf).toHaveBeenCalledWith({ title: 'Incidentes y accidentes', organization: 'Empresa Demo', headers: ['Fecha', 'Título'], rows: [['2026-12-01', 'A']], from: '2026-12-01', to: '2026-12-10' })
    expect(h.blob.mock.calls[0][0]).toMatch(/^incidentes-y-accidentes-\d{4}-\d{2}-\d{2}\.pdf$/)
    expect(h.blob.mock.calls[0][1]).toBe(fakeBlob)
    expect(h.download).not.toHaveBeenCalled()
    expect(await screen.findByText(/1 fila\(s\) descargadas/)).toBeTruthy()
  })
  it('el botón de CSV no genera PDF', async () => {
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar CSV' })[0])
    await waitFor(() => expect(h.download).toHaveBeenCalled())
    expect(h.pdf).not.toHaveBeenCalled()
    expect(h.blob).not.toHaveBeenCalled()
  })
  it('rango invertido bloquea también el PDF', async () => {
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-10' } })
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-01' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar PDF' })[0])
    expect(await screen.findByText(/no puede ser anterior/)).toBeTruthy()
    expect(h.pdf).not.toHaveBeenCalled()
  })
  it('si falla el PDF muestra el error y libera los botones', async () => {
    h.pdf.mockRejectedValue(new Error('No se pudo generar el reporte.'))
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar PDF' })[0])
    expect(await screen.findByText('No se pudo generar el reporte.')).toBeTruthy()
    expect(h.blob).not.toHaveBeenCalled()
    expect((screen.getAllByRole('button', { name: 'Descargar PDF' })[0] as HTMLButtonElement).disabled).toBe(false)
  })
  it('solo el botón en curso dice Generando', async () => {
    let done!: (v: Blob) => void
    h.pdf.mockReturnValue(new Promise<Blob>((r) => { done = r }))
    render(<ReportsPanel tenantId="t1" />)
    fireEvent.click(screen.getAllByRole('button', { name: 'Descargar PDF' })[0])
    await screen.findByText('Generando…')
    expect(screen.getAllByRole('button', { name: 'Descargar CSV' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Descargar PDF' })).toHaveLength(1)
    done(fakeBlob)
    await waitFor(() => expect(h.blob).toHaveBeenCalled())
  })
})
