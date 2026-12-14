import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rpcCalls: [] as Array<[string, unknown]>,
  rpcResult: {} as Record<string, { data: unknown; error: { message: string } | null }>,
  uploaded: [] as string[],
  removed: [] as string[][],
  uploadError: null as { message: string } | null,
  user: { id: 'me' } as { id: string } | null,
  updateUser: [] as unknown[],
  authError: null as { message: string } | null,
  signOutArgs: [] as unknown[],
  prefsRow: null as unknown,
  prefsError: null as { message: string } | null,
  upserts: [] as unknown[],
}))
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: h.user }, error: null }),
      updateUser: async (a: unknown) => { h.updateUser.push(a); return { error: h.authError } },
      signOut: async (a: unknown) => { h.signOutArgs.push(a); return { error: h.authError } },
    },
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: h.prefsRow, error: h.prefsError }) }) }),
      upsert: async (row: unknown) => { h.upserts.push(row); return { error: h.prefsError } },
    }),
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
import { NOTIFICATION_KINDS, getNotificationPrefs, setNotificationPrefs, technicianCard, avatarUrl, cancelAccountDeletion, changePassword, checkAvatarFile, checkNewPassword, myDeletionRequest, operatorDeletionRequests, requestAccountDeletion, signOutEverywhere, checkProfileFields, getMyProfile, removeAvatar, updateMyProfile, uploadAvatar } from '../src/lib/api'

const ok = { fullName: 'Ana Pérez', phone: '+52 55 1234', jobTitle: 'Técnica', emergencyName: 'Luis', emergencyPhone: '555 000', skills: ['Soldadura', 'Electricidad'], yearsExperience: 5 as number | null }
const MAGIC: Record<string, number[]> = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
  'image/webp': [0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50],
}
const file = (type: string, size: number) =>
  ({
    type,
    size,
    slice: () => ({ arrayBuffer: async () => new Uint8Array(MAGIC[type] ?? [0x00]).buffer }),
  }) as unknown as File

beforeEach(() => {
  h.rpcCalls.length = 0
  h.rpcResult = {}
  h.uploaded.length = 0
  h.removed.length = 0
  h.uploadError = null
  h.user = { id: 'me' }
  h.updateUser.length = 0
  h.signOutArgs.length = 0
  h.authError = null
  h.prefsRow = null
  h.prefsError = null
  h.upserts.length = 0
})

describe('perfil: datos', () => {
  it('traduce la respuesta del servidor', async () => {
    h.rpcResult.my_profile = { data: { id: 'me', email: 'a@b.c', full_name: 'Ana', phone: '1', job_title: 'T', emergency_name: 'L', emergency_phone: '2', avatar_path: 'me/x.png', skills: ['A', 'B'], years_experience: 7 }, error: null }
    expect(await getMyProfile()).toEqual({ id: 'me', email: 'a@b.c', fullName: 'Ana', phone: '1', jobTitle: 'T', emergencyName: 'L', emergencyPhone: '2', avatarPath: 'me/x.png', skills: ['A', 'B'], yearsExperience: 7 })
    h.rpcResult.my_profile = { data: { id: 'me', email: 'a@b.c', full_name: 'Ana' }, error: null }
    expect(await getMyProfile()).toMatchObject({ skills: [], yearsExperience: null })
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
    expect(checkProfileFields({ ...ok, skills: Array.from({ length: 10 }, (_, i) => `E${i}`) })).toBeNull()
    expect(checkProfileFields({ ...ok, skills: Array.from({ length: 11 }, (_, i) => `E${i}`) })).toContain('Máximo 10')
    expect(checkProfileFields({ ...ok, skills: [...Array.from({ length: 10 }, (_, i) => `E${i}`), '  ', ''] })).toBeNull() // las vacías no cuentan
    expect(checkProfileFields({ ...ok, skills: ['x'.repeat(40)] })).toBeNull()
    expect(checkProfileFields({ ...ok, skills: ['x'.repeat(41)] })).toContain('40')
    expect(checkProfileFields({ ...ok, yearsExperience: null })).toBeNull()
    expect(checkProfileFields({ ...ok, yearsExperience: 0 })).toBeNull()
    expect(checkProfileFields({ ...ok, yearsExperience: 60 })).toBeNull()
    expect(checkProfileFields({ ...ok, yearsExperience: 61 })).toContain('0 a 60')
    expect(checkProfileFields({ ...ok, yearsExperience: -1 })).toContain('0 a 60')
    expect(checkProfileFields({ ...ok, yearsExperience: 2.5 })).toContain('0 a 60')
  })
  it('envía los campos al servidor con los nombres correctos', async () => {
    await updateMyProfile(ok)
    expect(h.rpcCalls).toEqual([['update_my_profile', { p_full_name: 'Ana Pérez', p_phone: '+52 55 1234', p_job_title: 'Técnica', p_emergency_name: 'Luis', p_emergency_phone: '555 000', p_skills: ['Soldadura', 'Electricidad'], p_years: 5 }]])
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

describe('seguridad de la cuenta', () => {
  it('valida la contraseña nueva', () => {
    expect(checkNewPassword('abcdefgh12', 'abcdefgh12')).toBeNull()
    expect(checkNewPassword('abcdefg12', 'abcdefg12')).toContain('al menos 10') // 9
    expect(checkNewPassword('abcdefghij', 'abcdefghij')).toContain('letras y números')
    expect(checkNewPassword('1234567890', '1234567890')).toContain('letras y números')
    expect(checkNewPassword('abcdefgh12', 'abcdefgh13')).toContain('no coinciden')
    expect(checkNewPassword('a1' + 'x'.repeat(70), 'a1' + 'x'.repeat(70))).toBeNull() // 72
    expect(checkNewPassword('a1' + 'x'.repeat(71), 'a1' + 'x'.repeat(71))).toContain('hasta 72')
    expect(checkNewPassword('á1' + 'é'.repeat(35), 'á1' + 'é'.repeat(35))).toContain('hasta 72') // bytes, no letras
  })
  it('cambia la contraseña con Supabase Auth', async () => {
    await changePassword('abcdefgh12', 'abcdefgh12')
    expect(h.updateUser).toEqual([{ password: 'abcdefgh12' }])
  })
  it('no llama a Supabase si no pasa la validación', async () => {
    await expect(changePassword('corta1', 'corta1')).rejects.toThrow()
    expect(h.updateUser).toHaveLength(0)
  })
  it('traduce los errores y no devuelve texto técnico', async () => {
    h.authError = { message: 'New password should be different from the old password.' }
    await expect(changePassword('abcdefgh12', 'abcdefgh12')).rejects.toThrow('distinta de la actual')
    h.authError = { message: 'Reauthentication needed' }
    await expect(changePassword('abcdefgh12', 'abcdefgh12')).rejects.toThrow('vuelve a entrar')
    h.authError = { message: 'secreto-interno-xyz' }
    const e = await changePassword('abcdefgh12', 'abcdefgh12').catch((x: Error) => x)
    expect((e as Error).message).toContain('No se pudo cambiar')
    expect((e as Error).message).not.toContain('secreto-interno')
  })
  it('cierra sesión en todos los dispositivos (alcance global)', async () => {
    await signOutEverywhere()
    expect(h.signOutArgs).toEqual([{ scope: 'global' }])
    h.authError = { message: 'x' }
    await expect(signOutEverywhere()).rejects.toThrow('No se pudieron cerrar')
  })
  it('solicitud de baja: pedir, retirar, consultar y listar', async () => {
    await requestAccountDeletion('ya no trabajo aquí')
    await cancelAccountDeletion()
    h.rpcResult.my_deletion_request = { data: '2026-12-13T10:00:00Z', error: null }
    expect(await myDeletionRequest()).toBe('2026-12-13T10:00:00Z')
    h.rpcResult.my_deletion_request = { data: null, error: null }
    expect(await myDeletionRequest()).toBeNull()
    h.rpcResult.operator_list_deletion_requests = { data: [{ id: '1', email: 'a@b.c', reason: '', requested_at: 'x' }], error: null }
    expect(await operatorDeletionRequests()).toHaveLength(1)
    expect(h.rpcCalls.map((c) => c[0])).toEqual(['request_account_deletion', 'cancel_account_deletion', 'my_deletion_request', 'my_deletion_request', 'operator_list_deletion_requests'])
    expect(h.rpcCalls[0][1]).toEqual({ p_reason: 'ya no trabajo aquí' })
  })
  it('motivo demasiado largo no llega al servidor', async () => {
    h.rpcCalls.length = 0
    await expect(requestAccountDeletion('x'.repeat(501))).rejects.toThrow('500')
    expect(h.rpcCalls).toHaveLength(0)
    await requestAccountDeletion('x'.repeat(500))
    expect(h.rpcCalls).toHaveLength(1)
  })
})

describe('preferencias de aviso (api)', () => {
  it('sin fila: todo activado y nada silenciado', async () => {
    expect(await getNotificationPrefs('me')).toEqual({ emailEnabled: true, pushEnabled: true, mutedKinds: [] })
  })
  it('lee lo guardado', async () => {
    h.prefsRow = { email_enabled: false, push_enabled: true, muted_kinds: ['work'] }
    expect(await getNotificationPrefs('me')).toEqual({ emailEnabled: false, pushEnabled: true, mutedKinds: ['work'] })
  })
  it('guarda solo categorías conocidas', async () => {
    await setNotificationPrefs('me', { emailEnabled: true, pushEnabled: false, mutedKinds: ['work', 'inventada', 'message'] })
    expect(h.upserts[0]).toMatchObject({ user_id: 'me', email_enabled: true, push_enabled: false, muted_kinds: ['work', 'message'] })
  })
  it('propaga el error al guardar y al leer', async () => {
    h.prefsError = { message: 'boom' }
    await expect(setNotificationPrefs('me', { emailEnabled: true, pushEnabled: true, mutedKinds: [] })).rejects.toThrow('boom')
    await expect(getNotificationPrefs('me')).rejects.toThrow('boom')
  })
  it('las categorías coinciden con las que acepta la base de datos', () => {
    expect(NOTIFICATION_KINDS.map((k) => k.value)).toEqual(['message', 'announcement', 'document_review', 'document_alert', 'work'])
  })
})

describe('ficha del técnico (api)', () => {
  it('pide la ficha con empresa y persona', async () => {
    h.rpcResult.technician_card = { data: { member: { id: 'm' } }, error: null }
    await technicianCard('t1', 'm1')
    expect(h.rpcCalls[0]).toEqual(['technician_card', { p_tenant: 't1', p_member: 'm1' }])
  })
  it('falla si no hay datos o el servidor rechaza', async () => {
    await expect(technicianCard('t1', 'm1')).rejects.toThrow('No se encontró')
    h.rpcResult.technician_card = { data: null, error: { message: 'Sin acceso' } }
    await expect(technicianCard('t1', 'm1')).rejects.toThrow('Sin acceso')
  })
})
