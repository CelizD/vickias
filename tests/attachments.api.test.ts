import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  calls: [] as Array<[string, unknown]>,
  result: {} as Record<string, { data: unknown; error: { message: string } | null }>,
  uploadError: null as { message: string } | null,
  removed: [] as string[][],
  uploaded: [] as Array<{ bucket: string; path: string; opts: unknown }>,
  signed: [] as Array<{ path: string; ttl: number; opts: unknown }>,
}))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: async (n: string, a: unknown) => { h.calls.push([n, a]); return h.result[n] ?? { data: null, error: null } },
    storage: {
      from: (bucket: string) => ({
        upload: async (path: string, _f: File, opts: unknown) => { h.uploaded.push({ bucket, path, opts }); return { error: h.uploadError } },
        remove: async (paths: string[]) => { h.removed.push(paths); return { error: null } },
        createSignedUrl: async (path: string, ttl: number, opts: unknown) => { h.signed.push({ path, ttl, opts }); return { data: { signedUrl: 'https://x/y' }, error: null } },
      }),
    },
  },
}))
import { attachmentUrl, listAttachments, removeAttachment, uploadAttachment } from '../src/lib/api'

const pdf = (name = 'Factura Ñandú 1.pdf') => new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2])], name)
beforeEach(() => { h.calls.length = 0; h.result = {}; h.uploadError = null; h.removed.length = 0; h.uploaded.length = 0; h.signed.length = 0 })

describe('adjuntos (api)', () => {
  it('sube al bucket attachments con ruta tenant/tipo/registro/uuid-nombre y registra', async () => {
    h.result.add_attachment = { data: 'a1', error: null }
    await uploadAttachment('t1', 'invoice', 'inv1', pdf())
    expect(h.uploaded).toHaveLength(1)
    expect(h.uploaded[0].bucket).toBe('attachments')
    expect(h.uploaded[0].path).toMatch(/^t1\/invoice\/inv1\/[0-9a-f-]{36}-Factura_Nandu_1\.pdf$/)
    expect(h.uploaded[0].opts).toEqual({ contentType: 'application/pdf', upsert: false })
    const [name, args] = h.calls[0] as [string, Record<string, unknown>]
    expect(name).toBe('add_attachment')
    expect(args).toMatchObject({ p_type: 'invoice', p_entity: 'inv1', p_path: h.uploaded[0].path, p_file_name: 'Factura Ñandú 1.pdf', p_mime: 'application/pdf', p_size: 7 })
  })
  it('acepta XML y lo sube con su tipo', async () => {
    await uploadAttachment('t1', 'invoice', 'inv1', new File(['<?xml version="1.0"?><cfdi/>'], 'cfdi.xml'))
    expect(h.uploaded[0].opts).toEqual({ contentType: 'application/xml', upsert: false })
    expect((h.calls[0][1] as { p_mime: string }).p_mime).toBe('application/xml')
  })
  it('rechaza lo que no es PDF, imagen o XML sin tocar el servidor', async () => {
    await expect(uploadAttachment('t1', 'contract', 'c1', new File(['<html>'], 'a.pdf'))).rejects.toThrow(/PDF, JPG, PNG o XML/)
    await expect(uploadAttachment('t1', 'contract', 'c1', new File([], 'a.pdf'))).rejects.toThrow(/vacío/)
    expect(h.uploaded).toHaveLength(0)
    expect(h.calls).toHaveLength(0)
  })
  it('si falla la subida no registra', async () => {
    h.uploadError = { message: 'boom' }
    await expect(uploadAttachment('t1', 'contract', 'c1', pdf())).rejects.toThrow(/No se pudo subir/)
    expect(h.calls).toHaveLength(0)
  })
  it('si falla el registro borra el archivo y muestra el error del servidor', async () => {
    h.result.add_attachment = { data: null, error: { message: 'No puedes adjuntar archivos aquí' } }
    await expect(uploadAttachment('t1', 'contract', 'c1', pdf())).rejects.toThrow(/No puedes adjuntar/)
    expect(h.removed).toEqual([[h.uploaded[0].path]])
  })
  it('lista con los parámetros correctos', async () => {
    h.result.list_attachments = { data: [{ id: 'a1' }], error: null }
    expect(await listAttachments('quote', 'q1')).toHaveLength(1)
    expect(h.calls[0]).toEqual(['list_attachments', { p_type: 'quote', p_entity: 'q1' }])
    h.result.list_attachments = { data: null, error: null }
    expect(await listAttachments('quote', 'q1')).toEqual([])
    h.result.list_attachments = { data: null, error: { message: 'Sin acceso' } }
    await expect(listAttachments('quote', 'q1')).rejects.toThrow(/Sin acceso/)
  })
  it('quita el registro y luego intenta borrar el archivo; si el registro falla no borra nada', async () => {
    await removeAttachment({ id: 'a1', file_path: 't1/contract/c1/x.pdf' })
    expect(h.calls[0]).toEqual(['remove_attachment', { p_attachment: 'a1' }])
    expect(h.removed).toEqual([['t1/contract/c1/x.pdf']])
    h.removed.length = 0
    h.result.remove_attachment = { data: null, error: { message: 'No puedes quitar este archivo' } }
    await expect(removeAttachment({ id: 'a1', file_path: 'p' })).rejects.toThrow(/No puedes quitar/)
    expect(h.removed).toHaveLength(0)
  })
  it('la URL dura 60 s y fuerza la descarga con el nombre original', async () => {
    expect(await attachmentUrl({ file_path: 'p', file_name: 'Factura.pdf' })).toBe('https://x/y')
    expect(h.signed[0]).toEqual({ path: 'p', ttl: 60, opts: { download: 'Factura.pdf' } })
  })
})
