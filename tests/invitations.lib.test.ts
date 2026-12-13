import { describe, expect, it } from 'vitest'
import { buildInviteLink, buildInviteMailto, isValidEmail, slugify } from '../src/lib/invitations'

describe('slugify', () => {
  it('quita acentos y símbolos', () => {
    expect(slugify('Mecánica Ñandú S.A. de C.V.')).toBe('mecanica-nandu-s-a-de-c-v')
  })
  it('cumple el formato que exige la base de datos', () => {
    const re = /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/
    for (const n of ['A', 'ab', '  ¡¡Hola!!  ', 'x'.repeat(200), '123', 'Empresa — Norte']) {
      expect(slugify(n)).toMatch(re)
    }
  })
})

describe('enlaces de invitación', () => {
  it('construye el enlace sin doble barra', () => {
    expect(buildInviteLink('https://app.test/', 'abc123')).toBe('https://app.test/invitar/abc123')
  })
  it('el mailto codifica caracteres especiales', () => {
    const m = buildInviteMailto('a+b@x.com', 'https://app.test/invitar/t', 'Café & Cía')
    expect(m.startsWith('mailto:a%2Bb%40x.com?subject=')).toBe(true)
    expect(m).toContain(encodeURIComponent('Café & Cía'))
  })
  it('valida correos', () => {
    expect(isValidEmail('a@b.co')).toBe(true)
    expect(isValidEmail('a@b')).toBe(false)
    expect(isValidEmail('a b@c.co')).toBe(false)
  })
})
