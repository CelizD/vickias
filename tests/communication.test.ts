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

const asUser = (id: string | null) => actAs(db, id)
const asSuperuser = () => superuser(db)
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)

const newThread = async (company: string, subject: string, audience: string, body = 'Hola') =>
  (await db.query<{ id: string }>(`SELECT public.create_thread($1, $2, $3, $4) AS id`, [company, subject, audience, body])).rows[0].id
const post = (thread: string, body: string) => db.query(`SELECT public.post_message($1, $2)`, [thread, body])
const visibleThreads = async () => (await db.query<{ id: string }>(`SELECT id FROM public.threads`)).rows.map((r) => r.id)
const notes = async (kind?: string) =>
  (await db.query<{ title: string; kind: string; read_at: string | null }>(
    `SELECT title, kind, read_at FROM public.notifications ${kind ? `WHERE kind = '${kind}'` : ''} ORDER BY created_at`)).rows

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'beto', 'pedro', 'tecnico', 'tecnico2', 'extviewer', 'otro'] as const) u[n] = await createUser(db, n)
  await asUser(u.ana)
  tA = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`)).rows[0].id
  await asUser(u.beto)
  tB = (await db.query<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`)).rows[0].id

  await asSuperuser()
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1, $2, 'coordinator'), ($1, $3, 'viewer')`, [tA, u.coord, u.viewer])
  const mk = async (tenant: string, name: string) =>
    (await db.query<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1, $2) RETURNING id`, [tenant, name])).rows[0].id
  acme = await mk(tA, 'Acme')
  globex = await mk(tA, 'Globex')
  acmeB = await mk(tB, 'Acme B')
  const add = (tenant: string, company: string, who: Who, role: string) =>
    db.query(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1, $2, $3, $4)`, [tenant, company, u[who], role])
  await add(tA, acme, 'pedro', 'ext_admin')
  await add(tA, acme, 'tecnico', 'ext_technician')
  await add(tA, acme, 'tecnico2', 'ext_technician')
  await add(tA, acme, 'extviewer', 'ext_viewer')
  await add(tA, globex, 'otro', 'ext_admin')
})

afterAll(async () => {
  await db.close()
})

describe('conversaciones: quién puede ver y escribir', () => {
  let leads: string
  let todos: string
  let delTecnico: string

  it('el personal abre hilos; el nombre del autor queda guardado', async () => {
    await asUser(u.coord)
    leads = await newThread(acme, 'Acceso a planta', 'leads', 'Necesitamos sus listas de personal')
    todos = await newThread(acme, 'Aviso general', 'all', 'Mañana hay simulacro')
    const m = await db.query<{ sender_name: string; sender_side: string }>(`SELECT sender_name, sender_side FROM public.messages WHERE thread_id = $1`, [leads])
    expect(m.rows[0]).toMatchObject({ sender_name: 'coord', sender_side: 'staff' })
  })

  it('un viewer del personal y un lector externo no pueden escribir', async () => {
    await asUser(u.viewer)
    await expect(newThread(acme, 'No debería', 'all')).rejects.toThrow(/permiso/)
    await expect(post(todos, 'hola')).rejects.toThrow(/permiso/)
    await asUser(u.extviewer)
    await expect(post(todos, 'hola')).rejects.toThrow(/permiso/)
    await expect(newThread(acme, 'No debería', 'leads')).rejects.toThrow(/permiso/)
  })

  it('visibilidad: responsable ve todo; técnico solo lo "para todos"; lector igual; el personal ve todo', async () => {
    await asUser(u.pedro)
    expect(await visibleThreads()).toEqual(expect.arrayContaining([leads, todos]))
    await asUser(u.tecnico)
    const t = await visibleThreads()
    expect(t).toContain(todos)
    expect(t).not.toContain(leads)
    await asUser(u.extviewer)
    expect(await visibleThreads()).toEqual([todos])
    await asUser(u.viewer)
    expect(await visibleThreads()).toEqual(expect.arrayContaining([leads, todos]))
  })

  it('un técnico no puede leer ni escribir en un hilo que no ve', async () => {
    await asUser(u.tecnico)
    expect((await db.query(`SELECT 1 FROM public.messages WHERE thread_id = $1`, [leads])).rows).toHaveLength(0)
    await expect(post(leads, 'me cuelo')).rejects.toThrow(/no disponible/)
    await expect(db.query(`SELECT public.mark_thread_read($1)`, [leads])).rejects.toThrow(/no disponible/)
  })

  it('otras empresas externas y otros tenants no ven nada', async () => {
    await asUser(u.otro)
    expect(await visibleThreads()).toEqual([])
    await asUser(u.beto)
    expect(await visibleThreads()).toEqual([])
    await expect(post(todos, 'x')).rejects.toThrow(/no disponible/)
    await expect(newThread(acme, 'x', 'all')).rejects.toThrow(/permiso/)
    await asUser(null)
    await expect(db.query(`SELECT * FROM public.messages`)).rejects.toThrow(/permission denied/)
  })

  it('un técnico puede abrir un hilo, pero solo para responsables; él lo ve y sus colegas no', async () => {
    await asUser(u.tecnico)
    delTecnico = await newThread(acme, 'Duda sobre mi acceso', 'all', 'No me deja entrar')
    const a = (await db.query<{ audience: string }>(`SELECT audience FROM public.threads WHERE id = $1`, [delTecnico])).rows[0]
    expect(a.audience).toBe('leads')
    expect(await visibleThreads()).toContain(delTecnico)
    await asUser(u.tecnico2)
    expect(await visibleThreads()).not.toContain(delTecnico)
    await asUser(u.pedro)
    expect(await visibleThreads()).toContain(delTecnico)
  })

  it('se pueden responder entre ambos lados y los mensajes son inalterables', async () => {
    await asUser(u.ana)
    await post(delTecnico, 'Ya revisamos tu caso')
    await asUser(u.tecnico)
    const msgs = await db.query<{ sender_side: string }>(`SELECT sender_side FROM public.messages WHERE thread_id = $1 ORDER BY created_at`, [delTecnico])
    expect(msgs.rows.map((m) => m.sender_side)).toEqual(['external', 'staff'])
    await expect(db.query(`UPDATE public.messages SET body = 'editado'`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`DELETE FROM public.messages`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`INSERT INTO public.messages (thread_id, tenant_id, sender_name, sender_side, body) VALUES ($1, $2, 'x', 'staff', 'falso')`, [todos, tA])).rejects.toThrow(/permission denied/)
  })

  it('valida longitud del mensaje y del asunto', async () => {
    await asUser(u.ana)
    await expect(post(todos, '   ')).rejects.toThrow(/mensaje debe tener/)
    await expect(post(todos, 'x'.repeat(4001))).rejects.toThrow(/mensaje debe tener/)
    await expect(newThread(acme, 'a', 'all')).rejects.toThrow(/asunto/)
    await expect(newThread(acme, 'Asunto válido', 'todos')).rejects.toThrow(/Audiencia/)
  })

  it('cerrar un hilo impide responder; solo el personal puede cerrarlo', async () => {
    await asUser(u.pedro)
    await expect(db.query(`SELECT public.set_thread_closed($1, true)`, [todos])).rejects.toThrow(/Sin permiso/)
    await asUser(u.coord)
    await db.query(`SELECT public.set_thread_closed($1, true)`, [todos])
    await asUser(u.pedro)
    await expect(post(todos, 'tarde')).rejects.toThrow(/cerrada/)
    await asUser(u.coord)
    await db.query(`SELECT public.set_thread_closed($1, false)`, [todos])
    await asUser(u.pedro)
    await post(todos, 'ahora sí')
  })

  it('un hilo no se puede abrir en una empresa externa suspendida', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_companies SET status = 'suspended' WHERE id = $1`, [globex])
    await asUser(u.ana)
    await expect(newThread(globex, 'Hola', 'leads')).rejects.toThrow(/no disponible/)
    await asSuperuser()
    await db.query(`UPDATE public.external_companies SET status = 'active' WHERE id = $1`, [globex])
  })
})

describe('mensajes sin leer y notificaciones', () => {
  it('el receptor tiene notificación y conteo sin leer; el autor no', async () => {
    await asSuperuser()
    await db.query(`DELETE FROM public.notifications`)
    await db.query(`DELETE FROM public.thread_reads`)
    await asUser(u.ana)
    const t = await newThread(acme, 'Prueba de lectura', 'leads', 'Primer mensaje')
    await post(t, 'Segundo mensaje')
    await asUser(u.pedro)
    const unread = await db.query<{ thread_id: string; unread: number }>(`SELECT * FROM public.thread_unread_counts()`)
    expect(unread.rows.find((r) => r.thread_id === t)?.unread).toBe(2)
    expect((await notes('message')).length).toBe(1) // una sola sin leer por conversación
    await asUser(u.ana)
    expect((await db.query(`SELECT * FROM public.thread_unread_counts() WHERE thread_id = $1`, [t])).rows).toHaveLength(0)
    expect((await notes('message')).length).toBe(0)
  })

  it('al abrir la conversación se marca leída y se apaga el aviso', async () => {
    await asUser(u.pedro)
    const t = (await db.query<{ id: string }>(`SELECT id FROM public.threads WHERE subject = 'Prueba de lectura'`)).rows[0].id
    await db.query(`SELECT public.mark_thread_read($1)`, [t])
    expect((await db.query(`SELECT * FROM public.thread_unread_counts() WHERE thread_id = $1`, [t])).rows).toHaveLength(0)
    expect((await notes('message'))[0].read_at).not.toBeNull()
    await asUser(u.ana)
    await post(t, 'Otra vez')
    await asUser(u.pedro)
    expect((await notes('message')).filter((n) => n.read_at === null).length).toBe(1)
  })

  it('cada persona ve solo sus notificaciones y solo puede marcarlas leídas', async () => {
    await asUser(u.pedro)
    expect((await notes()).length).toBeGreaterThan(0)
    await asUser(u.tecnico)
    expect((await notes('message')).length).toBe(0)
    await asUser(u.pedro)
    await expect(db.query(`UPDATE public.notifications SET title = 'hackeado'`)).rejects.toThrow(/permission denied/)
    await expect(db.query(`UPDATE public.notifications SET user_id = $1`, [u.tecnico])).rejects.toThrow(/permission denied/)
    await expect(db.query(`INSERT INTO public.notifications (tenant_id, user_id, kind, title, target) VALUES ($1, $2, 'message', 'x', 'messages')`, [tA, u.pedro])).rejects.toThrow(/permission denied/)
    await expect(db.query(`SELECT public.notify($1, $2, 'message', 'x', 'y', 'messages', NULL)`, [tA, u.pedro])).rejects.toThrow(/permission denied/)
    const upd = await db.query(`UPDATE public.notifications SET read_at = now() WHERE read_at IS NULL`)
    expect(upd.affectedRows).toBeGreaterThan(0)
  })

  it('quien desactiva el correo queda en estado "skipped"', async () => {
    await asUser(u.pedro)
    await db.query(`INSERT INTO public.notification_preferences (user_id, email_enabled) VALUES ($1, false)`, [u.pedro])
    await asUser(u.ana)
    const t = await newThread(acme, 'Sin correo', 'leads')
    await asSuperuser()
    const r = await db.query<{ user_id: string; email_state: string }>(`SELECT user_id, email_state FROM public.notifications WHERE entity_id = $1`, [t])
    const byUser = new Map(r.rows.map((x) => [x.user_id, x.email_state]))
    expect(byUser.get(u.pedro)).toBe('skipped') // desactivó el correo
    expect(byUser.get(u.coord)).toBe('pending') // sigue con correo
    await asUser(u.tecnico)
    await expect(db.query(`UPDATE public.notification_preferences SET email_enabled = false WHERE user_id = $1`, [u.pedro])).resolves.toMatchObject({ affectedRows: 0 })
  })
})

describe('comunicados con acuse', () => {
  let general: string
  let soloGlobex: string

  const publish = (tenant: string, title: string, severity = 'info', ack = true, due: string | null = null, companies: string[] | null = null) =>
    db.query<{ id: string }>(`SELECT public.publish_announcement($1, $2, 'Cuerpo del comunicado', $3, $4, $5, $6) AS id`, [tenant, title, severity, ack, due, companies])

  it('solo el personal con rol de gestión publica', async () => {
    await asUser(u.viewer)
    await expect(publish(tA, 'No puedo')).rejects.toThrow(/personal/)
    await asUser(u.pedro)
    await expect(publish(tA, 'No puedo')).rejects.toThrow(/personal/)
    await asUser(u.beto)
    await expect(publish(tA, 'Otro tenant')).rejects.toThrow(/personal/)
  })

  it('valida datos y empresas destino', async () => {
    await asUser(u.ana)
    await expect(publish(tA, 'ab')).rejects.toThrow(/título/)
    await expect(publish(tA, 'Válido', 'critico')).rejects.toThrow(/Importancia/)
    await expect(publish(tA, 'Válido', 'info', true, day(-1))).rejects.toThrow(/fecha límite/)
    await expect(publish(tA, 'Ajena', 'info', true, null, [acmeB])).rejects.toThrow(/no pertenece/)
  })

  it('un comunicado general llega a todos; uno dirigido solo a su empresa', async () => {
    await asSuperuser()
    await db.query(`DELETE FROM public.notifications`)
    await asUser(u.coord)
    general = (await publish(tA, 'Simulacro de evacuación', 'safety', true, day(5))).rows[0].id
    soloGlobex = (await publish(tA, 'Solo para Globex', 'important', true, null, [globex])).rows[0].id

    await asUser(u.pedro)
    expect((await db.query<{ id: string }>(`SELECT id FROM public.announcements`)).rows.map((r) => r.id)).toEqual([general])
    await asUser(u.extviewer)
    expect((await db.query<{ id: string }>(`SELECT id FROM public.announcements`)).rows.map((r) => r.id)).toEqual([general]) // el lector lo ve
    await asUser(u.otro)
    expect((await db.query<{ id: string }>(`SELECT id FROM public.announcements`)).rows.map((r) => r.id).sort()).toEqual([general, soloGlobex].sort())
    await asUser(u.beto)
    expect((await db.query(`SELECT 1 FROM public.announcements`)).rows).toHaveLength(0)
    await asUser(u.viewer)
    expect((await db.query(`SELECT 1 FROM public.announcements`)).rows).toHaveLength(2)
  })

  it('las notificaciones llegan solo a quien corresponde, con prefijo de seguridad', async () => {
    await asUser(u.tecnico)
    const n = await notes('announcement')
    expect(n).toHaveLength(1)
    expect(n[0].title).toBe('Seguridad: Simulacro de evacuación')
    await asUser(u.otro)
    expect(await notes('announcement')).toHaveLength(2)
    await asUser(u.beto)
    expect(await notes('announcement')).toHaveLength(0)
  })

  it('firmar: lo hacen responsables y técnicos; los lectores y ajenos no', async () => {
    await asUser(u.tecnico)
    await db.query(`SELECT public.acknowledge_announcement($1)`, [general])
    await db.query(`SELECT public.acknowledge_announcement($1)`, [general]) // idempotente
    expect((await notes('announcement'))[0].read_at).not.toBeNull()
    await asUser(u.extviewer)
    await expect(db.query(`SELECT public.acknowledge_announcement($1)`, [general])).rejects.toThrow(/no requiere/)
    await asUser(u.pedro)
    await expect(db.query(`SELECT public.acknowledge_announcement($1)`, [soloGlobex])).rejects.toThrow(/no requiere/)
    await asUser(u.ana)
    await expect(db.query(`SELECT public.acknowledge_announcement($1)`, [general])).rejects.toThrow(/no requiere/)
  })

  it('no se puede firmar en nombre de otra persona ni insertar acuses directamente', async () => {
    await asUser(u.tecnico2)
    await expect(db.query(`INSERT INTO public.announcement_acks (announcement_id, user_id, tenant_id) VALUES ($1, $2, $3)`, [general, u.pedro, tA])).rejects.toThrow(/permission denied/)
  })

  it('el personal ve quién firmó y quién falta; un técnico solo su propio acuse', async () => {
    await asUser(u.coord)
    const rows = await db.query<{ announcement_id: string; user_id: string; acknowledged_at: string | null }>(`SELECT * FROM public.announcement_ack_rows($1)`, [tA])
    const g = rows.rows.filter((r) => r.announcement_id === general)
    expect(g.map((r) => r.user_id).sort()).toEqual([u.pedro, u.tecnico, u.tecnico2, u.otro].sort()) // sin el lector externo
    expect(g.find((r) => r.user_id === u.tecnico)?.acknowledged_at).not.toBeNull()
    expect(g.find((r) => r.user_id === u.pedro)?.acknowledged_at).toBeNull()
    await asUser(u.tecnico2)
    expect((await db.query(`SELECT 1 FROM public.announcement_acks`)).rows).toHaveLength(0) // no ve el acuse del colega
    await asUser(u.tecnico)
    expect((await db.query(`SELECT 1 FROM public.announcement_acks`)).rows).toHaveLength(1)
    await asUser(u.beto)
    expect((await db.query(`SELECT 1 FROM public.announcement_ack_rows($1)`, [tA])).rows).toHaveLength(0)
  })

  it('archivar lo oculta a los externos pero el personal lo conserva', async () => {
    await asUser(u.pedro)
    await expect(db.query(`SELECT public.archive_announcement($1)`, [general])).rejects.toThrow(/Sin permiso/)
    await asUser(u.coord)
    await db.query(`SELECT public.archive_announcement($1)`, [general])
    await asUser(u.pedro)
    expect((await db.query(`SELECT 1 FROM public.announcements WHERE id = $1`, [general])).rows).toHaveLength(0)
    await asUser(u.coord)
    expect((await db.query(`SELECT 1 FROM public.announcements WHERE id = $1`, [general])).rows).toHaveLength(1)
    await asUser(u.tecnico2)
    await expect(db.query(`SELECT public.acknowledge_announcement($1)`, [general])).rejects.toThrow(/no requiere/)
  })

  it('un externo deshabilitado deja de ver comunicados', async () => {
    await asSuperuser()
    await db.query(`UPDATE public.external_members SET status = 'disabled' WHERE user_id = $1`, [u.otro])
    await asUser(u.otro)
    expect((await db.query(`SELECT 1 FROM public.announcements`)).rows).toHaveLength(0)
    await asSuperuser()
    await db.query(`UPDATE public.external_members SET status = 'active' WHERE user_id = $1`, [u.otro])
  })
})

describe('notificaciones de documentos', () => {
  it('rechazar un documento avisa a quien lo subió; las alertas avisan a responsables y personal', async () => {
    await asSuperuser()
    await db.query(`DELETE FROM public.notifications`)
    await asUser(u.ana)
    const type = (await db.query<{ id: string }>(`INSERT INTO public.document_types (tenant_id, name, scope, requires_expiry) VALUES ($1, 'Seguro RC', 'company', true) RETURNING id`, [tA])).rows[0].id
    const path = `${tA}/${acme}/archivo-${Date.now()}.pdf`
    await asUser(u.pedro)
    await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('documents', $1, $2)`, [path, u.pedro])
    const doc = (await db.query<{ id: string }>(`SELECT public.submit_document($1, NULL, $2, $3, 'seguro.pdf', 'application/pdf', 1000, NULL, $4) AS id`, [acme, type, path, day(200)])).rows[0].id
    await asUser(u.coord)
    await db.query(`SELECT public.review_document($1, 'rejected', 'Ilegible')`, [doc])
    await asUser(u.pedro)
    const n = await notes('document_review')
    expect(n).toHaveLength(1)
    expect(n[0].title).toBe('Documento rechazado: Seguro RC')
    await asUser(u.coord)
    expect(await notes('document_review')).toHaveLength(0) // quien revisa no se notifica a sí mismo

    // Nuevo documento aprobado por el personal que vence pronto → alertas.
    const path2 = `${tA}/${acme}/archivo2-${Date.now()}.pdf`
    await asUser(u.ana)
    await db.query(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('documents', $1, $2)`, [path2, u.ana])
    await db.query(`SELECT public.submit_document($1, NULL, $2, $3, 'seguro2.pdf', 'application/pdf', 1000, NULL, $4)`, [acme, type, path2, day(5)])
    await asSuperuser()
    await db.query(`DELETE FROM public.notifications`)
    await db.exec(`SET ROLE service_role`)
    const created = (await db.query<{ n: number }>(`SELECT public.generate_document_alerts() AS n`)).rows[0].n
    const again = (await db.query<{ n: number }>(`SELECT public.generate_document_alerts() AS n`)).rows[0].n
    await db.exec(`RESET ROLE`)
    expect(created).toBe(1)
    expect(again).toBe(0)
    const who = await db.query<{ user_id: string; title: string }>(`SELECT user_id, title FROM public.notifications WHERE kind = 'document_alert'`)
    expect(who.rows.map((r) => r.user_id).sort()).toEqual([u.ana, u.coord, u.pedro].sort())
    expect(who.rows[0].title).toBe('Documento por vencer: Seguro RC')
    const alert = await db.query<{ notified_at: string | null }>(`SELECT notified_at FROM public.document_alerts`)
    expect(alert.rows[0].notified_at).not.toBeNull()
  })
})
