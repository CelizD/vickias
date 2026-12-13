// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GUIDE_STEPS, WelcomeGuide, guideSeen, useGuide } from '../src/components/WelcomeGuide'

function Host({ userId, kind }: { userId: string; kind: 'staff' | 'external' }) {
  const g = useGuide(userId, kind)
  return (
    <>
      <button onClick={g.reopen}>Guía</button>
      <WelcomeGuide userId={userId} kind={kind} open={g.open} onClose={g.close} />
    </>
  )
}
beforeEach(() => localStorage.clear())
afterEach(cleanup)

describe('guía de bienvenida', () => {
  it('se muestra sola la primera vez, con los pasos de su rol', () => {
    render(<Host userId="u1" kind="staff" />)
    expect(screen.getByRole('dialog', { name: GUIDE_STEPS.staff.title })).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(GUIDE_STEPS.staff.steps.length)
  })
  it('el portal externo tiene su propia guía', () => {
    render(<Host userId="u1" kind="external" />)
    expect(screen.getByRole('dialog', { name: GUIDE_STEPS.external.title })).toBeTruthy()
    expect(GUIDE_STEPS.external.steps).not.toEqual(GUIDE_STEPS.staff.steps)
  })
  it('«Entendido» la cierra y no vuelve a salir sola, pero «Guía» la reabre', () => {
    const { unmount } = render(<Host userId="u1" kind="staff" />)
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(guideSeen('u1', 'staff')).toBe(true)
    unmount()
    render(<Host userId="u1" kind="staff" />)
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Guía' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
  it('se recuerda por persona y por tipo de guía', () => {
    const { unmount } = render(<Host userId="u1" kind="staff" />)
    fireEvent.click(screen.getByRole('button', { name: 'Entendido' }))
    unmount()
    expect(guideSeen('u2', 'staff')).toBe(false)
    expect(guideSeen('u1', 'external')).toBe(false)
    render(<Host userId="u2" kind="staff" />)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
  it('si el navegador no permite almacenamiento, no molesta', () => {
    const orig = Storage.prototype.getItem
    Storage.prototype.getItem = () => { throw new Error('bloqueado') }
    try { expect(guideSeen('u1', 'staff')).toBe(true) } finally { Storage.prototype.getItem = orig }
  })
})
