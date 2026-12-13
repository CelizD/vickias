import { describe, expect, it } from 'vitest'
import { csvCell, safeFilename, toCsv } from '../src/lib/csv'

describe('csv', () => {
  it('escapa comas, comillas y saltos de línea', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('di "hola"')).toBe('"di ""hola"""')
    expect(csvCell('uno\ndos')).toBe('"uno\ndos"')
    expect(csvCell('uno\r\ndos')).toBe('"uno\r\ndos"')
    expect(csvCell('simple')).toBe('simple')
  })
  it('neutraliza fórmulas en texto (= + - @ tab retorno) pero no toca números', () => {
    for (const f of ['=1+1', '+SUMA(A1)', '-2+3', '@cmd', '\tx', '\rx']) expect(csvCell(f).replace(/^"/, '')).toMatch(/^'/)
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe(`"'=HYPERLINK(""http://x"",""y"")"`)
    expect(csvCell(-5)).toBe('-5')
    expect(csvCell(12.5)).toBe('12.5')
    expect(csvCell('a=b')).toBe('a=b')
  })
  it('vacíos, booleanos y no finitos', () => {
    expect(csvCell(null)).toBe('')
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(true)).toBe('Sí')
    expect(csvCell(false)).toBe('No')
    expect(csvCell(NaN)).toBe('')
    expect(csvCell(Infinity)).toBe('')
    expect(csvCell(0)).toBe('0')
    expect(csvCell('')).toBe('')
  })
  it('arma el archivo con BOM, encabezados y CRLF', () => {
    const out = toCsv(['Nombre', 'Monto'], [['Ñandú, S.A.', 10], ['x', null]])
    expect(out).toBe('﻿Nombre,Monto\r\n"Ñandú, S.A.",10\r\nx,\r\n')
    expect(toCsv(['A'], [])).toBe('﻿A\r\n')
  })
  it('nombre de archivo sin acentos ni símbolos', () => {
    expect(safeFilename('Cotizaciones y facturas', '2026-12-13')).toBe('cotizaciones-y-facturas-2026-12-13.csv')
    expect(safeFilename('Órdenes de compra', '2026-12-13')).toBe('ordenes-de-compra-2026-12-13.csv')
    expect(safeFilename('///', '2026-12-13')).toBe('reporte-2026-12-13.csv')
  })
})
