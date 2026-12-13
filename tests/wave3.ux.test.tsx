// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { csvCell } from '../src/lib/csv'
import { looksLikeXml, sniffAvatarMime } from '../src/lib/documents'
import { pdfSafe } from '../src/lib/pdf'
import { consumeBillingParam } from '../src/lib/pwa'
import { useAsync } from '../src/lib/useAsync'

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

describe('Ola 3 — correcciones de frontend y UX', () => {
  it('H10: useAsync ignora respuestas lentas anteriores cuando cambian las dependencias', async () => {
    const resolvers: Array<(v: string) => void> = []
    function Box({ id }: { id: string }) {
      const state = useAsync(
        () =>
          new Promise<string>((resolve) => {
            resolvers.push(resolve)
          }),
        [id],
      )
      return <p>{state.data ?? 'cargando'}</p>
    }

    const { rerender } = render(<Box id="1" />)
    rerender(<Box id="2" />)
    expect(resolvers).toHaveLength(2)

    await act(async () => {
      resolvers[1]('nuevo')
      await Promise.resolve()
    })
    expect(screen.getByText('nuevo')).toBeTruthy()

    await act(async () => {
      resolvers[0]('viejo')
      await Promise.resolve()
    })
    expect(screen.getByText('nuevo')).toBeTruthy()
  })

  it('H11: sniffAvatarMime valida JPG/PNG/WebP reales y looksLikeXml rechaza SVG/DOCTYPE/XHTML', () => {
    expect(sniffAvatarMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(sniffAvatarMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffAvatarMime(new TextEncoder().encode('RIFF1234WEBP'))).toBe('image/webp')
    expect(sniffAvatarMime(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull()

    expect(looksLikeXml(new TextEncoder().encode('<?xml version="1.0"?><cfdi:Comprobante />'))).toBe(true)
    expect(looksLikeXml(new TextEncoder().encode('<?xml version="1.0"?><svg onload="alert(1)"/>'))).toBe(false)
    expect(looksLikeXml(new TextEncoder().encode('<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY x SYSTEM "file:///etc/passwd">]>'))).toBe(false)
  })

  it('H14: consumeBillingParam lee ?billing=success y lo elimina de la URL', () => {
    window.history.replaceState(null, '', '/?billing=success&foo=1')
    expect(consumeBillingParam()).toBe('success')
    expect(window.location.search).toBe('?foo=1')
    expect(consumeBillingParam()).toBeNull()
  })

  it('M18: csvCell bloquea fórmulas tras espacios o saltos y pdfSafe convierte € y NaN', () => {
    expect(csvCell(' =1+1')).toBe("' =1+1")
    expect(csvCell('\n=SUM(A1)')).toBe('"\'\n=SUM(A1)"')
    expect(pdfSafe('Total: 50 €')).toBe('Total: 50 EUR')
    expect(pdfSafe(Number.NaN)).toBe('')
  })
})
