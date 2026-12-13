import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rpcCalls: [] as Array<[string, unknown]>,
  rpcResult: {} as Record<string, { data: unknown; error: { message: string } | null }>,
  uploaded: [] as string[],
  removed: [] as string[][],
  uploadError: null as { message: string } | null,
  user: { id: 'me' } as { id: string } | null,
}))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
    rpc: async (name: string, args: unknown) => {
      h.rpcCalls.push([name, args])
      return h.rpcResult[name] ?? { data: null, error: null }
    },
    storage: {
      from: () => ({
        upload: async (path: string) => { if (!h.uploadError) h.uploaded.push(path); return { error: h.uploadError } },
        remove: async (paths: string[]) => { h.removed.push(paths); return { error: null } },
        createSignedUrl: async (path: string) => (path === 'bad' ? { data: null, error: { message: 'x' } } : { data: { signedUrl: `https://s/${path}` }, error: null }),
      }),
    },
  },
}))
import { avatarUrl, checkAvatarFile, checkProfileFields, getMyProfile, removeAvatar, updateMyProfile, uploadAvatar } from '../src/lib/api'

const ok = { fullName: 'Ana Pérez', phone: '+52 55 1234', jobTitle: 'Técnica', emergencyName: 'Luis', emergencyPhone: '555 000' }
const file = (type: string, size: number) => ({ type, size }) as unknown as File

beforeEach(() => {
  h.rpcCalls.length = 0
  h.rpcResult = {}
  h.uploaded.length = 0
  h.removed.length = 0
  h.uploadError = null
  h.user = { id: 'me' }
})

describe('perfil: datos', () => {
  it('traduce la respuesta del servidor', async () => {
    h.rpcResult.my_profile = { data: { id: 'me', email: 'a@b.c', full_name: 'Ana', phone: '1', job_title: 'T', emergency_name: 'L', emergency_phone: '2', avatar_path: 'me/x.png' }, error: null }
    expect(await getMyProfile()).toEqual({ id: 'me', email: 'a@b.c', fullName: 'Ana', phone: '1', jobTitle: 'T', emergencyName: 'L', emergencyPhone: '2', avatarPath: 'me/x.png' })
  })
  it('falla si no hay perfil', async () => {
    await expect(getMyProfile()).rejects.toThrow('No se encontró')
  })
  it('valida antes de llamar al servidor', () => {
    expect(checkProfileFields(ok)).toBeNull()
    expect(checkProfileFields({ ...ok, fullName: 'A' })).toContain('entre 2 y 120')
    expect(checkProfileFields({ ...ok, fullName: 'x'.repeat(121) })).toContain('entre 2 y 120')
    expect(checkProfileFields({ ...ok, fullName: 'Al' })).toBeNull()
    expect(checkProfileFields({ ...ok, jobTitle: 'x'.repeat(81) })).toContain('80')
    expect(checkProfileFields({ ...ok, jobTitle: 'x'.repeat(80) })).toBeNull()
    expect(checkProfileFields({ ...ok, phone: '55abc' })).toContain('teléfono')
    expect(checkProfileFields({ ...ok, emergencyPhone: 'hola' })).toContain('emergencia')
    expect(checkProfileFields({ ...ok, emergencyName: 'x'.repeat(121) })).toContain('120')
  })
  it('envía los campos al servidor con los nombres correctos', async () => {
    await updateMyProfile(ok)
    expect(h.rpcCalls).toEqual([['update_my_profile', { p_full_name: 'Ana Pérez', p_phone: '+52 55 1234', p_job_title: 'Técnica', p_emergency_name: 'Luis', p_emergency_phone: '555 000' }]])
  })
  it('no llama al servidor si no pasa la validación; propaga errores del servidor', async () => {
    await expect(updateMyProfile({ ...ok, fullName: '' })).rejects.toThrow()
    expect(h.rpcCalls).toHaveLength(0)
    h.rpcResult.update_my_profile = { data: null, error: { message: 'boom' } }
    await expect(updateMyProfile(ok)).rejects.toThrow('boom')
  })
})

describe('perfil: foto', () => {
  it('valida tipo y tamaño (2 MB exactos sí, +1 byte no)', () => {
    expect(checkAvatarFile(file('image/png', 1000))).toBeNull()
    expect(checkAvatarFile(file('image/jpeg', 2 * 1024 * 1024))).toBeNull()
    expect(checkAvatarFile(file('image/webp', 1))).toBeNull()
    expect(checkAvatarFile(file('image/png', 2 * 1024 * 1024 + 1))).toContain('2 MB')
    expect(checkAvatarFile(file('image/gif', 10))).toContain('JPG, PNG o WebP')
    expect(checkAvatarFile(file('application/pdf', 10))).toContain('JPG, PNG o WebP')
    expect(checkAvatarFile(file('image/png', 0))).toContain('vacío')
  })
  it('sube a la carpeta propia, activa la foto y borra la anterior', async () => {
    h.rpcResult.set_my_avatar = { data: 'me/vieja.png', error: null }
    const path = await uploadAvatar(file('image/png', 100))
    expect(path).toMatch(/^me\/[0-9a-f-]{36}\.png$/)
    expect(h.uploaded).toEqual([path])
    expect(h.rpcCalls[0]).toEqual(['set_my_avatar', { p_path: path }])
    expect(h.removed).toEqual([['me/vieja.png']])
  })
  it('sin foto anterior no borra nada', async () => {
    h.rpcResult.set_my_avatar = { data: '', error: null }
    await uploadAvatar(file('image/jpeg', 100))
    expect(h.removed).toEqual([])
  })
  it('si falla la subida no activa nada', async () => {
    h.uploadError = { message: 'x' }
    await expect(uploadAvatar(file('image/png', 100))).rejects.toThrow('No se pudo subir')
    expect(h.rpcCalls).toHaveLength(0)
  })
  it('si falla activarla, borra el archivo recién subido', async () => {
    h.rpcResult.set_my_avatar = { data: null, error: { message: 'x' } }
    await expect(uploadAvatar(file('image/png', 100))).rejects.toThrow('No se pudo guardar')
    expect(h.removed).toEqual([h.uploaded])
  })
  it('archivo inválido no toca el servidor; sin sesión falla', async () => {
    await expect(uploadAvatar(file('image/gif', 100))).rejects.toThrow('JPG')
    expect(h.uploaded).toHaveLength(0)
    h.user = null
    await expect(uploadAvatar(file('image/png', 100))).rejects.toThrow('No hay sesión')
  })
  it('quitar la foto borra el archivo anterior', async () => {
    h.rpcResult.set_my_avatar = { data: 'me/a.png', error: null }
    await removeAvatar()
    expect(h.rpcCalls[0]).toEqual(['set_my_avatar', { p_path: '' }])
    expect(h.removed).toEqual([['me/a.png']])
  })
  it('URL firmada: vacía sin ruta, null si falla', async () => {
    expect(await avatarUrl('')).toBeNull()
    expect(await avatarUrl('me/a.png')).toBe('https://s/me/a.png')
    expect(await avatarUrl('bad')).toBeNull()
  })
})
