// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IncidentsPanel } from '../src/components/IncidentsPanel'

const a = vi.hoisted(() => ({ listIncidents: vi.fn(), incidentDetail: vi.fn(), reportIncident: vi.fn(), addIncidentUpdate: vi.fn(), setIncidentStatus: vi.fn() }))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))

const row = { id: 'i1', title: 'Caída de escalera', kind: 'injury', severity: 'high', status: 'open', location: 'Nave', occurred_at: '2026-12-01T10:00:00Z', company_id: 'c1', company_name: 'Acme', reporter: 'Ana', created_at: '2026-12-01T10:00:00Z' }
const detail = (status: string) => ({ ...row, status, description: 'Se cayó', closed_at: null, work_title: null, updates: [{ kind: 'note', body: 'Primera nota', created_at: '2026-12-02T10:00:00Z', author: 'Luis' }] })

beforeEach(() => { a.listIncidents.mockResolvedValue([row]); a.incidentDetail.mockResolvedValue(detail('open')) })
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

describe('incidentes (UI)', () => {
  it('lista, abre el detalle y muestra el seguimiento', async () => {
    render(<IncidentsPanel tenantId="t1" canManage canReport />)
    fireEvent.click(await screen.findByText('Caída de escalera'))
    expect(await screen.findByText('Primera nota')).toBeTruthy()
    expect(screen.getByText('Alta')).toBeTruthy()
  })
  it('sin incidentes lo dice', async () => {
    a.listIncidents.mockResolvedValue([])
    render(<IncidentsPanel tenantId="t1" canManage={false} canReport={false} />)
    expect(await screen.findByText('No hay incidentes registrados.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Reportar incidente' })).toBeNull()
  })
  it('el filtro de estado vuelve a consultar', async () => {
    render(<IncidentsPanel tenantId="t1" canManage canReport />)
    await screen.findByText('Caída de escalera')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'closed' } })
    await waitFor(() => expect(a.listIncidents).toHaveBeenLastCalledWith('t1', 'closed'))
  })
  it('reporta un incidente y recarga la lista', async () => {
    a.reportIncident.mockResolvedValue('i2')
    render(<IncidentsPanel tenantId="t1" canManage={false} canReport />)
    await screen.findByText('Caída de escalera')
    fireEvent.click(screen.getByRole('button', { name: 'Reportar incidente' }))
    fireEvent.change(screen.getByLabelText('Título'), { target: { value: 'Derrame de aceite' } })
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }))
    await waitFor(() => expect(a.reportIncident).toHaveBeenCalledWith('t1', expect.objectContaining({ title: 'Derrame de aceite', kind: 'near_miss', severity: 'low' })))
    await waitFor(() => expect(a.listIncidents).toHaveBeenCalledTimes(2))
  })
  it('muestra el error al reportar y mantiene el formulario', async () => {
    a.reportIncident.mockRejectedValue(new Error('El título debe tener entre 3 y 160 caracteres.'))
    render(<IncidentsPanel tenantId="t1" canManage={false} canReport />)
    await screen.findByText('Caída de escalera')
    fireEvent.click(screen.getByRole('button', { name: 'Reportar incidente' }))
    fireEvent.click(screen.getByRole('button', { name: 'Enviar reporte' }))
    expect(await screen.findByText(/título debe tener/)).toBeTruthy()
    expect(a.listIncidents).toHaveBeenCalledTimes(1)
  })
  it('quien gestiona cierra con la nota; el error del servidor se muestra', async () => {
    a.setIncidentStatus.mockRejectedValueOnce(new Error('Para cerrar escribe cómo se resolvió')).mockResolvedValue(undefined)
    render(<IncidentsPanel tenantId="t1" canManage canReport />)
    fireEvent.click(await screen.findByText('Caída de escalera'))
    await screen.findByText('Primera nota')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar incidente' }))
    expect(await screen.findByText(/cómo se resolvió/, { selector: '[role="alert"], .error, p, div' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Nota o actualización/), { target: { value: 'Se reparó' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar incidente' }))
    await waitFor(() => expect(a.setIncidentStatus).toHaveBeenLastCalledWith('i1', 'closed', 'Se reparó'))
  })
  it('quien no gestiona no ve botones de estado, pero sí agrega notas', async () => {
    a.addIncidentUpdate.mockResolvedValue(undefined)
    render(<IncidentsPanel tenantId="t1" canManage={false} canReport />)
    fireEvent.click(await screen.findByText('Caída de escalera'))
    await screen.findByText('Primera nota')
    expect(screen.queryByRole('button', { name: 'Cerrar incidente' })).toBeNull()
    fireEvent.change(screen.getByLabelText(/Nota o actualización/), { target: { value: 'Más datos' } })
    fireEvent.click(screen.getByRole('button', { name: 'Agregar nota' }))
    await waitFor(() => expect(a.addIncidentUpdate).toHaveBeenCalledWith('i1', 'Más datos'))
  })
  it('cerrado: solo permite reabrir, sin notas', async () => {
    a.incidentDetail.mockResolvedValue(detail('closed'))
    render(<IncidentsPanel tenantId="t1" canManage canReport />)
    fireEvent.click(await screen.findByText('Caída de escalera'))
    await screen.findByText('Primera nota')
    expect(screen.getByRole('button', { name: 'Reabrir' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Agregar nota' })).toBeNull()
  })
})
