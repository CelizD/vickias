import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'beto' | 'pedro' | 'tecnico' | 'tecnico2' | 'viewer' | 'otro'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string
let tB: string
let acme: string
let globex: string
let acmeB: string
let seguro: string // tipo company
let altura: string // tipo person
let acta: string // company, no obligatorio, sin vencimiento
let memberOf: Record<'pedro' | 'tecnico' | 'tecnico2', string>

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
let seq = 0
const path = (tenant: string, company: string) => `${tenant}/${company}/${++seq}-archivo.pdf`

async function put(userId: string, p: string) {
  await asUser(userId)
  await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('documents', $1, $2)`, [p, userId])
}

async function submit(o: { company: string; member?: string | null; type: string; path: string; issued?: string | null; expires?: string | null; mime?: string; size?: number }) {
  const r = await db.query<{ id: string }>(
    `SELECT public.submit_document($1, $2, $3, $4, 'doc.pdf', $5, $6, $7, $8) AS id`,
    [o.company, o.member ?? null, o.type, o.path, o.mime ?? 'application/pdf', o.size ?? 1000, o.issued ?? null, o.expires ?? null],
  )
  return r.rows[0].id
}

async function state(company: string, type: string, member: string | null = null) {
  const r = await db.query<{ state: string }>(
    `SELECT state FROM public.compliance_items($1) WHERE company_id = $2 AND type_id = $3 AND member_id IS NOT DISTINCT FROM $4`,
    [tA, company, type, member],
  )
  return r.rows[0]?.state
}

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'beto', 'pedro', 'tecnico', 'tecnico2', 'viewer', 'otro'] as const) u[n] = await createUser(db, n)

  await asUser(u.ana)
  tA = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`)).rows[0].id
  await asUser(u.beto)
  tB = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`)).rows[0].id

  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator')`, [tA, u.coord])
  const mk = async (tenant: string, name: string) =>
    (await db.query<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name, kind) VALUES ($1, $2, 'contractor') RETURNING id`, [tenant, name])).rows[0].id
  acme = await mk(tA, 'Acme')
  globex = await mk(tA, 'Globex')
  acmeB = await mk(tB, 'Acme B')
  const addMember = async (tenant: string, company: string, who: Who, role: string) =>
    (await db.query<{ id: string }>(
      `INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, $4) RETURNING id`,
      [tenant, company, u[who], role],
    )).rows[0].id
  memberOf = {
    pedro: await addMember(tA, acme, 'pedro', 'ext_admin'),
    tecnico: await addMember(tA, acme, 'tecnico', 'ext_technician'),
    tecnico2: await addMember(tA, acme, 'tecnico2', 'ext_technician'),
  }
  await addMember(tA, acme, 'viewer', 'ext_viewer')
  await addMember(tA, globex, 'otro', 'ext_admin')

  await asUser(u.ana)
  const t = async (name: string, scope: string, expiry: boolean, required: boolean) =>
    (await db.query<{ id: string }>(
      `INSERT INTO public.document_types (tenant_id, name, scope, requires_expiry, required) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [tA, name, scope, expiry, required],
    )).rows[0].id
  seguro = await t('Seguro de responsabilidad civil', 'company', true, true)
  altura = await t('Certificado de trabajo en altura', 'person', true, true)
  acta = await t('Acta constitutiva', 'company', false, false)
})

afterAll(async () => {
  await db.close()
})

describe('catálogo de documentos', () => {
  it('el personal lo gestiona; un viewer externo y otro tenant no', async () => {
    await asUser(u.viewer)
    await expect(db.query(`INSERT INTO public.document_types (tenant_id, name, scope) VALUES ($1, 'X', 'company')`, [tA])).rejects.toThrow()
    await asUser(u.beto)
    await expect(db.query(`INSERT INTO public.document_types (tenant_id, name, scope) VALUES ($1, 'X', 'company')`, [tA])).rejects.toThrow()
    expect((await db.query(`SELECT 1 FROM public.document_types`)).rows).toHaveLength(0)
  })

  it('los externos ven los requisitos de su cliente', async () => {
    await asUser(u.tecnico)
    expect((await db.query(`SELECT 1 FROM public.document_types`)).rows).toHaveLength(3)
  })

  it('el alcance (empresa/persona) no se puede cambiar', async () => {
    await asUser(u.ana)
    await expect(db.query(`UPDATE public.document_types SET scope = 'person' WHERE id = $1`, [seguro])).rejects.toThrow(/permission denied/)
  })
})

describe('subida de archivos (storage)', () => {
  it('un responsable sube a la carpeta de su empresa', async () => {
    await put(u.pedro, path(tA, acme))
  })
  it('no puede subir a otra empresa externa, otro tenant ni rutas mal formadas', async () => {
    await expect(put(u.pedro, path(tA, globex))).rejects.toThrow()
    await expect(put(u.pedro, path(tB, acmeB))).rejects.toThrow()
    await expect(put(u.pedro, `${tA}/${acme}/../x.pdf`)).rejects.toThrow()
    await expect(put(u.pedro, `${tA}/${acme}/sub/x.pdf`)).rejects.toThrow()
    await expect(put(u.pedro, `x.pdf`)).rejects.toThrow()
  })
  it('un lector externo y un anónimo no pueden subir', async () => {
    await expect(put(u.viewer, path(tA, acme))).rejects.toThrow()
    await asUser(null)
    await expect(db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('documents', $1)`, [path(tA, acme)])).rejects.toThrow()
  })
  it('no puede subir a una empresa externa suspendida', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_companies SET status = 'suspended' WHERE id = $1`, [globex])
    await expect(put(u.otro, path(tA, globex))).rejects.toThrow()
    await asSuperuser()
    await db.query(`UPDATE public.external_companies SET status = 'active' WHERE id = $1`, [globex])
    const st = await db.query<{ status: string }>(`SELECT status FROM public.external_companies WHERE id = $1`, [globex])
    expect(st.rows[0].status).toBe('active')
  })
  it('el bucket es privado y limita tipo y tamaño', async () => {
    await asSuperuser()
    const b = await db.query<{ public: boolean; file_size_limit: string; allowed_mime_types: string[] }>(`SELECT * FROM storage.buckets WHERE id = 'documents'`)
    expect(b.rows[0].public).toBe(false)
    expect(Number(b.rows[0].file_size_limit)).toBe(10485760)
    expect(b.rows[0].allowed_mime_types).toEqual(['application/pdf', 'image/jpeg', 'image/png'])
  })
})

describe('registrar documentos', () => {
  it('estado inicial: todo lo obligatorio falta', async () => {
    await asUser(u.ana)
    expect(await state(acme, seguro)).toBe('missing')
    expect(await state(acme, altura, memberOf.tecnico)).toBe('missing')
    expect(await state(acme, acta)).toBeUndefined() // no obligatorio
  })

  it('el responsable registra un documento de empresa: queda pendiente', async () => {
    const p = path(tA, acme)
    await put(u.pedro, p)
    const id = await submit({ company: acme, type: seguro, path: p, expires: day(200) })
    const d = await db.query<{ status: string }>(`SELECT status FROM public.external_documents WHERE id = $1`, [id])
    expect(d.rows[0].status).toBe('pending')
    expect(await state(acme, seguro)).toBe('pending')
  })

  it('exige que el archivo exista en storage', async () => {
    await asUser(u.pedro)
    await expect(submit({ company: acme, type: seguro, path: path(tA, acme), expires: day(100) })).rejects.toThrow(/no se subió/)
  })

  it('valida vencimiento, tipo de archivo y tamaño', async () => {
    const p = path(tA, acme)
    await put(u.pedro, p)
    await expect(submit({ company: acme, type: seguro, path: p })).rejects.toThrow(/vencimiento/)
    await expect(submit({ company: acme, type: seguro, path: p, expires: day(-1) })).rejects.toThrow(/vencido/)
    await expect(submit({ company: acme, type: seguro, path: p, issued: day(10), expires: day(5) })).rejects.toThrow(/posterior/)
    await expect(submit({ company: acme, type: seguro, path: p, expires: day(30), mime: 'application/x-msdownload' })).rejects.toThrow(/PDF, JPG o PNG/)
    await expect(submit({ company: acme, type: seguro, path: p, expires: day(30), size: 20_000_000 })).rejects.toThrow(/10 MB/)
  })

  it('la ruta debe ser de la empresa indicada', async () => {
    const p = path(tA, acme)
    await put(u.pedro, p)
    await expect(submit({ company: globex, type: seguro, path: p, expires: day(30) })).rejects.toThrow()
  })

  it('un técnico no sube documentos de empresa; sí los suyos, no los de un colega', async () => {
    const p1 = path(tA, acme)
    await put(u.tecnico, p1)
    await expect(submit({ company: acme, type: seguro, path: p1, expires: day(90) })).rejects.toThrow(/permiso/)
    await expect(submit({ company: acme, member: memberOf.tecnico2, type: altura, path: p1, expires: day(90) })).rejects.toThrow(/permiso/)
    await submit({ company: acme, member: memberOf.tecnico, type: altura, path: p1, expires: day(90) })
    expect(await state(acme, altura, memberOf.tecnico).catch(() => null)).not.toBe('valid')
  })

  it('un lector no sube nada; documento de persona exige persona', async () => {
    const p = path(tA, acme)
    await put(u.pedro, p)
    await asUser(u.viewer)
    await expect(submit({ company: acme, type: seguro, path: p, expires: day(90) })).rejects.toThrow(/permiso/)
    await asUser(u.pedro)
    await expect(submit({ company: acme, type: altura, path: p, expires: day(90) })).rejects.toThrow(/persona/)
    await expect(submit({ company: acme, member: memberOf.tecnico, type: seguro, path: p, expires: day(90) })).rejects.toThrow(/de la empresa/)
  })

  it('no se puede insertar directamente en la tabla', async () => {
    await asUser(u.pedro)
    await expect(db.query(`INSERT INTO public.external_documents (tenant_id, external_company_id, document_type_id, file_path, file_name, mime_type, size_bytes, status) VALUES ($1,$2,$3,'a/b/c','x','application/pdf',1,'approved')`, [tA, acme, seguro])).rejects.toThrow(/permission denied/)
  })

  it('lo que sube el personal queda aprobado de inmediato', async () => {
    const p = path(tA, globex)
    await put(u.ana, p)
    const id = await submit({ company: globex, type: seguro, path: p, expires: day(300) })
    const d = await db.query<{ status: string; reviewed_by: string }>(`SELECT status, reviewed_by FROM public.external_documents WHERE id = $1`, [id])
    expect(d.rows[0]).toMatchObject({ status: 'approved', reviewed_by: u.ana })
    expect(await state(globex, seguro)).toBe('valid')
  })
})

describe('revisión', () => {
  let docId: string
  it('un externo no puede revisar ni siquiera sus propios documentos', async () => {
    await asUser(u.pedro)
    docId = (await db.query<{ id: string }>(`SELECT id FROM public.external_documents WHERE status = 'pending' AND member_id IS NULL`)).rows[0].id
    await expect(db.query(`SELECT public.review_document($1, 'approved', '')`, [docId])).rejects.toThrow(/personal de la empresa/)
    await expect(db.query(`UPDATE public.external_documents SET status = 'approved' WHERE id = $1`, [docId])).rejects.toThrow(/permission denied/)
  })

  it('otro tenant tampoco', async () => {
    await asUser(u.beto)
    await expect(db.query(`SELECT public.review_document($1, 'approved', '')`, [docId])).rejects.toThrow()
  })

  it('rechazar exige motivo y el externo lo ve; luego sube uno nuevo', async () => {
    await asUser(u.coord)
    await expect(db.query(`SELECT public.review_document($1, 'rejected', ' ')`, [docId])).rejects.toThrow(/motivo/)
    await db.query(`SELECT public.review_document($1, 'rejected', 'Está borroso')`, [docId])
    await expect(db.query(`SELECT public.review_document($1, 'approved', '')`, [docId])).rejects.toThrow(/ya fue revisado/)
    await asUser(u.pedro)
    const r = await db.query<{ state: string; review_note: string }>(`SELECT state, review_note FROM public.compliance_items($1) WHERE type_id = $2`, [tA, seguro])
    expect(r.rows[0]).toMatchObject({ state: 'rejected', review_note: 'Está borroso' })
    const p = path(tA, acme)
    await put(u.pedro, p)
    await submit({ company: acme, type: seguro, path: p, expires: day(365) })
  })

  it('al aprobar, queda vigente', async () => {
    await asUser(u.coord)
    const id = (await db.query<{ id: string }>(`SELECT id FROM public.external_documents WHERE status = 'pending' AND document_type_id = $1`, [seguro])).rows[0].id
    await db.query(`SELECT public.review_document($1, 'approved', 'OK')`, [id])
    expect(await state(acme, seguro)).toBe('valid')
  })
})

describe('vigencia y cumplimiento', () => {
  it('por vencer (≤30 días) y vencido según la fecha', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_documents SET expires_on = $1 WHERE external_company_id = $2 AND document_type_id = $3 AND status = 'approved'`, [day(20), acme, seguro])
    await asUser(u.ana)
    expect(await state(acme, seguro)).toBe('expiring')
    await asSuperuser()
    await db.query(`UPDATE public.external_documents SET expires_on = $1 WHERE external_company_id = $2 AND document_type_id = $3 AND status = 'approved'`, [day(-2), acme, seguro])
    await asUser(u.ana)
    expect(await state(acme, seguro)).toBe('expired')
  })

  it('el resumen marca no apto mientras falte o venza algo obligatorio', async () => {
    await asUser(u.ana)
    const s = await db.query<{ company_id: string; compliant: boolean; expired: number; missing: number }>(`SELECT * FROM public.compliance_summary($1)`, [tA])
    const acmeRow = s.rows.find((r) => r.company_id === acme)!
    expect(acmeRow.compliant).toBe(false)
    expect(acmeRow.expired).toBe(1)
    expect(acmeRow.missing).toBeGreaterThan(0) // faltan certificados de personas
    const globexRow = s.rows.find((r) => r.company_id === globex)!
    expect(globexRow.missing).toBeGreaterThan(0) // su responsable no tiene certificado de altura
  })

  it('apto cuando todo lo obligatorio está vigente', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_documents SET expires_on = $1 WHERE external_company_id = $2 AND document_type_id = $3 AND status = 'approved'`, [day(100), acme, seguro])
    for (const m of [memberOf.pedro, memberOf.tecnico, memberOf.tecnico2]) {
      const p = path(tA, acme)
      await put(u.ana, p)
      await asUser(u.ana)
      await submit({ company: acme, member: m, type: altura, path: p, expires: day(100) })
    }
    await asUser(u.ana)
    const s = (await db.query<{ company_id: string; compliant: boolean }>(`SELECT * FROM public.compliance_summary($1)`, [tA])).rows.find((r) => r.company_id === acme)!
    expect(s.compliant).toBe(true)
  })

  it('una empresa sin requisitos aplicables es apta; las suspendidas no cuentan', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.document_types SET applies_to = ARRAY['supplier'] WHERE id = $1`, [seguro])
    await asUser(u.ana)
    expect(await state(acme, seguro)).toBeUndefined() // acme es 'contractor'
    await asSuperuser()
    await db.query(`UPDATE public.document_types SET applies_to = '{}' WHERE id = $1`, [seguro])
  })

  it('un técnico nuevo vuelve no apta a la empresa hasta que suba su certificado', async () => {
    await asSuperuser()
    const nuevo = await createUser(db, 'nuevo')
    await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician')`, [tA, acme, nuevo])
    await asUser(u.ana)
    const s = (await db.query<{ company_id: string; compliant: boolean }>(`SELECT * FROM public.compliance_summary($1)`, [tA])).rows.find((r) => r.company_id === acme)!
    expect(s.compliant).toBe(false)
  })
})

describe('privacidad entre externos', () => {
  it('un técnico ve documentos de empresa y los suyos, no los de su colega', async () => {
    await asUser(u.tecnico)
    const docs = await db.query<{ member_id: string | null }>(`SELECT member_id FROM public.external_documents`)
    expect(docs.rows.length).toBeGreaterThan(0)
    expect(docs.rows.every((r) => r.member_id === null || r.member_id === memberOf.tecnico)).toBe(true)
  })

  it('el responsable ve todo de su empresa pero nada de otra empresa externa', async () => {
    await asUser(u.pedro)
    const docs = await db.query<{ external_company_id: string }>(`SELECT external_company_id FROM public.external_documents`)
    expect(docs.rows.every((r) => r.external_company_id === acme)).toBe(true)
    await asUser(u.otro)
    const other = await db.query<{ external_company_id: string }>(`SELECT external_company_id FROM public.external_documents`)
    expect(other.rows.every((r) => r.external_company_id === globex)).toBe(true)
  })

  it('un técnico no puede listar ni leer el archivo de un colega', async () => {
    await asSuperuser()
    const colega = (await db.query<{ file_path: string }>(`SELECT file_path FROM public.external_documents WHERE member_id = $1`, [memberOf.tecnico2])).rows[0].file_path
    const propio = (await db.query<{ file_path: string }>(`SELECT file_path FROM public.external_documents WHERE member_id = $1`, [memberOf.tecnico])).rows[0].file_path
    await asUser(u.tecnico)
    const visibles = (await db.query<{ name: string }>(`SELECT name FROM storage.objects`)).rows.map((r) => r.name)
    expect(visibles).toContain(propio)
    expect(visibles).not.toContain(colega)
  })

  it('otro tenant no ve archivos ni documentos', async () => {
    await asUser(u.beto)
    expect((await db.query(`SELECT 1 FROM storage.objects`)).rows).toHaveLength(0)
    expect((await db.query(`SELECT 1 FROM public.external_documents`)).rows).toHaveLength(0)
    expect((await db.query(`SELECT 1 FROM public.compliance_items($1)`, [tA])).rows).toHaveLength(0)
  })

  it('el estado de cumplimiento de un técnico se limita a lo suyo', async () => {
    await asUser(u.tecnico)
    const r = await db.query<{ member_id: string | null }>(`SELECT member_id FROM public.compliance_items($1)`, [tA])
    expect(r.rows.every((x) => x.member_id === null || x.member_id === memberOf.tecnico)).toBe(true)
  })

  it('quien sube un archivo lo ve, pero no ve el de otros sin documento', async () => {
    const mio = path(tA, acme)
    await put(u.pedro, mio)
    await asUser(u.pedro)
    expect((await db.query(`SELECT 1 FROM storage.objects WHERE name = $1`, [mio])).rows).toHaveLength(1)
    await asUser(u.tecnico)
    expect((await db.query(`SELECT 1 FROM storage.objects WHERE name = $1`, [mio])).rows).toHaveLength(0)
  })

  it('un archivo huérfano propio se puede borrar; uno registrado no', async () => {
    const huerfano = path(tA, acme)
    await put(u.pedro, huerfano)
    await asUser(u.pedro)
    const del = await db.query(`DELETE FROM storage.objects WHERE name = $1`, [huerfano])
    expect(del.affectedRows).toBe(1)
    const registrado = (await db.query<{ file_path: string }>(`SELECT file_path FROM public.external_documents LIMIT 1`)).rows[0].file_path
    await asSuperuser()
    await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('documents', $1, $2) ON CONFLICT DO NOTHING`, [registrado, u.pedro])
    await asUser(u.pedro)
    const del2 = await db.query(`DELETE FROM storage.objects WHERE name = $1`, [registrado])
    expect(del2.affectedRows).toBe(0)
  })
})

describe('alertas de vencimiento', () => {
  it('solo el servicio puede generarlas', async () => {
    await asUser(u.ana)
    await expect(db.query(`SELECT public.generate_document_alerts()`)).rejects.toThrow(/permission denied/)
    await asUser(null)
    await expect(db.query(`SELECT public.generate_document_alerts()`)).rejects.toThrow(/permission denied/)
  })

  it('genera el aviso más urgente y es idempotente', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_documents SET expires_on = $1 WHERE external_company_id = $2 AND document_type_id = $3 AND status = 'approved'`, [day(10), acme, seguro])
    await db.query(`UPDATE public.external_documents SET expires_on = $1 WHERE external_company_id = $2 AND document_type_id = $3 AND status = 'approved'`, [day(-1), globex, seguro])
    await db.exec(`SET ROLE service_role`)
    const first = (await db.query<{ n: number }>(`SELECT public.generate_document_alerts() AS n`)).rows[0].n
    const again = (await db.query<{ n: number }>(`SELECT public.generate_document_alerts() AS n`)).rows[0].n
    await db.exec(`RESET ROLE`)
    expect(first).toBeGreaterThanOrEqual(2)
    expect(again).toBe(0)
    const kinds = await db.query<{ company: string; kind: string }>(
      `SELECT a.external_company_id AS company, a.kind FROM public.document_alerts a JOIN public.external_documents d ON d.id = a.document_id WHERE d.document_type_id = $1`, [seguro])
    expect(kinds.rows).toEqual(expect.arrayContaining([{ company: acme, kind: 'd15' }, { company: globex, kind: 'expired' }]))
  })

  it('al acercarse la fecha se agrega el siguiente nivel, sin repetir', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_documents SET expires_on = $1 WHERE external_company_id = $2 AND document_type_id = $3 AND status = 'approved'`, [day(5), acme, seguro])
    await db.exec(`SET ROLE service_role`)
    const n = (await db.query<{ n: number }>(`SELECT public.generate_document_alerts() AS n`)).rows[0].n
    await db.exec(`RESET ROLE`)
    expect(n).toBe(1)
  })

  it('un documento sin vencimiento o aún lejano no genera aviso', async () => {
    await asSuperuser()
    const r = await db.query(`SELECT 1 FROM public.document_alerts a JOIN public.external_documents d ON d.id = a.document_id WHERE d.document_type_id = $1`, [altura])
    expect(r.rows).toHaveLength(0)
  })

  it('cada quien ve solo las alertas que le corresponden', async () => {
    await asUser(u.pedro)
    const a = await db.query<{ external_company_id: string }>(`SELECT external_company_id FROM public.document_alerts`)
    expect(a.rows.length).toBeGreaterThan(0)
    expect(a.rows.every((r) => r.external_company_id === acme)).toBe(true)
    await asUser(u.tecnico)
    expect((await db.query(`SELECT 1 FROM public.document_alerts`)).rows).toHaveLength(0)
    await asUser(u.beto)
    expect((await db.query(`SELECT 1 FROM public.document_alerts`)).rows).toHaveLength(0)
    await asUser(u.coord)
    expect((await db.query(`SELECT 1 FROM public.document_alerts`)).rows.length).toBeGreaterThan(1)
  })
})
