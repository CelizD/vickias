import { describe, expect, it } from 'vitest'
import { configProblem } from '../src/lib/supabase'

const URL_OK = 'https://dhdaaqilylphzscdfvcz.supabase.co'
const KEY_OK = 'sb_publishable_abcdefghijklmnop'

describe('configProblem', () => {
  it('acepta una configuración correcta (clave nueva o anon clásica) y localhost', () => {
    expect(configProblem(URL_OK, KEY_OK)).toBeNull()
    expect(configProblem(URL_OK + '/', 'eyJhbGciOi.eyJpc3MiOi.firma')).toBeNull()
    expect(configProblem('http://localhost:54321', KEY_OK)).toBeNull()
  })
  it('explica qué falta', () => {
    expect(configProblem(undefined, undefined)).toMatch(/Faltan/)
    expect(configProblem(undefined, KEY_OK)).toMatch(/Falta VITE_SUPABASE_URL/)
    expect(configProblem(URL_OK, undefined)).toMatch(/Falta VITE_SUPABASE_ANON_KEY/)
    expect(configProblem('', '')).toMatch(/Faltan/)
  })
  it('detecta una URL mal escrita (sin https, con comillas, con ruta, no URL)', () => {
    expect(configProblem('dhdaaqilylphzscdfvcz.supabase.co', KEY_OK)).toMatch(/no es una dirección válida/)
    expect(configProblem('"' + URL_OK + '"', KEY_OK)).toMatch(/no es una dirección válida/)
    expect(configProblem('http://dhdaaqilylphzscdfvcz.supabase.co', KEY_OK)).toMatch(/https/)
    expect(configProblem(URL_OK + '/rest/v1', KEY_OK)).toMatch(/sin \/rest\/v1/)
    expect(configProblem('no es una url', KEY_OK)).toMatch(/válida/)
  })
  it('detecta una clave con comillas o espacios y avisa si es la secreta, sin repetirla', () => {
    expect(configProblem(URL_OK, '"' + KEY_OK + '"')).toMatch(/comillas/)
    expect(configProblem(URL_OK, 'sb publishable')).toMatch(/espacios/)
    const secret = 'sb_secret_SUPERSECRETO123'
    const msg = configProblem(URL_OK, secret)
    expect(msg).toMatch(/SECRETA/)
    expect(msg).not.toContain('SUPERSECRETO')
  })
})
