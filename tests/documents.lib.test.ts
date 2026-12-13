import { describe, expect, it } from 'vitest'
import { buildStoragePath, daysUntil, describeExpiry, formatBytes, looksLikeXml, safeFileName, sniffMime, validateAttachment, validateFile } from '../src/lib/documents'

const bytes = (...n: number[]) => new Uint8Array(n)

describe('sniffMime', () => {
  it('reconoce PDF, JPG y PNG por sus primeros bytes', () => {
    expect(sniffMime(bytes(0x25, 0x50, 0x44, 0x46, 0x2d, 0x31))).toBe('application/pdf')
    expect(sniffMime(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg')
    expect(sniffMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe('image/png')
  })
  it('rechaza ejecutables, scripts y archivos truncados', () => {
    expect(sniffMime(bytes(0x4d, 0x5a, 0x90, 0x00))).toBeNull() // MZ (exe)
    expect(sniffMime(new TextEncoder().encode('<script>alert(1)</script>'))).toBeNull()
    expect(sniffMime(bytes(0x89, 0x50))).toBeNull()
    expect(sniffMime(bytes())).toBeNull()
  })
})

describe('validateFile', () => {
  it('no se deja engañar por la extensión', async () => {
    const fake = new File([new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 1, 2, 3])], 'seguro.pdf', { type: 'application/pdf' })
    expect((await validateFile(fake)).ok).toBe(false)
    const real = new File([new TextEncoder().encode('%PDF-1.7 contenido')], 'x.bin')
    expect(await validateFile(real)).toEqual({ ok: true, mime: 'application/pdf' })
  })
  it('rechaza vacío y demasiado grande', async () => {
    expect((await validateFile(new File([], 'a.pdf'))).ok).toBe(false)
    const big = { size: 10 * 1024 * 1024 + 1, slice: () => new Blob([]) } as unknown as File
    const r = await validateFile(big)
    expect(r.ok).toBe(false)
  })
})

describe('nombres y rutas', () => {
  it('limpia el nombre pero conserva la extensión', () => {
    expect(safeFileName('Póliza de seguro 2026 (final).pdf')).toBe('Poliza_de_seguro_2026_final_.pdf')
    expect(safeFileName('../../etc/passwd')).toBe('etc_passwd')
    expect(safeFileName('.....')).toBe('archivo')
  })
  it('la ruta cumple el formato que exige la base de datos', () => {
    const re = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,200}$/
    const t = '11111111-1111-1111-1111-111111111111'
    const c = '22222222-2222-2222-2222-222222222222'
    expect(buildStoragePath(t, c, 'Mi Póliza ñ.PDF', '33333333-3333-3333-3333-333333333333')).toMatch(re)
    expect(buildStoragePath(t, c, 'x'.repeat(500) + '.pdf', '33333333-3333-3333-3333-333333333333')).toMatch(re)
  })
})

describe('fechas', () => {
  const today = new Date(2026, 11, 13) // 13 dic 2026 (hora local)
  it('cuenta días calendario', () => {
    expect(daysUntil('2026-12-13', today)).toBe(0)
    expect(daysUntil('2026-12-20', today)).toBe(7)
    expect(daysUntil('2026-12-12', today)).toBe(-1)
    expect(daysUntil('2027-01-12', today)).toBe(30)
  })
  it('describe el vencimiento', () => {
    expect(describeExpiry(null, today)).toBe('Sin vencimiento')
    expect(describeExpiry('2026-12-13', today)).toBe('Vence hoy')
    expect(describeExpiry('2026-12-18', today)).toBe('Vence en 5 día(s)')
    expect(describeExpiry('2026-12-10', today)).toBe('Venció hace 3 día(s)')
  })
})

describe('validateAttachment / looksLikeXml / formatBytes', () => {
  const f = (content: BlobPart[], name = 'a') => new File(content, name)
  it('acepta PDF, JPG, PNG y XML (con o sin BOM y espacios)', async () => {
    expect(await validateAttachment(f([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d])]))).toEqual({ ok: true, mime: 'application/pdf' })
    expect(await validateAttachment(f(['<?xml version="1.0"?><a/>']))).toEqual({ ok: true, mime: 'application/xml' })
    expect(await validateAttachment(f(['﻿<?xml version="1.0"?><a/>']))).toEqual({ ok: true, mime: 'application/xml' })
    expect(await validateAttachment(f(['\n  \t<?xml version="1.0"?><a/>']))).toEqual({ ok: true, mime: 'application/xml' })
  })
  it('rechaza vacío, grande, HTML y XML disfrazado', async () => {
    expect(await validateAttachment(f([]))).toMatchObject({ ok: false, error: expect.stringMatching(/vacío/) })
    expect(await validateAttachment(f([new Uint8Array(10 * 1024 * 1024 + 1)]))).toMatchObject({ ok: false, error: expect.stringMatching(/10 MB/) })
    expect(await validateAttachment(f(['<html><?xml ?>']))).toMatchObject({ ok: false, error: expect.stringMatching(/PDF, JPG, PNG o XML/) })
    expect(await validateAttachment(f(['<?xm']))).toMatchObject({ ok: false })
    expect(looksLikeXml(new Uint8Array([]))).toBe(false)
  })
  it('formatea tamaños', () => {
    expect(formatBytes(500)).toBe('500 B')
    expect(formatBytes(1000)).toBe('1000 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(1024)).toBe('1 KB')
    expect(formatBytes(1024 * 1024)).toBe('1.0 MB')
    expect(formatBytes(5.5 * 1024 * 1024)).toBe('5.5 MB')
  })
})
