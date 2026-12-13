import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

let db: PGlite
let ana: string, beto: string, ajeno: string

const upd = (v: Partial<Record<string, string>> = {}) =>
  db.query(`SELECT public.update_my_profile($1,$2,$3,$4,$5,$6::text[],$7)`, [
    v.name ?? 'Ana Pérez', v.phone ?? '+52 55 1234 5678', v.job ?? 'Supervisora', v.emName ?? 'Luis', v.emPhone ?? '555 000 1111',
    [], null,
  ])

beforeAll(async () => {
  db = await createDb()
  ana = await createUser(db, 'ana')
  beto = await createUser(db, 'beto')
  ajeno = await createUser(db, 'ajeno')
  await asUser(db, ana)
  await db.query(`SELECT public.create_tenant('Acme', 'acme')`)
  await asSuperuser(db)
  const t = (await db.query<{ id: string }>(`SELECT id FROM public.tenants`)).rows[0].id
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'viewer')`, [t, beto])
})
afterAll(async () => { await db.close() })

describe('perfil: datos', () => {
  it('guarda y devuelve todos los campos, recortando espacios', async () => {
    await asUser(db, ana)
    await upd({ name: '  Ana Pérez  ', job: ' Supervisora ' })
    const p = (await db.query<{ p: Record<string, string> }>(`SELECT public.my_profile() AS p`)).rows[0].p
    expect(p).toMatchObject({ full_name: 'Ana Pérez', phone: '+52 55 1234 5678', job_title: 'Supervisora', emergency_name: 'Luis', emergency_phone: '555 000 1111', email: 'ana@example.com' })
  })
  it('límites del nombre: 2 y 120 sí; 1 y 121 no', async () => {
    await asUser(db, ana)
    await upd({ name: 'Al' })
    await upd({ name: 'x'.repeat(120) })
    for (const name of ['A', ' ', 'x'.repeat(121)]) await expect(upd({ name })).rejects.toThrow('entre 2 y 120')
    await upd()
  })
  it('rechaza teléfono con letras y puesto demasiado largo', async () => {
    await asUser(db, ana)
    await expect(upd({ phone: '55abc' })).rejects.toThrow()
    await expect(upd({ emPhone: 'hola' })).rejects.toThrow()
    await expect(upd({ job: 'x'.repeat(81) })).rejects.toThrow()
  })
  it('anónimo no puede usar las funciones', async () => {
    await asUser(db, null)
    await expect(upd()).rejects.toThrow()
    await expect(db.query(`SELECT public.my_profile()`)).rejects.toThrow()
    await expect(db.query(`SELECT public.set_my_avatar('')`)).rejects.toThrow()
  })
})

describe('perfil: privacidad', () => {
  it('nadie puede escribir directo en profiles (ni su propio correo)', async () => {
    await asUser(db, ana)
    await expect(db.query(`UPDATE public.profiles SET email = 'otro@x.com' WHERE id = $1`, [ana])).rejects.toThrow()
    await expect(db.query(`UPDATE public.profiles SET full_name = 'x' WHERE id = $1`, [ana])).rejects.toThrow()
  })
  it('un compañero ve nombre y teléfono, pero no el contacto de emergencia', async () => {
    await asUser(db, beto)
    const r = await db.query<{ full_name: string; phone: string }>(`SELECT full_name, phone FROM public.profiles WHERE id = $1`, [ana])
    expect(r.rows[0]).toEqual({ full_name: 'Ana Pérez', phone: '+52 55 1234 5678' })
    await expect(db.query(`SELECT emergency_name FROM public.profiles WHERE id = $1`, [ana])).rejects.toThrow()
    await expect(db.query(`SELECT emergency_phone FROM public.profiles`)).rejects.toThrow()
    await expect(db.query(`SELECT * FROM public.profiles`)).rejects.toThrow()
  })
  it('quien no comparte empresa no ve el perfil', async () => {
    await asUser(db, ajeno)
    expect((await db.query(`SELECT 1 FROM public.profiles WHERE id = $1`, [ana])).rows).toHaveLength(0)
  })
  it('my_profile solo devuelve el propio (el de otro no se puede pedir)', async () => {
    await asUser(db, beto)
    const p = (await db.query<{ p: { id: string; emergency_name: string } }>(`SELECT public.my_profile() AS p`)).rows[0].p
    expect(p.id).toBe(beto)
    expect(p.emergency_name).toBe('')
  })
  it('editar el perfil de uno no toca el de otro', async () => {
    await asUser(db, beto)
    await upd({ name: 'Beto Ruiz', emName: 'Mamá' })
    await asUser(db, ana)
    expect((await db.query<{ p: { emergency_name: string } }>(`SELECT public.my_profile() AS p`)).rows[0].p.emergency_name).toBe('Luis')
  })
  it('export_my_data incluye los campos nuevos', async () => {
    await asUser(db, ana)
    const r = (await db.query<{ d: { profile: Record<string, string> } }>(`SELECT public.export_my_data() AS d`)).rows[0].d
    expect(r.profile.emergency_name).toBe('Luis')
    expect(r.profile.job_title).toBe('Supervisora')
  })
})

describe('perfil: foto', () => {
  const put = (name: string, uid: string) =>
    db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('avatars', $1, $2)`, [name, uid])

  it('el bucket es privado, de 2 MB y solo imágenes', async () => {
    await asSuperuser(db)
    const b = (await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(`SELECT * FROM storage.buckets WHERE id='avatars'`)).rows[0]
    expect(b.public).toBe(false)
    expect(Number(b.file_size_limit)).toBe(2097152)
    expect(b.allowed_mime_types).toEqual(['image/jpeg', 'image/png', 'image/webp'])
  })
  it('solo se sube a la carpeta propia y sin subcarpetas', async () => {
    await asUser(db, ana)
    await put(`${ana}/a1.png`, ana)
    await expect(put(`${beto}/a2.png`, ana)).rejects.toThrow()
    await expect(put(`${ana}/sub/a3.png`, ana)).rejects.toThrow()
    await expect(put('suelto.png', ana)).rejects.toThrow()
  })
  it('set_my_avatar exige ruta propia, con nombre válido y archivo existente', async () => {
    await asUser(db, ana)
    await expect(db.query(`SELECT public.set_my_avatar($1)`, [`${beto}/a.png`])).rejects.toThrow('inválida')
    await expect(db.query(`SELECT public.set_my_avatar($1)`, [`${ana}/../x`])).rejects.toThrow('inválida')
    await expect(db.query(`SELECT public.set_my_avatar($1)`, [`${ana}/noexiste.png`])).rejects.toThrow('no se subió')
    await expect(db.query(`SELECT public.set_my_avatar(NULL)`)).rejects.toThrow()
    const r = await db.query<{ o: string }>(`SELECT public.set_my_avatar($1) AS o`, [`${ana}/a1.png`])
    expect(r.rows[0].o).toBe('')
  })
  it('cambiar la foto devuelve la anterior; quitarla deja vacío', async () => {
    await asUser(db, ana)
    await put(`${ana}/a2.png`, ana)
    expect((await db.query<{ o: string }>(`SELECT public.set_my_avatar($1) AS o`, [`${ana}/a2.png`])).rows[0].o).toBe(`${ana}/a1.png`)
    expect((await db.query<{ o: string }>(`SELECT public.set_my_avatar('') AS o`)).rows[0].o).toBe(`${ana}/a2.png`)
    await db.query(`SELECT public.set_my_avatar($1)`, [`${ana}/a2.png`])
  })
  it('un compañero ve la foto activa; quien no comparte empresa, no; y nadie borra la ajena', async () => {
    await asUser(db, beto)
    expect((await db.query(`SELECT 1 FROM storage.objects WHERE name = $1`, [`${ana}/a2.png`])).rows).toHaveLength(1)
    expect((await db.query(`SELECT 1 FROM storage.objects WHERE name = $1`, [`${ana}/a1.png`])).rows).toHaveLength(0) // ya no es la activa
    await db.query(`DELETE FROM storage.objects WHERE name = $1`, [`${ana}/a2.png`])
    await asUser(db, ajeno)
    expect((await db.query(`SELECT 1 FROM storage.objects WHERE name = $1`, [`${ana}/a2.png`])).rows).toHaveLength(0)
    await asSuperuser(db)
    expect((await db.query(`SELECT 1 FROM storage.objects WHERE name = $1`, [`${ana}/a2.png`])).rows).toHaveLength(1)
  })
  it('el dueño puede borrar sus archivos', async () => {
    await asUser(db, ana)
    await db.query(`DELETE FROM storage.objects WHERE name = $1`, [`${ana}/a1.png`])
    await asSuperuser(db)
    expect((await db.query(`SELECT 1 FROM storage.objects WHERE name = $1`, [`${ana}/a1.png`])).rows).toHaveLength(0)
  })
})
