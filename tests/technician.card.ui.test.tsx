// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TechnicianCard } from '../src/components/TechnicianCard'

const a = vi.hoisted(() => ({ technicianCard: vi.fn(), avatarUrl: vi.fn() }))
vi.mock('../src/lib/api', () => a)

const full = {
  member: { id: 'm1', role: 'ext_technician', status: 'active', company_id: 'c1', company_name: 'Servicios Eléctricos' },
  profile: { full_name: 'Luis Gómez', email: 'luis@x.com', phone: '555 123', job_title: 'Electricista', avatar_path: '', skills: ['Soldadura', 'Alta tensión'], years_experience: 6 },
  apt: true,
  documents: [
    { type_name: 'Licencia', state: 'valid', expires_on: '2027-05-01' },
    { type_name: 'Seguro médico', state: 'missing', expires_on: null },
  ],
  courses: [
    { title: 'Trabajo en altura', required: true, state: 'expiring', expires_at: '2027-01-10' },
    { title: 'Primeros auxilios', required: false, state: 'missing', expires_at: null },
  ],
}

beforeEach(() => { a.avatarUrl.mockResolvedValue(null) })
afterEach(() => { cleanup(); a.technicianCard.mockReset(); a.avatarUrl.mockReset() })

const show = (onClose = vi.fn()) => render(<TechnicianCard tenantId="t1" memberId="m1" onClose={onClose} />)

describe('ficha del técnico (pantalla)', () => {
  it('pide la ficha de esa persona y muestra datos, aptitud, documentos y cursos', async () => {
    a.technicianCard.mockResolvedValue(full)
    show()
    expect(await screen.findByText('Luis Gómez')).toBeTruthy()
    expect(a.technicianCard).toHaveBeenCalledWith('t1', 'm1')
    expect(screen.getByText(/Electricista · Servicios Eléctricos/)).toBeTruthy()
    expect(screen.getByText('Apto para trabajar')).toBeTruthy()
    expect(screen.getByText('luis@x.com')).toBeTruthy()
    expect(screen.getByText('555 123')).toBeTruthy()
    expect(screen.getByText('6 año(s)')).toBeTruthy()
    expect(screen.getByText('Soldadura')).toBeTruthy()
    expect(screen.getByText('Alta tensión')).toBeTruthy()
    expect(screen.getByText('Licencia')).toBeTruthy()
    expect(screen.getByText('Vigente')).toBeTruthy()
    expect(screen.getAllByText('Falta')).toHaveLength(2) // un documento y un curso
    expect(screen.getByText('Por vencer')).toBeTruthy()
    expect(screen.getByText(/obligatorio/)).toBeTruthy()
  })
  it('marca "No apto" cuando no lo es', async () => {
    a.technicianCard.mockResolvedValue({ ...full, apt: false })
    show()
    expect(await screen.findByText('No apto')).toBeTruthy()
    expect(screen.queryByText('Apto para trabajar')).toBeNull()
  })
  it('sin aptitud (lector externo) no muestra ni apto ni no apto, ni secciones vacías', async () => {
    a.technicianCard.mockResolvedValue({ ...full, member: { ...full.member, role: 'ext_viewer' }, apt: null, documents: [], courses: [] })
    show()
    await screen.findByText('Luis Gómez')
    expect(screen.queryByText('Apto para trabajar')).toBeNull()
    expect(screen.queryByText('No apto')).toBeNull()
    expect(screen.queryByText('Documentos personales')).toBeNull()
    expect(screen.queryByText('Cursos de seguridad')).toBeNull()
  })
  it('perfil incompleto: guiones y "Sin puesto indicado"', async () => {
    a.technicianCard.mockResolvedValue({ ...full, profile: { ...full.profile, phone: '', job_title: '', skills: [], years_experience: null } })
    show()
    await screen.findByText('Luis Gómez')
    expect(screen.getByText(/Sin puesto indicado/)).toBeTruthy()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3)
  })
  it('deshabilitado se ve', async () => {
    a.technicianCard.mockResolvedValue({ ...full, member: { ...full.member, status: 'disabled' } })
    show()
    expect(await screen.findByText('Deshabilitado')).toBeTruthy()
  })
  it('muestra la foto si tiene y las iniciales si no', async () => {
    a.technicianCard.mockResolvedValue({ ...full, profile: { ...full.profile, avatar_path: 'u/a.png' } })
    a.avatarUrl.mockResolvedValue('https://s/u/a.png')
    show()
    expect(((await screen.findByAltText('Foto de Luis Gómez')) as HTMLImageElement).src).toBe('https://s/u/a.png')
    cleanup()
    a.technicianCard.mockResolvedValue(full)
    show()
    await screen.findByText('Luis Gómez')
    expect(screen.queryByAltText('Foto de Luis Gómez')).toBeNull()
    expect(screen.getByText('L')).toBeTruthy()
  })
  it('no muestra nunca datos de emergencia', async () => {
    a.technicianCard.mockResolvedValue(full)
    show()
    await screen.findByText('Luis Gómez')
    expect(document.body.textContent).not.toMatch(/emergencia/i)
  })
  it('si falla, avisa; Cerrar ficha llama a onClose', async () => {
    a.technicianCard.mockRejectedValue(new Error('Sin acceso'))
    show()
    expect((await screen.findByRole('alert')).textContent).toContain('No se pudo cargar la ficha')
    cleanup()
    a.technicianCard.mockResolvedValue(full)
    const onClose = vi.fn()
    show(onClose)
    fireEvent.click(await screen.findByRole('button', { name: 'Cerrar ficha' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})
