import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'beto' | 'pedro' | 'tecnico' | 'tecnico2' | 'extviewer' | 'otro'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string
let tB: string
let acme: string
let globex: string
let acmeB: string
let mTec: string
let mTec2: string

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)
const PNG = 'data:image/png;base64,iVBORw0KGgo='
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows

const create = async (company = acme, over: Partial<{ title: string; checklist: string[]; priority: string }> = {}) =>
  (await q<{ id: string }>(`SELECT public.create_work_request($1, $2, 'Revisar bomba', 'Planta 2', $3, NULL, $4, 'OT-1') AS id`, [company, over.title ?? 'Mantenimiento bomba', over.priority ?? 'normal', over.checklist ?? ['Apagar equipo', 'Cambiar sello']]))[0].id
const status = async (id: string) => {
  await asSuperuser()
  return (await q<{ status: string }>(`SELECT status FROM public.work_requests WHERE id = $1`, [id]))[0].status
}
const upload = async (who: Who, tenant: string, company: string, file: string) => {
  await asSuperuser()
  const p = `${tenant}/${company}/${file}`
  await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [p, u[who]])
  return p
}
const evidence = async (who: Who, id: string, file: string, tenant = tA, company = acme) => {
  const p = await upload(who, tenant, company, file)
  await asUser(u[who])
  return (await q<{ id: string }>(`SELECT public.work_add_evidence($1, $2, 'foto.jpg', 'image/jpeg', 1000, 'antes') AS id`, [id, p]))[0].id
}
const report = (id: string, over: { summary?: string; checklist?: unknown; signer?: string; sig?: string } = {}) =>
  db.query(`SELECT public.submit_work_report($1, $2, $3::jsonb, $4, $5)`, [
    id, over.summary ?? 'Se cambió el sello y se probó', JSON.stringify(over.checklist ?? [{ done: true }, { done: true }]), over.signer ?? 'Luis Gerente', over.sig ?? PNG,
  ])

/** Lleva una solicitud hasta "enviada" con el técnico. */
const toSubmitted = async (id?: string) => {
  await asUser(u.coord)
  const w = id ?? (await create())
  await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
  await asUser(u.tecnico)
  await q(`SELECT public.work_check_in($1, 19.4, -99.1)`, [w])
  await evidence('tecnico', w, `e-${w}.jpg`)
  await asUser(u.tecnico)
  await q(`SELECT public.work_check_out($1, 19.4, -99.1)`, [w])
  await report(w)
  return w
}

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'beto', 'pedro', 'tecnico', 'tecnico2', 'extviewer', 'otro'] as const) u[n] = await createUser(db, n)
  await asUser(u.ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await asUser(u.beto)
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator'), ($1, $3, 'viewer')`, [tA, u.coord, u.viewer])
  const mk = async (tenant: string, name: string) => (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, $2) RETURNING id`, [tenant, name]))[0].id
  acme = await mk(tA, 'Acme')
  globex = await mk(tA, 'Globex')
  acmeB = await mk(tB, 'Acme B')
  const add = async (tenant: string, company: string, who: Who, role: string) =>
    (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, $4) RETURNING id`, [tenant, company, u[who], role]))[0].id
  await add(tA, acme, 'pedro', 'ext_admin')
  mTec = await add(tA, acme, 'tecnico', 'ext_technician')
  mTec2 = await add(tA, acme, 'tecnico2', 'ext_technician')
  await add(tA, acme, 'extviewer', 'ext_viewer')
  await add(tA, globex, 'otro', 'ext_admin')
})

afterAll(async () => {
  await db.close()
})

describe('crear solicitudes', () => {
  it('el personal con permiso crea; el responsable externo recibe aviso', async () => {
    await asUser(u.coord)
    const id = await create()
    await asUser(u.pedro)
    expect((await q(`SELECT title FROM public.notifications WHERE kind = 'work'`)).map((n) => n.title)).toContain('Nueva solicitud: Mantenimiento bomba')
    expect((await q(`SELECT status, external_ref FROM public.work_requests WHERE id = $1`, [id]))[0]).toMatchObject({ status: 'open', external_ref: 'OT-1' })
  })

  it('un lector del personal, un externo o un anónimo no pueden crear', async () => {
    for (const who of ['viewer', 'pedro', 'tecnico', 'beto'] as const) {
      await asUser(u[who])
      await expect(create()).rejects.toThrow(/permiso/)
    }
    await asUser(null)
    await expect(create()).rejects.toThrow(/permission denied/)
  })

  it('no se escribe directo en las tablas', async () => {
    await asUser(u.ana)
    await expect(db.query(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1, $2, 'x yz')`, [tA, acme])).rejects.toThrow(/permission denied/)
    await expect(db.query(`UPDATE public.work_requests SET status = 'completed'`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`INSERT INTO public.work_reports (request_id, tenant_id, attempt, summary, signer_name, signature_png) VALUES (gen_random_uuid(), $1, 1, 'xxxxxxxxxxx', 'ab', 'x')`, [tA])).rejects.toThrow(/permission denied/)
  })

  it('valida prioridad, lista de revisión y empresa', async () => {
    await asUser(u.coord)
    await expect(create(acme, { priority: 'crítica' })).rejects.toThrow()
    await expect(create(acme, { checklist: Array.from({ length: 21 }, (_, i) => `p${i}`) })).rejects.toThrow(/20 puntos/)
    await expect(create(acmeB)).rejects.toThrow(/permiso/) // empresa externa de otra empresa cliente
  })

  it('con la suscripción vencida no se crean solicitudes nuevas', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.subscriptions SET trial_ends_at = now() - interval '1 day' WHERE tenant_id = $1`, [tA])
    await asUser(u.coord)
    await expect(create()).rejects.toThrow(/suscripción no está activa/)
    await asSuperuser()
    await db.query(`UPDATE public.subscriptions SET trial_ends_at = now() + interval '14 days' WHERE tenant_id = $1`, [tA])
  })
})

describe('visibilidad', () => {
  let w1: string
  let w2: string
  beforeAll(async () => {
    await asUser(u.coord)
    w1 = await create(acme, { title: 'Trabajo de Acme' })
    w2 = await create(globex, { title: 'Trabajo de Globex' })
    await q(`SELECT public.assign_work_request($1, $2)`, [w1, mTec])
  })
  const ids = async (who: Who | null) => {
    await asUser(who ? u[who] : null)
    return (await q<{ id: string }>(`SELECT id FROM public.work_requests`)).map((r) => r.id)
  }

  it('el personal ve todo lo de su empresa y nada de otras', async () => {
    const mine = await ids('viewer')
    expect(mine).toEqual(expect.arrayContaining([w1, w2]))
    expect(await ids('beto')).toEqual([])
  })
  it('el responsable ve lo de su empresa externa, no lo de otra', async () => {
    const p = await ids('pedro')
    expect(p).toContain(w1)
    expect(p).not.toContain(w2)
    expect(await ids('otro')).toEqual([w2])
  })
  it('el técnico solo ve lo que tiene asignado; el lector externo ve lo de su empresa', async () => {
    expect(await ids('tecnico')).toEqual([w1])
    expect(await ids('tecnico2')).toEqual([])
    expect(await ids('extviewer')).toContain(w1)
  })
  it('un anónimo no ve nada', async () => {
    await asUser(null)
    await expect(q(`SELECT * FROM public.work_requests`)).rejects.toThrow(/permission denied/)
  })
  it('una empresa externa suspendida pierde el acceso', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_companies SET status = 'suspended' WHERE id = $1`, [globex])
    expect(await ids('otro')).toEqual([])
    await asSuperuser()
    await db.query(`UPDATE public.external_companies SET status = 'active' WHERE id = $1`, [globex])
  })
})

describe('asignar y "Apto"', () => {
  let docType: string
  let w: string
  beforeAll(async () => {
    await asSuperuser()
    docType = (await q<{ id: string }>(`INSERT INTO public.document_types (tenant_id, name, scope) VALUES ($1, 'Licencia', 'person') RETURNING id`, [tA]))[0].id
    await asUser(u.coord)
    w = await create()
  })
  afterAll(async () => {
    await asSuperuser()
    await db.query(`DELETE FROM public.external_documents WHERE document_type_id = $1`, [docType])
    await db.query(`DELETE FROM public.document_types WHERE id = $1`, [docType])
  })
  const approve = async (member: string, expires: string | null) => {
    await asSuperuser()
    await db.query(
      `INSERT INTO public.external_documents (tenant_id, external_company_id, member_id, document_type_id, file_path, file_name, mime_type, size_bytes, status, expires_on, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, 'l.pdf', 'application/pdf', 100, 'approved', $6, $7)`,
      [tA, acme, member, docType, `${tA}/${acme}/${member}-${Math.random().toString(36).slice(2)}.pdf`, expires, u.ana],
    )
  }

  it('el personal y el responsable ven quién es Apto', async () => {
    await approve(mTec, new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10))
    for (const who of ['coord', 'pedro'] as const) {
      await asUser(u[who])
      const r = await q<{ member_id: string; apt: boolean }>(`SELECT * FROM public.work_assignees($1)`, [acme])
      expect(r.find((x) => x.member_id === mTec)!.apt).toBe(true)
      expect(r.find((x) => x.member_id === mTec2)!.apt).toBe(false)
    }
  })
  it('un técnico o un lector no ven la lista de asignables', async () => {
    for (const who of ['tecnico', 'viewer', 'otro'] as const) {
      await asUser(u[who])
      expect(await q(`SELECT * FROM public.work_assignees($1)`, [acme])).toHaveLength(0)
    }
  })
  it('no se asigna a quien no es Apto', async () => {
    await asUser(u.coord)
    await expect(q(`SELECT public.assign_work_request($1, $2)`, [w, mTec2])).rejects.toThrow(/no es Apto/)
    expect(await status(w)).toBe('open')
  })
  it('se asigna a quien sí, y se le avisa', async () => {
    await asUser(u.pedro)
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    expect(await status(w)).toBe('assigned')
    await asUser(u.tecnico)
    expect((await q(`SELECT title FROM public.notifications WHERE kind = 'work'`)).map((n) => n.title)).toContain('Trabajo asignado: Mantenimiento bomba')
  })
  it('un documento vencido después de asignar impide registrar entrada', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_documents SET expires_on = current_date - 1 WHERE member_id = $1`, [mTec])
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/no eres Apto/)
    expect(await status(w)).toBe('assigned')
    await asSuperuser()
    await db.query(`UPDATE public.external_documents SET expires_on = current_date + 90 WHERE member_id = $1`, [mTec])
  })
  it('personas de otra empresa, lectores o roles sin permiso no asignan', async () => {
    for (const who of ['otro', 'tecnico', 'extviewer', 'viewer', 'beto'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])).rejects.toThrow(/permiso|no encontrada/)
    }
  })
  it('no se asigna a alguien de otra empresa externa', async () => {
    await asUser(u.coord)
    const g = await create(globex)
    await expect(q(`SELECT public.assign_work_request($1, $2)`, [g, mTec])).rejects.toThrow(/no disponible/)
  })
})

describe('entrada, salida, evidencias y reporte', () => {
  it('flujo completo hasta enviada y aprobada', async () => {
    const w = await toSubmitted()
    expect(await status(w)).toBe('submitted')
    await asUser(u.coord)
    await q(`SELECT public.review_work_request($1, 'approved', '')`, [w])
    expect(await status(w)).toBe('completed')
    await asUser(u.tecnico)
    expect((await q(`SELECT title FROM public.notifications WHERE kind = 'work'`)).map((n) => n.title)).toContain('Trabajo aprobado: Mantenimiento bomba')
    const kinds = (await q<{ kind: string }>(`SELECT kind FROM public.work_events WHERE request_id = $1 ORDER BY created_at, id`, [w])).map((e) => e.kind)
    expect(kinds).toEqual(expect.arrayContaining(['created', 'assigned', 'check_in', 'evidence', 'check_out', 'report_submitted', 'review_approved']))
    const ev = (await q(`SELECT lat, lng FROM public.work_events WHERE request_id = $1 AND kind = 'check_in'`, [w]))[0]
    expect(ev).toMatchObject({ lat: 19.4, lng: -99.1 })
  })

  it('solo la persona asignada puede registrar entrada', async () => {
    await asUser(u.coord)
    const w = await create()
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    for (const who of ['tecnico2', 'pedro', 'coord', 'extviewer'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/no encontrada/)
    }
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w]) // reintento: no falla ni duplica
    expect(await q(`SELECT 1 FROM public.work_events WHERE request_id = $1 AND kind = 'check_in'`, [w])).toHaveLength(1)
  })

  it('valida la ubicación', async () => {
    await asUser(u.coord)
    const w = await create()
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, 91, 0)`, [w])).rejects.toThrow(/Ubicación/)
    await expect(q(`SELECT public.work_check_in($1, 10, NULL)`, [w])).rejects.toThrow(/Ubicación/)
  })

  it('no hay salida sin entrada ni reporte sin salida', async () => {
    await asUser(u.coord)
    const w = await create()
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])).rejects.toThrow(/estado/)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    await evidence('tecnico', w, `x-${w}.jpg`)
    await asUser(u.tecnico)
    await expect(report(w)).rejects.toThrow(/salida/)
  })

  it('el reporte exige evidencia, firma válida, resumen y lista completa', async () => {
    await asUser(u.coord)
    const w = await create()
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    await q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])
    await expect(report(w)).rejects.toThrow(/evidencia/)
    await evidence('tecnico', w, `y-${w}.jpg`)
    await asUser(u.tecnico)
    await expect(report(w, { sig: 'data:image/svg+xml;base64,AAAA' })).rejects.toThrow(/Firma/)
    await expect(report(w, { sig: `data:image/png;base64,${'A'.repeat(160000)}` })).rejects.toThrow(/Firma/)
    await expect(report(w, { summary: 'corto' })).rejects.toThrow(/resumen/)
    await expect(report(w, { signer: ' ' })).rejects.toThrow(/firma/)
    await expect(report(w, { checklist: [{ done: true }] })).rejects.toThrow(/lista/)
    await expect(report(w, { checklist: [{ done: 'si' }, { done: true }] })).rejects.toThrow(/lista/)
    await report(w)
    expect(await status(w)).toBe('submitted')
    await asUser(u.tecnico)
    const rep = (await q(`SELECT checklist FROM public.work_reports WHERE request_id = $1`, [w]))[0]
    expect(rep.checklist).toEqual([{ text: 'Apagar equipo', done: true }, { text: 'Cambiar sello', done: true }])
  })

  it('un reporte ya enviado no se puede reenviar ni se añaden evidencias', async () => {
    const w = await toSubmitted()
    await asUser(u.tecnico)
    await expect(report(w)).rejects.toThrow(/salida/)
    const p = await upload('tecnico', tA, acme, `late-${w}.jpg`)
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_add_evidence($1, $2, 'f.jpg', 'image/jpeg', 10, '')`, [w, p])).rejects.toThrow(/Ya no se pueden/)
  })

  it('evidencias: ruta, tipo, tamaño y archivo realmente subido', async () => {
    await asUser(u.coord)
    const w = await create()
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    const add = (p: string, mime = 'image/jpeg', size = 100) => q(`SELECT public.work_add_evidence($1, $2, 'f', $3, $4, '')`, [w, p, mime, size])
    await expect(add(`${tA}/${acme}/no-existe.jpg`)).rejects.toThrow(/no se subió/)
    const otraEmpresa = await upload('tecnico', tA, globex, 'otra.jpg').catch(() => null)
    expect(otraEmpresa).not.toBeNull() // el superusuario del test puede insertar; la validación está en la función
    await asUser(u.tecnico)
    await expect(add(`${tA}/${globex}/otra.jpg`)).rejects.toThrow(/Ruta/)
    const ok = await upload('tecnico', tA, acme, `ok-${w}.jpg`)
    await asUser(u.tecnico)
    await expect(add(ok, 'image/gif')).rejects.toThrow(/PDF, JPG o PNG/)
    await expect(add(ok, 'image/jpeg', 20_000_000)).rejects.toThrow(/10 MB/)
    await add(ok)
  })

  it('las evidencias solo las ven quienes ven la solicitud', async () => {
    const w = await toSubmitted()
    for (const who of ['tecnico', 'pedro', 'coord', 'extviewer'] as const) {
      await asUser(u[who])
      expect(await q(`SELECT id FROM public.work_evidence WHERE request_id = $1`, [w])).toHaveLength(1)
      expect(await q(`SELECT id FROM public.work_reports WHERE request_id = $1`, [w])).toHaveLength(1)
    }
    for (const who of ['tecnico2', 'otro', 'beto'] as const) {
      await asUser(u[who])
      expect(await q(`SELECT id FROM public.work_evidence WHERE request_id = $1`, [w])).toHaveLength(0)
      expect(await q(`SELECT id FROM public.work_reports WHERE request_id = $1`, [w])).toHaveLength(0)
      expect(await q(`SELECT id FROM public.work_events WHERE request_id = $1`, [w])).toHaveLength(0)
    }
  })

  it('el almacenamiento de evidencias es privado por empresa y por rol', async () => {
    await asUser(u.tecnico)
    await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tA}/${acme}/mio.jpg`, u.tecnico])
    await expect(db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tA}/${globex}/x.jpg`, u.tecnico])).rejects.toThrow()
    await expect(db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tB}/${acmeB}/x.jpg`, u.tecnico])).rejects.toThrow()
    await asUser(u.extviewer)
    await expect(db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tA}/${acme}/v.jpg`, u.extviewer])).rejects.toThrow()
    await asUser(u.coord)
    await expect(db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('evidence', $1, $2)`, [`${tA}/${acme}/c.jpg`, u.coord])).rejects.toThrow()
    await asUser(u.tecnico2)
    expect(await q(`SELECT 1 FROM storage.objects WHERE bucket_id = 'evidence' AND name = $1`, [`${tA}/${acme}/mio.jpg`])).toHaveLength(0)
  })
})

describe('revisión y cancelación', () => {
  it('rechazar exige motivo y devuelve a corrección; se puede reenviar con nueva evidencia', async () => {
    const w = await toSubmitted()
    await asUser(u.coord)
    await expect(q(`SELECT public.review_work_request($1, 'rejected', ' ')`, [w])).rejects.toThrow(/corregir/)
    await q(`SELECT public.review_work_request($1, 'rejected', 'Falta foto del sello')`, [w])
    expect(await status(w)).toBe('rework')
    await asUser(u.tecnico)
    expect((await q(`SELECT title FROM public.notifications WHERE kind = 'work'`)).map((n) => n.title)).toContain('Trabajo con correcciones: Mantenimiento bomba')
    await evidence('tecnico', w, `r-${w}.jpg`)
    await asUser(u.tecnico)
    await report(w, { summary: 'Se agregó la foto del sello' })
    expect(await status(w)).toBe('submitted')
    await asUser(u.coord)
    const reps = await q(`SELECT attempt, decision, review_note FROM public.work_reports WHERE request_id = $1 ORDER BY attempt`, [w])
    expect(reps).toEqual([{ attempt: 1, decision: 'rejected', review_note: 'Falta foto del sello' }, { attempt: 2, decision: null, review_note: '' }])
    await q(`SELECT public.review_work_request($1, 'approved', '')`, [w])
    expect(await status(w)).toBe('completed')
  })

  it('solo admin/coordinador revisan y solo lo enviado', async () => {
    const w = await toSubmitted()
    for (const who of ['viewer', 'pedro', 'tecnico', 'beto'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.review_work_request($1, 'approved', '')`, [w])).rejects.toThrow(/permiso|no encontrada/)
    }
    await asUser(u.coord)
    await expect(q(`SELECT public.review_work_request($1, 'quizá', '')`, [w])).rejects.toThrow(/Decisión/)
    await q(`SELECT public.review_work_request($1, 'approved', '')`, [w])
    await expect(q(`SELECT public.review_work_request($1, 'approved', '')`, [w])).rejects.toThrow(/por revisar/)
  })

  it('cancelar: con motivo, avisa a la persona asignada y cierra la solicitud', async () => {
    await asUser(u.coord)
    const w = await create(acme, { title: 'Se cancela' })
    await q(`SELECT public.assign_work_request($1, $2)`, [w, mTec])
    await expect(q(`SELECT public.cancel_work_request($1, '')`, [w])).rejects.toThrow(/motivo/)
    await asUser(u.pedro)
    await expect(q(`SELECT public.cancel_work_request($1, 'quiero')`, [w])).rejects.toThrow(/permiso/)
    await asUser(u.coord)
    await q(`SELECT public.cancel_work_request($1, 'Ya no hace falta')`, [w])
    expect(await status(w)).toBe('canceled')
    await asUser(u.coord)
    await expect(q(`SELECT public.cancel_work_request($1, 'otra vez')`, [w])).rejects.toThrow(/cerrada/)
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/estado/)
    expect((await q(`SELECT title FROM public.notifications WHERE kind = 'work'`)).map((n) => n.title)).toContain('Trabajo cancelado: Se cancela')
  })

  it('las acciones quedan en la bitácora de la empresa', async () => {
    await asUser(u.ana)
    const actions = (await q<{ action: string }>(`SELECT DISTINCT action FROM public.audit_logs WHERE action LIKE 'work.%'`)).map((a) => a.action)
    expect(actions).toEqual(expect.arrayContaining(['work.created', 'work.approved', 'work.rejected', 'work.canceled']))
  })
})
