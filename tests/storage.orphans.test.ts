import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

let db: PGlite
let uid = '', tid = '', cid = ''
const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const obj = (bucket: string, name: string, ageDays: number) =>
  q(`INSERT INTO storage.objects (bucket_id, name, created_at) VALUES ($1,$2, now() - ($3 || ' days')::interval)`, [bucket, name, String(ageDays)])
const orphans = async (age = '3 days') => (await q<{ bucket_id: string; name: string }>(`SELECT * FROM public.orphan_storage_objects($1::interval, 200) ORDER BY 1,2`, [age])).map((r) => `${r.bucket_id}:${r.name}`)

beforeAll(async () => {
  db = await createDb()
  uid = await createUser(db, 'ana')
  await asUser(db, uid)
  tid = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa', 'empresa') AS id`))[0].id
  await asSuperuser(db)
  cid = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tid]))[0].id
})
afterAll(async () => { await db.close() })

describe('archivos huérfanos del almacenamiento', () => {
  it('lista solo archivos viejos sin registro, en cada cubeta', async () => {
    await asSuperuser(db)
    for (const [b, n] of [['documents', 'd-huerfano'], ['evidence', 'e-huerfano'], ['attachments', 'a-huerfano'], ['avatars', 'v-huerfano']]) await obj(b, n, 10)
    await obj('documents', 'd-reciente', 0) // subida en curso: no se toca
    await obj('documents', 'd-dos-dias', 2) // menos de 3 días
    await obj('attachments', 'a-limite', 4)
    expect(await orphans()).toEqual(['attachments:a-huerfano', 'attachments:a-limite', 'avatars:v-huerfano', 'documents:d-huerfano', 'evidence:e-huerfano'])
  })
  it('no lista archivos que tienen registro (documento, evidencia, adjunto o foto de perfil)', async () => {
    await asSuperuser(db)
    const dt = (await q<{ id: string }>(`SELECT id FROM public.document_types LIMIT 1`))[0]?.id
      ?? (await q<{ id: string }>(`INSERT INTO public.document_types (tenant_id, name, scope) VALUES ($1,'Tipo','company') RETURNING id`, [tid]))[0].id
    await obj('documents', 'd-ok', 10); await obj('evidence', 'e-ok', 10); await obj('attachments', 'a-ok', 10); await obj('avatars', 'v-ok', 10)
    await q(`INSERT INTO public.external_documents (tenant_id, external_company_id, document_type_id, file_path, file_name, mime_type, size_bytes, uploaded_by) VALUES ($1,$2,$3,'d-ok','d.pdf','application/pdf',10,$4)`, [tid, cid, dt, uid])
    const wr = (await q<{ id: string }>(`INSERT INTO public.work_requests (tenant_id, external_company_id, title) VALUES ($1,$2,'Trabajo de prueba') RETURNING id`, [tid, cid]))[0].id
    await q(`INSERT INTO public.work_evidence (request_id, tenant_id, file_path, file_name, mime_type, size_bytes, uploaded_by) VALUES ($1,$2,'e-ok','e.jpg','image/jpeg',10,$3)`, [wr, tid, uid])
    await q(`INSERT INTO public.attachments (tenant_id, entity_type, entity_id, file_path, file_name, mime_type, size_bytes, uploaded_by) VALUES ($1,'contract',$2,'a-ok','a.pdf','application/pdf',10,$3)`, [tid, crypto.randomUUID(), uid])
    await q(`UPDATE public.profiles SET avatar_path = 'v-ok' WHERE id = $1`, [uid])
    const list = await orphans()
    for (const ok of ['d-ok', 'e-ok', 'a-ok', 'v-ok']) expect(list.join('|')).not.toContain(ok)
    expect(list).toContain('documents:d-huerfano')
  })
  it('aunque se pida 0 días, nunca toca archivos de menos de un día', async () => {
    expect(await orphans('0 days')).not.toContain('documents:d-reciente')
  })
  it('respeta el límite pedido', async () => {
    const r = await q(`SELECT * FROM public.orphan_storage_objects('3 days', 1)`)
    expect(r).toHaveLength(1)
  })
  it('solo la clave de servicio puede llamarla: ni usuarios ni anónimos', async () => {
    await asUser(db, uid)
    await expect(q(`SELECT * FROM public.orphan_storage_objects()`)).rejects.toThrow(/permission denied/)
    await asUser(db, null)
    await expect(q(`SELECT * FROM public.orphan_storage_objects()`)).rejects.toThrow(/permission denied/)
    await asSuperuser(db)
    await db.exec('SET ROLE service_role')
    expect((await q(`SELECT * FROM public.orphan_storage_objects()`)).length).toBeGreaterThan(0)
    await db.exec('RESET ROLE')
  })
})
