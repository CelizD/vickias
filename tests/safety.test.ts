import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser as superuser, asUser as actAs, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'tecnico2' | 'extviewer' | 'otro' | 'ajeno'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string
let tB: string
let acme: string
let mTec: string
let mTec2: string
let mPedro: string

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const QUIZ = [
  { question: '¿Qué usas en altura?', options: ['Nada', 'Arnés', 'Cinta'], correct: 1 },
  { question: '¿Cuándo se bloquea la energía?', options: ['Después', 'Antes', 'Nunca'], correct: 1 },
]

const course = async (o: Partial<{ title: string; validity: number | null; pass: number | null; required: boolean; active: boolean; questions: unknown[] }> = {}) => {
  await asUser(u.coord)
  const pass = o.pass === undefined ? 70 : o.pass
  return (
    await q<{ id: string }>(`SELECT public.save_safety_course($1, NULL, $2, 'Desc', 'Material', $3, $4, $5, $6, $7::jsonb) AS id`, [
      tA, o.title ?? 'Trabajo en altura', o.validity === undefined ? 12 : o.validity, pass, o.required ?? false, o.active ?? true,
      JSON.stringify(pass === null ? [] : o.questions ?? QUIZ),
    ])
  )[0].id
}
const attempt = async (who: Who, c: string, answers: number[]) => {
  await asUser(u[who])
  return (await q<{ r: any }>(`SELECT public.submit_course_attempt($1, $2::int[]) AS r`, [c, answers]))[0].r
}
const apt = async (m: string) => {
  await asSuperuser()
  return (await q<{ a: boolean }>(`SELECT public.member_is_apt($1, $2, $3) AS a`, [tA, acme, m]))[0].a
}
const newWork = async (kinds: string[] = [], member = mTec) => {
  await asUser(u.coord)
  const w = (await q<{ id: string }>(`SELECT public.create_work_request($1, 'Trabajo', '', '', 'normal', NULL, ARRAY['Paso 1'], '') AS id`, [acme]))[0].id
  if (kinds.length) await q(`SELECT public.set_work_permit_kinds($1, $2::text[])`, [w, kinds])
  await q(`SELECT public.assign_work_request($1, $2)`, [w, member])
  return w
}
const status = async (w: string) => {
  await asSuperuser()
  return (await q(`SELECT status FROM public.work_requests WHERE id = $1`, [w]))[0].status
}

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'pedro', 'tecnico', 'tecnico2', 'extviewer', 'otro', 'ajeno'] as const) u[n] = await createUser(db, n)
  await asUser(u.ana)
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await asUser(u.otro)
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator'), ($1, $3, 'viewer')`, [tA, u.coord, u.viewer])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Acme') RETURNING id`, [tA]))[0].id
  mPedro = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_admin') RETURNING id`, [tA, acme, u.pedro]))[0].id
  mTec = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, acme, u.tecnico]))[0].id
  mTec2 = (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician') RETURNING id`, [tA, acme, u.tecnico2]))[0].id
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_viewer')`, [tA, acme, u.extviewer])
  const bco = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, 'Beta') RETURNING id`, [tB]))[0].id
  await db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, 'ext_technician')`, [tB, bco, u.ajeno])
})
afterAll(async () => {
  await db.close()
})

describe('cursos: administración', () => {
  it('solo admin/coordinador crean cursos; lector y externos no', async () => {
    await course()
    for (const who of ['viewer', 'pedro', 'tecnico', 'ajeno'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.save_safety_course($1, NULL, 'X curso', '', '', NULL, NULL, false, true, '[]'::jsonb)`, [tA])).rejects.toThrow(/permiso/)
    }
  })
  it('valida el examen: preguntas obligatorias, respuesta correcta dentro de las opciones, opciones de texto', async () => {
    await asUser(u.coord)
    const save = (qs: unknown, pass: number | null = 70) =>
      q(`SELECT public.save_safety_course($1, NULL, 'Curso malo', '', '', NULL, $2, false, true, $3::jsonb)`, [tA, pass, JSON.stringify(qs)])
    await expect(save([])).rejects.toThrow(/1 a 30 preguntas/)
    await expect(save([{ question: '¿Algo?', options: ['a', 'b'], correct: 2 }])).rejects.toThrow(/no coincide/)
    await expect(save([{ question: '¿Algo?', options: ['a', 'b'], correct: -1 }])).rejects.toThrow(/no coincide/)
    await expect(save([{ question: '¿Algo?', options: ['a', 'b'], correct: 0.5 }])).rejects.toThrow()
    await expect(save([{ question: '¿Algo?', options: ['a'], correct: 0 }])).rejects.toThrow()
    await expect(save([{ question: '¿Algo?', options: ['a', 5], correct: 0 }])).rejects.toThrow(/texto/)
    await expect(save([{ question: '¿Algo?', options: ['a', ' '], correct: 0 }])).rejects.toThrow(/texto/)
    await expect(save('no-es-lista')).rejects.toThrow()
    await expect(save(Array.from({ length: 31 }, () => QUIZ[0]))).rejects.toThrow(/1 a 30/)
    await expect(q(`SELECT public.save_safety_course($1, NULL, 'ab', '', '', NULL, NULL, false, true, '[]'::jsonb)`, [tA])).rejects.toThrow()
    await expect(q(`SELECT public.save_safety_course($1, NULL, 'Curso', '', '', NULL, 101, false, true, '[]'::jsonb)`, [tA])).rejects.toThrow()
  })
  it('un curso solo de lectura no guarda preguntas aunque se manden', async () => {
    await asUser(u.coord)
    const id = (await q(`SELECT public.save_safety_course($1, NULL, 'Reglamento', '', 'Lee esto', NULL, NULL, false, true, $2::jsonb) AS id`, [tA, JSON.stringify(QUIZ)]))[0].id
    expect((await q(`SELECT * FROM public.course_questions_staff($1)`, [id])).length).toBe(0)
  })
  it('editar reemplaza las preguntas y no cruza empresas', async () => {
    const c = await course({ title: 'Editable' })
    await asUser(u.coord)
    await q(`SELECT public.save_safety_course($1, $2, 'Editable v2', '', '', NULL, 50, false, true, $3::jsonb)`, [tA, c, JSON.stringify([QUIZ[0]])])
    expect((await q(`SELECT * FROM public.course_questions_staff($1)`, [c])).length).toBe(1)
    await asUser(u.otro)
    await expect(q(`SELECT public.save_safety_course($1, $2, 'Robado', '', '', NULL, NULL, false, true, '[]'::jsonb)`, [tB, c])).rejects.toThrow(/no encontrado/)
    await expect(q(`SELECT * FROM public.course_questions_staff($1)`, [c])).rejects.toThrow()
  })
})

describe('cursos: las respuestas correctas no salen del servidor', () => {
  it('quien toma el curso ve las preguntas sin la respuesta; las tablas no se leen directo', async () => {
    const c = await course({ title: 'Secreto' })
    await asUser(u.tecnico)
    const rows = await q(`SELECT * FROM public.course_questions_to_take($1)`, [c])
    expect(rows).toHaveLength(2)
    expect(Object.keys(rows[0]).sort()).toEqual(['options', 'pos', 'question'])
    expect(JSON.stringify(rows)).not.toContain('correct')
    await expect(q(`SELECT * FROM public.safety_questions`)).rejects.toThrow()
    await expect(q(`SELECT * FROM public.course_questions_staff($1)`, [c])).rejects.toThrow()
    await asUser(u.ajeno)
    await expect(q(`SELECT * FROM public.course_questions_to_take($1)`, [c])).rejects.toThrow(/no encontrado/)
  })
  it('el resultado de un intento no revela cuáles fallaron', async () => {
    const c = await course({ title: 'Sin pistas' })
    const r = await attempt('tecnico', c, [0, 0])
    expect(Object.keys(r).sort()).toEqual(['expires_at', 'passed', 'score'])
  })
})

describe('cursos: tomar el curso', () => {
  it('califica en el servidor, con vigencia', async () => {
    const c = await course({ title: 'Altura', validity: 12, pass: 70 })
    const bad = await attempt('tecnico', c, [0, 1])
    expect(bad).toMatchObject({ passed: false, score: 50, expires_at: null })
    const ok = await attempt('tecnico', c, [1, 1])
    expect(ok).toMatchObject({ passed: true, score: 100 })
    expect(ok.expires_at).toBe(new Date(new Date().setFullYear(new Date().getFullYear() + 1)).toISOString().slice(0, 10))
  })
  it('con exactamente la calificación mínima se aprueba', async () => {
    const c = await course({ title: 'Umbral', pass: 50 })
    expect(await attempt('pedro', c, [1, 0])).toMatchObject({ passed: true, score: 50 })
    const d = await course({ title: 'Umbral alto', pass: 51 })
    expect(await attempt('pedro', d, [1, 0])).toMatchObject({ passed: false, score: 50 })
  })
  it('exige responder todo y no acepta respuestas de más', async () => {
    const c = await course({ title: 'Completo' })
    await expect(attempt('tecnico', c, [1])).rejects.toThrow(/todas/)
    await expect(attempt('tecnico', c, [1, 1, 1])).rejects.toThrow(/todas/)
    await expect(attempt('tecnico', c, [])).rejects.toThrow(/todas/)
  })
  it('máximo 6 intentos por día', async () => {
    const c = await course({ title: 'Intentos' })
    for (let i = 0; i < 6; i++) await attempt('tecnico2', c, [0, 0])
    await expect(attempt('tecnico2', c, [1, 1])).rejects.toThrow(/máximo de intentos/)
    await asUser(u.tecnico2)
    const [row] = await q(`SELECT attempts_today FROM public.my_safety_status($1) WHERE course_id = $2`, [tA, c])
    expect(row.attempts_today).toBe(6)
  })
  it('un curso de lectura se acredita al confirmar', async () => {
    await asUser(u.coord)
    const c = (await q(`SELECT public.save_safety_course($1, NULL, 'Reglamento interno', '', 'Texto', NULL, NULL, false, true, '[]'::jsonb) AS id`, [tA]))[0].id
    expect(await attempt('pedro', c, [])).toMatchObject({ passed: true, score: null, expires_at: null })
  })
  it('no pueden tomarlo: otra empresa, lector externo, personal ni cursos inactivos', async () => {
    const c = await course({ title: 'Cerrado' })
    await expect(attempt('ajeno', c, [1, 1])).rejects.toThrow(/no disponible/)
    await expect(attempt('extviewer', c, [1, 1])).rejects.toThrow(/no disponible/)
    await expect(attempt('coord', c, [1, 1])).rejects.toThrow(/no disponible/)
    const off = await course({ title: 'Apagado', active: false })
    await expect(attempt('tecnico', off, [1, 1])).rejects.toThrow(/no disponible/)
    await asUser(null)
    await expect(q(`SELECT public.submit_course_attempt($1, ARRAY[1,1])`, [c])).rejects.toThrow()
  })
})

describe('cursos obligatorios y «Apto»', () => {
  it('sin el curso obligatorio no es Apto; al aprobarlo sí; al vencer deja de serlo', async () => {
    expect(await apt(mTec)).toBe(true)
    const c = await course({ title: 'Obligatorio A', required: true, validity: 6 })
    expect(await apt(mTec)).toBe(false)
    expect(await apt(mPedro)).toBe(false)
    await attempt('tecnico', c, [0, 0])
    expect(await apt(mTec)).toBe(false) // reprobado
    await attempt('tecnico', c, [1, 1])
    expect(await apt(mTec)).toBe(true)
    expect(await apt(mPedro)).toBe(false) // cada persona el suyo
    await asSuperuser()
    await db.query(`UPDATE public.safety_completions SET expires_at = current_date - 1 WHERE course_id = $1`, [c])
    expect(await apt(mTec)).toBe(false)
    await asUser(u.tecnico)
    expect((await q(`SELECT state FROM public.my_safety_status($1) WHERE course_id = $2`, [tA, c]))[0].state).toBe('expired')
    // desactivarlo o dejar de exigirlo lo quita del cálculo
    await asUser(u.coord)
    await q(`SELECT public.save_safety_course($1, $2, 'Obligatorio A', '', '', 6, 70, false, true, $3::jsonb)`, [tA, c, JSON.stringify(QUIZ)])
    expect(await apt(mTec)).toBe(true)
    await asUser(u.coord)
    await q(`SELECT public.save_safety_course($1, $2, 'Obligatorio A', '', '', 6, 70, true, false, $3::jsonb)`, [tA, c, JSON.stringify(QUIZ)])
    expect(await apt(mTec)).toBe(true)
  })
  it('el lector externo no necesita cursos', async () => {
    await asSuperuser()
    const mv = (await q(`SELECT id FROM public.external_members WHERE user_id = $1`, [u.extviewer]))[0].id
    await course({ title: 'Obligatorio B', required: true })
    expect(await apt(mv)).toBe(true)
  })
  it('un curso obligatorio de otra empresa no afecta', async () => {
    await asUser(u.otro)
    await q(`SELECT public.save_safety_course($1, NULL, 'Curso de B', '', '', NULL, NULL, true, true, '[]'::jsonb)`, [tB])
    const before = await apt(mPedro)
    expect(before).toBe(false) // por 'Obligatorio B' de A, no por el de B
  })
  it('un curso exigido después de asignar bloquea la entrada y la asignación', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = false WHERE tenant_id = $1`, [tA])
    const w = await newWork()
    await asUser(u.coord)
    const c = await course({ title: 'Nuevo obligatorio', required: true })
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/Apto/)
    await asUser(u.coord)
    const w2 = (await q(`SELECT public.create_work_request($1, 'Otro', '', '', 'normal', NULL, ARRAY[]::text[], '') AS id`, [acme]))[0].id
    await expect(q(`SELECT public.assign_work_request($1, $2)`, [w2, mTec])).rejects.toThrow(/Apto/)
    await attempt('tecnico', c, [1, 1])
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    expect(await status(w)).toBe('in_progress')
  })
})

describe('inducción presencial', () => {
  it('la registra el personal con su vigencia y cuenta como curso aprobado', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = false WHERE tenant_id = $1`, [tA])
    const c = await course({ title: 'Inducción de planta', required: true, validity: 12 })
    expect(await apt(mTec2)).toBe(false)
    await asUser(u.coord)
    await q(`SELECT public.record_course_completion($1, $2, current_date - 10, 'Impartida por Luis')`, [c, mTec2])
    expect(await apt(mTec2)).toBe(true)
    await asSuperuser()
    const row = (await q(`SELECT method, passed, expires_at, recorded_by FROM public.safety_completions WHERE course_id = $1 AND member_id = $2`, [c, mTec2]))[0]
    expect(row).toMatchObject({ method: 'in_person', passed: true, recorded_by: u.coord })
    expect(String(row.expires_at.toISOString?.().slice(0, 10) ?? row.expires_at)).toBe(
      new Date(new Date(Date.now() - 10 * 86400000).setFullYear(new Date().getFullYear() + 1)).toISOString().slice(0, 10),
    )
  })
  it('solo personal admin/coordinador, a personas activas de su empresa, sin fechas futuras', async () => {
    const c = await course({ title: 'Otra inducción' })
    for (const who of ['viewer', 'tecnico', 'ajeno', 'otro'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.record_course_completion($1, $2, current_date, '')`, [c, mTec])).rejects.toThrow(/no encontrado/)
    }
    await asUser(u.coord)
    await expect(q(`SELECT public.record_course_completion($1, $2, current_date + 1, '')`, [c, mTec])).rejects.toThrow(/Fecha/)
    await expect(q(`SELECT public.record_course_completion($1, $2, current_date - 4000, '')`, [c, mTec])).rejects.toThrow(/Fecha/)
    await asSuperuser()
    const viewerMember = (await q(`SELECT id FROM public.external_members WHERE user_id = $1`, [u.extviewer]))[0].id
    await asUser(u.coord)
    await expect(q(`SELECT public.record_course_completion($1, $2, current_date, '')`, [c, viewerMember])).rejects.toThrow(/no encontrada/)
  })
})

describe('cursos: quién ve qué', () => {
  it('cada persona ve solo sus resultados; el personal ve la matriz', async () => {
    const c = await course({ title: 'Visibilidad' })
    await attempt('tecnico', c, [1, 1])
    await asUser(u.tecnico2)
    expect((await q(`SELECT * FROM public.safety_completions WHERE course_id = $1`, [c])).length).toBe(0)
    await asUser(u.tecnico)
    expect((await q(`SELECT * FROM public.safety_completions WHERE course_id = $1`, [c])).length).toBe(1)
    await asUser(u.coord)
    expect((await q(`SELECT * FROM public.safety_completions WHERE course_id = $1`, [c])).length).toBe(1)
    const matrix = await q(`SELECT member_name, state FROM public.safety_overview($1) WHERE course_id = $2 ORDER BY member_name`, [tA, c])
    expect(matrix.map((r: any) => [r.member_name, r.state])).toEqual([['pedro', 'missing'], ['tecnico', 'valid'], ['tecnico2', 'missing']])
    for (const who of ['pedro', 'ajeno', 'otro'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT * FROM public.safety_overview($1)`, [tA])).rejects.toThrow(/Sin acceso/)
    }
    await asUser(u.ajeno)
    expect((await q(`SELECT * FROM public.safety_courses WHERE tenant_id = $1`, [tA])).length).toBe(0)
    await expect(q(`SELECT * FROM public.my_safety_status($1)`, [tA])).rejects.toThrow(/Sin acceso/)
  })
  it('un curso inactivo se oculta a los externos pero el personal lo sigue viendo', async () => {
    const c = await course({ title: 'Oculto', active: false })
    await asUser(u.tecnico)
    expect((await q(`SELECT * FROM public.safety_courses WHERE id = $1`, [c])).length).toBe(0)
    await asUser(u.viewer)
    expect((await q(`SELECT * FROM public.safety_courses WHERE id = $1`, [c])).length).toBe(1)
  })
})

describe('permisos de trabajo', () => {
  beforeAll(async () => {
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = false WHERE tenant_id = $1`, [tA])
  })
  const clock = async (w: string, mins: number) => {
    await asSuperuser()
    await db.query(`UPDATE public.work_permits SET valid_from = now() - interval '2 hours', valid_until = now() + ($2 || ' minutes')::interval WHERE request_id = $1 AND status = 'approved'`, [w, String(mins)])
  }
  const request = async (w: string, kind = 'height') => {
    await asUser(u.tecnico)
    return (await q(`SELECT public.request_work_permit($1, $2, 'Caída de 4 m', 'Arnés y línea de vida') AS id`, [w, kind]))[0].id as string
  }
  const review = async (p: string, approve = true, note = '', hours = 12) => {
    await asUser(u.coord)
    return q(`SELECT public.review_work_permit($1, $2, $3, $4)`, [p, approve, note, hours])
  }

  it('solo el personal define qué permisos exige un trabajo, y solo antes de empezar', async () => {
    const w = await newWork()
    for (const who of ['viewer', 'pedro', 'tecnico', 'otro'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.set_work_permit_kinds($1, ARRAY['height'])`, [w])).rejects.toThrow(/no encontrada/)
    }
    await asUser(u.coord)
    await expect(q(`SELECT public.set_work_permit_kinds($1, ARRAY['volar'])`, [w])).rejects.toThrow(/inválido/)
    await q(`SELECT public.set_work_permit_kinds($1, ARRAY['hot_work', 'height', 'height'])`, [w])
    await asSuperuser()
    expect((await q(`SELECT permit_kinds FROM public.work_requests WHERE id = $1`, [w]))[0].permit_kinds).toEqual(['height', 'hot_work'])
    await asUser(u.coord)
    await q(`SELECT public.set_work_permit_kinds($1, ARRAY[]::text[])`, [w])
    await q(`SELECT public.set_work_permit_kinds($1, ARRAY['height'])`, [w])
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/permiso/)
    await asUser(u.coord)
    const w2 = await newWork()
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w2])
    await asUser(u.coord)
    await expect(q(`SELECT public.set_work_permit_kinds($1, ARRAY['height'])`, [w2])).rejects.toThrow(/Ya no/)
  })

  it('no se puede entrar sin permiso aprobado y vigente; con él, sí; al salir se cierra', async () => {
    const w = await newWork(['height'])
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/height/)
    const p = await request(w)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/permiso/) // pendiente no basta
    await review(p, true, 'Ok', 8)
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    expect(await status(w)).toBe('in_progress')
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_out($1, NULL, NULL)`, [w])
    await asSuperuser()
    expect((await q(`SELECT status FROM public.work_permits WHERE id = $1`, [p]))[0].status).toBe('closed')
  })

  it('un permiso vencido, rechazado o de otro tipo no sirve', async () => {
    const w = await newWork(['height', 'hot_work'])
    const p = await request(w)
    await review(p, true, '', 1)
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/hot_work/) // falta el otro tipo
    const p2 = await request(w, 'hot_work')
    await review(p2, true, '', 1)
    await clock(w, -5) // ya venció
    await asUser(u.tecnico)
    await expect(q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])).rejects.toThrow(/permiso/)
    await clock(w, 30)
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    expect(await status(w)).toBe('in_progress')
  })

  it('un permiso vencido se cierra para poder pedir otro del mismo tipo', async () => {
    const w = await newWork(['electrical'])
    const p = await request(w, 'electrical')
    await asUser(u.tecnico)
    await expect(q(`SELECT public.request_work_permit($1, 'electrical', 'Descarga', 'Bloqueo y etiquetado')`, [w])).rejects.toThrow(/en curso/)
    await review(p, true, '', 1)
    await clock(w, -1)
    const p2 = await request(w, 'electrical')
    expect(p2).not.toBe(p)
    await asSuperuser()
    expect((await q(`SELECT status FROM public.work_permits WHERE id = $1`, [p]))[0].status).toBe('closed')
  })

  it('rechazar exige motivo; vigencia de 1 a 168 h; solo se revisa una vez y solo el personal de esa empresa', async () => {
    const w = await newWork()
    const p = await request(w)
    await expect(review(p, false, '')).rejects.toThrow(/motivo/)
    await expect(review(p, true, '', 0)).rejects.toThrow(/168/)
    await expect(review(p, true, '', 169)).rejects.toThrow(/168/)
    for (const who of ['viewer', 'pedro', 'tecnico', 'otro', 'ajeno'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.review_work_permit($1, true, '', 8)`, [p])).rejects.toThrow(/no encontrado/)
    }
    await review(p, false, 'Falta línea de vida')
    await expect(review(p, true, '', 8)).rejects.toThrow(/ya fue revisado/)
    await asSuperuser()
    expect((await q(`SELECT status, review_note FROM public.work_permits WHERE id = $1`, [p]))[0]).toMatchObject({ status: 'rejected', review_note: 'Falta línea de vida' })
  })

  it('solo quien tiene asignado el trabajo puede pedir permisos; datos obligatorios; tipos válidos', async () => {
    const w = await newWork()
    for (const who of ['tecnico2', 'pedro', 'coord', 'ajeno'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.request_work_permit($1, 'height', 'Caída', 'Arnés completo')`, [w])).rejects.toThrow(/no encontrada/)
    }
    await asUser(u.tecnico)
    await expect(q(`SELECT public.request_work_permit($1, 'height', 'x', 'Arnés completo')`, [w])).rejects.toThrow(/riesgos/)
    await expect(q(`SELECT public.request_work_permit($1, 'height', 'Caída', '  ')`, [w])).rejects.toThrow(/riesgos/)
    await expect(q(`SELECT public.request_work_permit($1, 'nada', 'Caída', 'Arnés completo')`, [w])).rejects.toThrow(/inválido/)
    await expect(q(`SELECT public.request_work_permit($1, NULL, 'Caída', 'Arnés completo')`, [w])).rejects.toThrow(/inválido/)
  })

  it('el personal recibe aviso al pedirlo y el técnico al revisarlo', async () => {
    const w = await newWork()
    const p = await request(w)
    await asSuperuser()
    const staff = await q(`SELECT user_id, title FROM public.notifications WHERE entity_id = $1 AND title LIKE 'Permiso de trabajo por revisar%'`, [w])
    expect(staff.map((n: any) => n.user_id).sort()).toEqual([u.ana, u.coord].sort())
    await review(p, false, 'Incompleto')
    await asSuperuser()
    const tech = await q(`SELECT title FROM public.notifications WHERE user_id = $1 AND entity_id = $2 AND title LIKE 'Permiso rechazado%'`, [u.tecnico, w])
    expect(tech).toHaveLength(1)
  })

  it('cancelar o cerrar: el responsable cancela lo pendiente, cierra lo aprobado; nadie más', async () => {
    const w = await newWork()
    const p = await request(w)
    await asUser(u.tecnico2)
    await expect(q(`SELECT public.close_work_permit($1)`, [p])).rejects.toThrow(/no encontrado/)
    await asUser(u.tecnico)
    await q(`SELECT public.close_work_permit($1)`, [p])
    await asSuperuser()
    expect((await q(`SELECT status FROM public.work_permits WHERE id = $1`, [p]))[0].status).toBe('canceled')
    const p2 = await request(w)
    await review(p2, true, '', 4)
    await asUser(u.coord)
    await q(`SELECT public.close_work_permit($1)`, [p2])
    await asUser(u.coord)
    await expect(q(`SELECT public.close_work_permit($1)`, [p2])).rejects.toThrow(/ya no está activo/)
    await asUser(u.ajeno)
    await expect(q(`SELECT public.close_work_permit($1)`, [p2])).rejects.toThrow(/no encontrado/)
  })

  it('un técnico no ve los permisos de trabajos que no son suyos', async () => {
    const w = await newWork()
    const p = await request(w)
    await asUser(u.tecnico2)
    expect((await q(`SELECT * FROM public.work_permits WHERE id = $1`, [p])).length).toBe(0)
    await asUser(u.tecnico)
    expect((await q(`SELECT * FROM public.work_permits WHERE id = $1`, [p])).length).toBe(1)
    await asUser(u.coord)
    expect((await q(`SELECT * FROM public.work_permits WHERE id = $1`, [p])).length).toBe(1)
    await asUser(u.otro)
    expect((await q(`SELECT * FROM public.work_permits WHERE id = $1`, [p])).length).toBe(0)
    await asUser(u.tecnico)
    await expect(q(`UPDATE public.work_permits SET status = 'approved'`)).rejects.toThrow()
    await expect(q(`INSERT INTO public.work_permits (tenant_id, request_id, kind, hazards, measures) VALUES ($1, $2, 'height', 'xxxxx', 'xxxxx')`, [tA, w])).rejects.toThrow()
  })

  it('reintentar la entrada ya registrada no vuelve a pedir permiso', async () => {
    const w = await newWork(['excavation'])
    const p = await request(w, 'excavation')
    await review(p, true, '', 4)
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w])
    await asSuperuser()
    await db.query(`UPDATE public.work_permits SET status = 'closed' WHERE id = $1`, [p])
    await asUser(u.tecnico)
    await q(`SELECT public.work_check_in($1, NULL, NULL)`, [w]) // idempotente
    expect(await status(w)).toBe('in_progress')
  })
})

describe('pase de acceso', () => {
  beforeAll(async () => {
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = false WHERE tenant_id = $1`, [tA])
  })
  const pass = async (who: Who) => {
    await asUser(u[who])
    return (await q<{ c: string }>(`SELECT public.my_access_pass() AS c`))[0].c
  }
  const verify = async (who: Who, tenant: string, code: string, action = 'check') => {
    await asUser(u[who])
    return (await q<{ r: any }>(`SELECT public.verify_access_pass($1, $2, $3) AS r`, [tenant, code, action]))[0].r
  }

  it('el código es estable, de 16 caracteres y cambia al rotarlo', async () => {
    const a = await pass('tecnico')
    expect(a).toMatch(/^[0-9A-F]{16}$/)
    expect(await pass('tecnico')).toBe(a)
    expect(await pass('tecnico2')).not.toBe(a)
    await asUser(u.tecnico)
    const b = (await q(`SELECT public.rotate_my_access_pass() AS c`))[0].c
    expect(b).toMatch(/^[0-9A-F]{16}$/)
    expect(b).not.toBe(a)
    expect(await pass('tecnico')).toBe(b)
    expect((await verify('coord', tA, a)).found).toBe(false) // el viejo ya no sirve
    expect((await verify('coord', tA, b)).found).toBe(true)
  })

  it('solo lo tienen las personas externas que trabajan; las tablas no se leen', async () => {
    for (const who of ['extviewer', 'coord', 'ana'] as const) {
      await asUser(u[who])
      await expect(q(`SELECT public.my_access_pass()`)).rejects.toThrow(/Sin acceso/)
    }
    await asUser(u.tecnico)
    await expect(q(`SELECT * FROM public.access_passes`)).rejects.toThrow()
    await expect(q(`SELECT * FROM public.access_events`)).rejects.toThrow()
    await asUser(null)
    await expect(q(`SELECT public.my_access_pass()`)).rejects.toThrow()
  })

  it('verifica con o sin guiones/minúsculas y muestra a la persona, su empresa y qué le falta', async () => {
    const code = await pass('tecnico')
    const spaced = code.toLowerCase().replace(/(.{4})/g, '$1-').slice(0, -1)
    const r = await verify('viewer', tA, spaced)
    expect(r).toMatchObject({ found: true, name: 'tecnico', company: 'Acme', apt: true, allowed: true, action: 'check', issues: [] })
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = false WHERE tenant_id = $1`, [tA])
    await asUser(u.coord)
    await course({ title: 'Curso de puerta', required: true })
    const r2 = await verify('viewer', tA, code)
    expect(r2.apt).toBe(false)
    expect(r2.issues).toEqual([{ kind: 'course', name: 'Curso de puerta', state: 'missing' }])
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = false WHERE tenant_id = $1`, [tA])
  })

  it('la entrada se registra si es Apto y se niega (y queda registrada) si no; la salida siempre', async () => {
    const code = await pass('tecnico2')
    expect((await verify('coord', tA, code, 'entry')).allowed).toBe(true)
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = true WHERE tenant_id = $1 AND title = 'Curso de puerta'`, [tA])
    const denied = await verify('coord', tA, code, 'entry')
    expect(denied).toMatchObject({ found: true, apt: false, allowed: false })
    expect((await verify('coord', tA, code, 'exit')).allowed).toBe(true)
    await asUser(u.ana)
    const log = await q(`SELECT kind, person, company FROM public.list_access_events($1, 10)`, [tA])
    expect(log.map((e: any) => e.kind)).toEqual(['exit', 'denied', 'entry'])
    expect(log[0]).toMatchObject({ person: 'tecnico2', company: 'Acme' })
    await asSuperuser()
    await db.query(`UPDATE public.safety_courses SET required = false WHERE tenant_id = $1`, [tA])
  })

  it('el lector solo consulta: no registra entradas ni salidas', async () => {
    const code = await pass('tecnico')
    await expect(verify('viewer', tA, code, 'entry')).rejects.toThrow(/permiso/)
    await expect(verify('viewer', tA, code, 'exit')).rejects.toThrow(/permiso/)
    await expect(verify('coord', tA, code, 'borrar')).rejects.toThrow(/inválida/)
  })

  it('no se puede verificar desde otra empresa ni con sesión ajena; no se filtra si el código existe', async () => {
    const code = await pass('tecnico')
    await asUser(u.otro)
    await expect(q(`SELECT public.verify_access_pass($1, $2)`, [tA, code])).rejects.toThrow(/Sin acceso/)
    expect((await verify('otro', tB, code)).found).toBe(false) // existe, pero no trabaja para B
    await asUser(u.pedro)
    await expect(q(`SELECT public.verify_access_pass($1, $2)`, [tA, code])).rejects.toThrow(/Sin acceso/)
    await asUser(null)
    await expect(q(`SELECT public.verify_access_pass($1, $2)`, [tA, code])).rejects.toThrow()
    // una persona que ya no está activa o cuya empresa se desactiva deja de verificarse
    await asSuperuser()
    await db.query(`UPDATE public.external_members SET status = 'disabled' WHERE id = $1`, [mTec])
    expect((await verify('coord', tA, code)).found).toBe(false)
    await asSuperuser()
    await db.query(`UPDATE public.external_members SET status = 'active' WHERE id = $1`, [mTec])
  })

  it('frena a quien prueba códigos al azar (10 inválidos en 10 minutos)', async () => {
    await asSuperuser()
    await db.query(`DELETE FROM public.access_events`)
    for (let i = 0; i < 10; i++) expect((await verify('coord', tA, 'ABCDEF0123456789')).found).toBe(false)
    await expect(verify('coord', tA, 'ABCDEF0123456789')).rejects.toThrow(/Demasiados/)
    const code = await pass('tecnico')
    await expect(verify('coord', tA, code)).rejects.toThrow(/Demasiados/) // aunque sea válido, ya está frenado
    expect((await verify('ana', tA, code)).found).toBe(true) // el freno es por persona que verifica
    await asUser(u.ana)
    expect((await q(`SELECT * FROM public.list_access_events($1, 50)`, [tA])).every((e: any) => e.kind !== 'invalid')).toBe(true)
    await asUser(u.pedro)
    await expect(q(`SELECT * FROM public.list_access_events($1, 50)`, [tA])).rejects.toThrow(/Sin acceso/)
  })
})
