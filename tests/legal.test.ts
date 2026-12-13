import { describe, expect, it } from 'vitest'
import { LEGAL_VERSION, hasPlaceholders, legalEntity, privacyDoc, termsDoc } from '../src/lib/legal'

const full = { name: 'Acme S.A. de C.V.', address: 'Calle 1, CDMX', email: 'privacidad@acme.test' }
const text = (d: { sections: Array<{ heading: string; body: string[] }> }) => d.sections.flatMap((s) => [s.heading, ...s.body]).join('\n')

describe('datos de la empresa operadora', () => {
  it('toma las variables públicas y recorta espacios', () => {
    expect(legalEntity({ VITE_LEGAL_ENTITY: ' Acme ', VITE_LEGAL_ADDRESS: 'Calle 1', VITE_LEGAL_EMAIL: 'a@b.test' })).toEqual({ name: 'Acme', address: 'Calle 1', email: 'a@b.test' })
  })
  it('sin valor (o solo espacios) deja un marcador visible', () => {
    const e = legalEntity({ VITE_LEGAL_ENTITY: '   ' })
    expect(e.name).toMatch(/^\[/)
    expect(e.address).toMatch(/^\[/)
    expect(hasPlaceholders(e)).toBe(true)
    expect(hasPlaceholders(full)).toBe(false)
    expect(hasPlaceholders({ ...full, email: '[X]' })).toBe(true)
  })
})
describe('contenido del borrador', () => {
  it('el aviso nombra a la empresa, el correo, los proveedores de infraestructura y los derechos', () => {
    const t = text(privacyDoc(full))
    for (const s of [full.name, full.address, full.email, 'Supabase', 'Stripe', 'Resend', 'Descargar mis datos', 'baja de cuenta', 'contacto de emergencia', LEGAL_VERSION]) expect(t).toContain(s)
    expect(t).toContain('180 días') // coincide con la retención real de notificaciones
    expect(t).toContain('90 días')
  })
  it('los términos incluyen contacto, versión y marcadores por definir', () => {
    const t = text(termsDoc(full))
    expect(t).toContain(full.name)
    expect(t).toContain(full.email)
    expect(t).toContain(LEGAL_VERSION)
    expect(t).toMatch(/\[LEY Y JURISDICCIÓN/)
  })
  it('sin datos de la empresa, los marcadores aparecen en el texto', () => {
    expect(text(privacyDoc(legalEntity({})))).toContain('[RAZÓN SOCIAL POR DEFINIR]')
  })
  it('no hay secciones vacías', () => {
    for (const d of [privacyDoc(full), termsDoc(full)]) for (const s of d.sections) { expect(s.heading).toBeTruthy(); expect(s.body.length).toBeGreaterThan(0) }
  })
})
