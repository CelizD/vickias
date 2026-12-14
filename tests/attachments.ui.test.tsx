// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Attachments } from '../src/components/Attachments'

const a = vi.hoisted(() => ({ listAttachments: vi.fn(), uploadAttachment: vi.fn(), removeAttachment: vi.fn(), attachmentUrl: vi.fn() }))
vi.mock('../src/lib/api', async (orig) => ({ ...(await orig<object>()), ...a }))

const row = (o = {}) => ({ id: 'a1', file_path: 't1/invoice/i1/x.pdf', file_name: 'Factura.pdf', mime_type: 'application/pdf', size_bytes: 2048, created_at: '2026-12-01T10:00:00Z', uploader: 'Pedro', can_remove: true, ...o })
beforeEach(() => { a.listAttachments.mockResolvedValue([row()]) })
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()); vi.restoreAllMocks() })
const open = async () => { fireEvent.click(screen.getByRole('button', { name: 'Archivos' })); return screen.findByText('Factura.pdf') }

describe('adjuntos (UI)', () => {
  it('no consulta hasta que se abre, y luego muestra nombre, tamaño y quién lo subió', async () => {
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    expect(a.listAttachments).not.toHaveBeenCalled()
    await open()
    expect(a.listAttachments).toHaveBeenCalledWith('invoice', 'i1')
    expect(screen.getByText(/2 KB · Pedro/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ocultar archivos' }).getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar archivos' }))
    expect(screen.queryByText('Factura.pdf')).toBeNull()
  })
  it('sin archivos lo dice', async () => {
    a.listAttachments.mockResolvedValue([])
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd={false} />)
    fireEvent.click(screen.getByRole('button', { name: 'Archivos' }))
    expect(await screen.findByText('Sin archivos.')).toBeTruthy()
  })
  it('solo ofrece agregar si se puede; solo ofrece quitar los que se pueden', async () => {
    a.listAttachments.mockResolvedValue([row(), row({ id: 'a2', file_name: 'Otro.pdf', can_remove: false })])
    const { rerender } = render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd={false} />)
    await open()
    expect(screen.queryByLabelText(/Agregar archivo/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Quitar Factura.pdf' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Quitar Otro.pdf' })).toBeNull()
    rerender(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    expect(screen.getByLabelText(/Agregar archivo/)).toBeTruthy()
  })
  it('sube un archivo y recarga la lista', async () => {
    a.uploadAttachment.mockResolvedValue(undefined)
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    await open()
    const f = new File(['x'], 'nuevo.pdf')
    fireEvent.change(screen.getByLabelText(/Agregar archivo/), { target: { files: [f] } })
    await waitFor(() => expect(a.uploadAttachment).toHaveBeenCalledWith('t1', 'invoice', 'i1', f))
    await waitFor(() => expect(a.listAttachments).toHaveBeenCalledTimes(2))
  })
  it('muestra el error de la subida y no recarga', async () => {
    a.uploadAttachment.mockRejectedValue(new Error('Solo se aceptan archivos PDF, JPG, PNG o XML.'))
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    await open()
    fireEvent.change(screen.getByLabelText(/Agregar archivo/), { target: { files: [new File(['x'], 'a.zip')] } })
    expect(await screen.findByText(/Solo se aceptan/)).toBeTruthy()
    expect(a.listAttachments).toHaveBeenCalledTimes(1)
  })
  it('quita un archivo y recarga', async () => {
    a.removeAttachment.mockResolvedValue(undefined)
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Quitar Factura.pdf' }))
    await waitFor(() => expect(a.removeAttachment).toHaveBeenCalledWith(expect.objectContaining({ id: 'a1' })))
    await waitFor(() => expect(a.listAttachments).toHaveBeenCalledTimes(2))
  })
  it('descarga abriendo la URL temporal en otra pestaña sin opener', async () => {
    a.attachmentUrl.mockResolvedValue('https://signed/url')
    const fakeTab = { opener: window, location: { href: '' }, close: vi.fn() }
    const w = vi.spyOn(window, 'open').mockReturnValue(fakeTab as unknown as Window)
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    fireEvent.click(await open())
    await waitFor(() => expect(fakeTab.location.href).toBe('https://signed/url'))
    expect(w).toHaveBeenCalledWith('about:blank', '_blank')
    expect(fakeTab.opener).toBeNull()
    expect(a.listAttachments).toHaveBeenCalledTimes(1)
  })
  it('muestra el error si no se puede listar o abrir', async () => {
    a.listAttachments.mockRejectedValue(new Error('Sin acceso'))
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    fireEvent.click(screen.getByRole('button', { name: 'Archivos' }))
    expect(await screen.findByText('Sin acceso')).toBeTruthy()
  })
  it('el error al abrir un archivo se muestra', async () => {
    a.attachmentUrl.mockRejectedValue(new Error('No se pudo abrir el archivo.'))
    render(<Attachments tenantId="t1" type="invoice" entityId="i1" canAdd />)
    fireEvent.click(await open())
    expect(await screen.findByText('No se pudo abrir el archivo.')).toBeTruthy()
  })
})
