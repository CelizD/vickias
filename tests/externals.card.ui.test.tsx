// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ExternalsPanel } from '../src/components/ExternalsPanel'

const a = vi.hoisted(() => ({
  listCompanies: vi.fn(), listExternalPeople: vi.fn(), listInvitations: vi.fn(), technicianCard: vi.fn(), avatarUrl: vi.fn(),
  createCompany: vi.fn(), revokeInvitation: vi.fn(), setCompanyStatus: vi.fn(), setExternalMemberStatus: vi.fn(),
  createInvitation: vi.fn(), sendInvitationEmail: vi.fn(),
}))
vi.mock('../src/lib/api', () => a)
vi.mock('../src/lib/auth', () => ({ useAuth: () => ({ session: { user: { id: 'me', email: 'me@x.com' } }, signOut: vi.fn() }) }))

const company = (id: string, name: string) => ({ id, name, kind: 'contractor', tax_id: '', contact_name: '', contact_email: '', contact_phone: '', status: 'active' })
const person = (id: string, cid: string, name: string) => ({ id, user_id: `u-${id}`, external_company_id: cid, role: 'ext_technician', status: 'active', name, email: `${id}@x.com` })
const card = (name: string) => ({
  member: { id: 'x', role: 'ext_technician', status: 'active', company_id: 'c1', company_name: 'Acme' },
  profile: { full_name: name, email: 'a@b.c', phone: '', job_title: 'Soldador', avatar_path: '', skills: [], years_experience: null },
  apt: true, documents: [], courses: [],
})

beforeEach(() => {
  a.listCompanies.mockResolvedValue([company('c1', 'Acme'), company('c2', 'Beta')])
  a.listExternalPeople.mockResolvedValue([person('p1', 'c1', 'Luis'), person('p2', 'c2', 'Rosa')])
  a.listInvitations.mockResolvedValue([])
  a.avatarUrl.mockResolvedValue(null)
})
afterEach(() => { cleanup(); Object.values(a).forEach((f) => f.mockReset()) })

async function openCompany(name: string) {
  render(<ExternalsPanel tenant={{ id: 't1', name: 'Acme SA' }} canManage={false} />)
  const li = (await screen.findByText(name)).closest('li') as HTMLElement
  fireEvent.click(within(li).getByRole('button', { name: 'Gestionar' }))
  await within(li).findByRole('button', { name: 'Cerrar' })
  return li
}

describe('empresa: ver la ficha de un técnico', () => {
  it('abre la ficha de la persona elegida y la cierra', async () => {
    a.technicianCard.mockResolvedValue(card('Luis Gómez'))
    const li = await openCompany('Acme')
    expect(a.technicianCard).not.toHaveBeenCalled()
    fireEvent.click(within(li).getByRole('button', { name: 'Ver ficha' }))
    expect(await screen.findByLabelText('Ficha de Luis Gómez')).toBeTruthy()
    expect(a.technicianCard).toHaveBeenCalledWith('t1', 'p1')
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar ficha' }))
    expect(screen.queryByLabelText('Ficha de Luis Gómez')).toBeNull()
  })
  it('el botón alterna entre "Ver ficha" y "Ocultar ficha"', async () => {
    a.technicianCard.mockResolvedValue(card('Luis Gómez'))
    const li = await openCompany('Acme')
    fireEvent.click(screen.getByRole('button', { name: 'Ver ficha' }))
    expect(await screen.findByRole('button', { name: 'Ocultar ficha' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar ficha' }))
    expect(screen.getByRole('button', { name: 'Ver ficha' })).toBeTruthy()
    expect(li).toBeTruthy()
  })
  it('la ficha de una persona no aparece dentro de otra empresa', async () => {
    a.technicianCard.mockResolvedValue(card('Luis Gómez'))
    await openCompany('Acme')
    fireEvent.click(screen.getByRole('button', { name: 'Ver ficha' }))
    await screen.findByLabelText('Ficha de Luis Gómez')
    const beta = (await screen.findByText('Beta')).closest('li') as HTMLElement
    fireEvent.click(within(beta).getByRole('button', { name: 'Gestionar' }))
    await within(beta).findByText('Rosa')
    expect(a.technicianCard).toHaveBeenCalledTimes(1)
    expect(a.technicianCard).toHaveBeenCalledWith('t1', 'p1')
    expect(screen.queryByLabelText('Ficha de Luis Gómez')).toBeNull() // Rosa es de Beta: la ficha de Luis no se pinta ahí
  })
})
