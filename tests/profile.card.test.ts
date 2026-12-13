import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'tecnico2' | 'extviewer' | 'otro' | 'ajeno'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, beta: string, mTec: string, mTec2: string, mView: string, mAjeno: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null) => asUser(db, w ? u[w] : null)
const card = async (who: Who | null, tenant: string, member: string) => {
  await as(who)
  return (await q<{ c: any }>(`SELECT public.technician_card($1, $2) AS c`, [tenant, member]))[0].c
}
const save = (skills: string[] | null, years: number | null, name = 'Téc Uno') =>
  q(`SELECT public.update_my_profile($1, '', 'Electricista', 'Mamá', '555 111', $2::text[], $3)`, [name, skills, years])

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'pedro', 'tecnico', 'tecnico2', 'extviewer', 'otro', 'ajeno'] as const) u[n] = await createUser(db, n)
  await as('ana')
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('otro')
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator'), ($1, $3, 'viewer')`, [tA, u.coord, u.viewer])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Acme') RETURNING id`, [tA]))[0].id
  const mk = async (user: string, role: string) => (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, $4) RETURNING id`, [tA, acme, user, role]))[0].id
  await mk(u.pedro, "ext_admin")
  mTec = await mk(u.tecnico, 'ext_technician')
  mTec2 = await mk(u.tecnico2, 'ext_technician')
  mView = await mk(u.extviewer, 'ext_viewer')
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Beta') RETURNING id`, [tB]))[0].id
  mAjeno = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tB, beta, u.ajeno]))[0].id
  // Un documento de persona obligatorio (aprobado y vigente) y otro obligatorio sin cargar.
  const dt1 = (await q<{ id: string }>(`INSERT INTO public.document_types (tenant_id, name, scope) VALUES ($1, 'Licencia', 'person') RETURNING id`, [tA]))[0].id
  await db.query(`INSERT INTO public.document_types (tenant_id, name, scope) VALUES ($1, 'Seguro médico', 'person')`, [tA])
  await db.query(
    `INSERT INTO public.external_documents (tenant_id, external_company_id, member_id, document_type_id, file_path, file_name, mime_type, size_bytes, expires_on, status)
     VALUES ($1, $2, $3, $4, 'p/lic.pdf', 'lic.pdf', 'application/pdf', 10, current_date + 200, 'approved')`, [tA, acme, mTec, dt1])
  await db.query(`INSERT INTO public.safety_courses (tenant_id, title, required) VALUES ($1, 'Trabajo en altura', true), ($1, 'Primeros auxilios', false)`, [tA])
})
afterAll(async () => { await db.close() })

describe('ficha del técnico: acceso', () => {
  it('la ven el personal (admin, coordinador, lector) y el responsable de su proveedor', async () => {
    for (const who of ['ana', 'coord', 'viewer', 'pedro'] as const) {
      const c = await card(who, tA, mTec)
      expect(c.member.id).toBe(mTec)
      expect(c.member.company_name).toBe('Acme')
    }
  })
  it('no la ven otros técnicos, el lector externo, otra empresa ni anónimos', async () => {
    for (const who of ['tecnico', 'tecnico2', 'extviewer', 'otro', 'ajeno'] as const) {
      await expect(card(who, tA, mTec)).rejects.toThrow('Sin acceso')
    }
    await expect(card(null, tA, mTec)).rejects.toThrow()
  })
  it('no se puede pedir una persona con la empresa equivocada', async () => {
    await expect(card('ana', tA, mAjeno)).rejects.toThrow('Sin acceso')
    await expect(card('otro', tA, mTec)).rejects.toThrow('Sin acceso')
    await expect(card('ana', tB, mTec)).rejects.toThrow('Sin acceso')
    await expect(card('ana', tA, '00000000-0000-0000-0000-000000000000')).rejects.toThrow('Sin acceso')
  })
  it('el responsable de otro proveedor no ve a mis técnicos', async () => {
    await asSuperuser(db)
    const other = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Otro prov') RETURNING id`, [tA]))[0].id
    await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin')`, [tA, other, u.ajeno])
    await expect(card('ajeno', tA, mTec)).rejects.toThrow('Sin acceso')
  })
})

describe('ficha del técnico: contenido', () => {
  it('trae perfil, documentos y cursos, pero nunca el contacto de emergencia', async () => {
    await as('tecnico')
    await save(['Soldadura', 'Electricidad'], 8)
    const c = await card('coord', tA, mTec)
    expect(c.profile).toMatchObject({ full_name: 'Téc Uno', job_title: 'Electricista', skills: ['Soldadura', 'Electricidad'], years_experience: 8, email: 'tecnico@example.com' })
    expect(JSON.stringify(c)).not.toMatch(/emergency|Mamá|555 111/)
    expect(c.documents).toEqual([
      { type_name: 'Licencia', state: 'valid', expires_on: expect.any(String) },
      { type_name: 'Seguro médico', state: 'missing', expires_on: null },
    ])
    expect(c.courses.map((x: any) => [x.title, x.required, x.state])).toEqual([['Trabajo en altura', true, 'missing'], ['Primeros auxilios', false, 'missing']])
  })
  it('"apto" = false mientras falten documentos o cursos obligatorios', async () => {
    expect((await card('coord', tA, mTec)).apt).toBe(false)
  })
  it('"apto" = true cuando todo lo obligatorio está al día', async () => {
    await asSuperuser(db)
    const tipo = (await q<{ id: string }>(`SELECT id FROM public.document_types WHERE name = 'Seguro médico'`))[0].id
    await db.query(
      `INSERT INTO public.external_documents (tenant_id, external_company_id, member_id, document_type_id, file_path, file_name, mime_type, size_bytes, expires_on, status)
       VALUES ($1, $2, $3, $4, 'p/seg.pdf', 's.pdf', 'application/pdf', 10, current_date + 100, 'approved')`, [tA, acme, mTec, tipo])
    const curso = (await q<{ id: string }>(`SELECT id FROM public.safety_courses WHERE title = 'Trabajo en altura'`))[0].id
    await db.query(`INSERT INTO public.safety_completions (tenant_id, course_id, user_id, passed, method, expires_at) VALUES ($1, $2, $3, true, 'in_person', current_date + 100)`, [tA, curso, u.tecnico])
    const c = await card('coord', tA, mTec)
    expect(c.apt).toBe(true)
    expect(c.courses.find((x: any) => x.title === 'Trabajo en altura').state).toBe('valid')
  })
  it('un documento vencido aparece como vencido y quita la aptitud', async () => {
    await asSuperuser(db)
    await db.query(`UPDATE public.external_documents SET expires_on = current_date - 1 WHERE file_path = 'p/lic.pdf'`)
    const c = await card('coord', tA, mTec)
    expect(c.documents.find((d: any) => d.type_name === 'Licencia').state).toBe('expired')
    expect(c.apt).toBe(false)
  })
  it('el lector externo no tiene aptitud, documentos ni cursos', async () => {
    const c = await card('ana', tA, mView)
    expect(c.apt).toBeNull()
    expect(c.documents).toEqual([])
    expect(c.courses).toEqual([])
  })
  it('un técnico sin nada cargado: sin documentos aprobados no es apto', async () => {
    const c = await card('ana', tA, mTec2)
    expect(c.apt).toBe(false)
    expect(c.documents.every((d: any) => d.state === 'missing')).toBe(true)
  })
})

describe('especialidades y experiencia', () => {
  it('limpia, quita vacías y repetidas (sin distinguir mayúsculas) y conserva el orden', async () => {
    await as('tecnico')
    await save(['  Soldadura ', '', 'soldadura', 'Electricidad', ' ', 'SOLDADURA', 'Plomería'], 0)
    const p = (await q<{ p: any }>(`SELECT public.my_profile() AS p`))[0].p
    expect(p.skills).toEqual(['Soldadura', 'Electricidad', 'Plomería'])
    expect(p.years_experience).toBe(0)
  })
  it('máximo 10 especialidades de hasta 40 caracteres; años de 0 a 60', async () => {
    await as('tecnico')
    await save(Array.from({ length: 10 }, (_, i) => `Esp ${i}`), 60)
    await expect(save(Array.from({ length: 11 }, (_, i) => `Esp ${i}`), 1)).rejects.toThrow('Máximo 10')
    await save(['x'.repeat(40)], 1)
    await expect(save(['x'.repeat(41)], 1)).rejects.toThrow('40 caracteres')
    await expect(save([], 61)).rejects.toThrow('0 a 60')
    await expect(save([], -1)).rejects.toThrow('0 a 60')
    await save(null, null)
    const p = (await q<{ p: any }>(`SELECT public.my_profile() AS p`))[0].p
    expect(p.skills).toEqual([])
    expect(p.years_experience).toBeNull()
  })
  it('un compañero ve las especialidades; el contacto de emergencia sigue oculto', async () => {
    await as('tecnico')
    await save(['Soldadura'], 3)
    await as('coord')
    expect((await q(`SELECT skills, years_experience FROM public.profiles WHERE id = $1`, [u.tecnico]))[0]).toEqual({ skills: ['Soldadura'], years_experience: 3 })
    await expect(q(`SELECT emergency_name FROM public.profiles WHERE id = $1`, [u.tecnico])).rejects.toThrow()
  })
})

describe('preferencias de aviso', () => {
  const notify = async (kind: string, user: string) => {
    await asSuperuser(db)
    await db.query(`SELECT public.notify($1, $2, $3, 'T', 'B', $4, NULL)`, [tA, user, kind, kind === 'work' ? 'work' : 'messages'])
    return (await q<{ email_state: string; push_state: string }>(`SELECT email_state, push_state FROM public.notifications WHERE user_id = $1 ORDER BY created_at DESC, id LIMIT 1`, [user]))[0]
  }
  it('sin preferencias: correo pendiente, push solo si hay suscripción', async () => {
    expect(await notify('message', u.coord)).toEqual({ email_state: 'pending', push_state: 'skipped' })
    await db.query(`INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES ($1, 'https://fcm.googleapis.com/fcm/send/abc', repeat('k', 87), repeat('a', 22))`, [u.coord])
    expect(await notify('message', u.coord)).toEqual({ email_state: 'pending', push_state: 'pending' })
  })
  it('apagar correo o push por separado', async () => {
    await as('coord')
    await q(`INSERT INTO public.notification_preferences (user_id, email_enabled, push_enabled) VALUES ($1, false, true)`, [u.coord])
    expect(await notify('message', u.coord)).toEqual({ email_state: 'skipped', push_state: 'pending' })
    await as('coord')
    await q(`UPDATE public.notification_preferences SET email_enabled = true, push_enabled = false WHERE user_id = $1`, [u.coord])
    expect(await notify('message', u.coord)).toEqual({ email_state: 'pending', push_state: 'skipped' })
  })
  it('silenciar una categoría apaga correo y push solo de esa; la campana sigue recibiéndola', async () => {
    await as('coord')
    await q(`UPDATE public.notification_preferences SET push_enabled = true, muted_kinds = ARRAY['message'] WHERE user_id = $1`, [u.coord])
    expect(await notify('message', u.coord)).toEqual({ email_state: 'skipped', push_state: 'skipped' })
    expect(await notify('work', u.coord)).toEqual({ email_state: 'pending', push_state: 'pending' })
    await as('coord')
    expect((await q(`SELECT 1 FROM public.notifications WHERE kind = 'message'`)).length).toBeGreaterThan(0)
  })
  it('solo categorías conocidas; cada quien edita lo suyo', async () => {
    await as('coord')
    await expect(q(`UPDATE public.notification_preferences SET muted_kinds = ARRAY['inventada'] WHERE user_id = $1`, [u.coord])).rejects.toThrow()
    await as('viewer')
    await expect(q(`INSERT INTO public.notification_preferences (user_id) VALUES ($1)`, [u.coord])).rejects.toThrow()
    await q(`INSERT INTO public.notification_preferences (user_id, muted_kinds) VALUES ($1, ARRAY['work','announcement'])`, [u.viewer])
    await as('coord')
    expect((await q(`SELECT user_id FROM public.notification_preferences`)).map((r: any) => r.user_id)).toEqual([u.coord])
  })
})
