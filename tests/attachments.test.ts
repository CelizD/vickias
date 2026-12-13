import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

type Who = 'ana' | 'coord' | 'viewer' | 'pedro' | 'tecnico' | 'extviewer' | 'otroLead' | 'otro'
let db: PGlite
const u = {} as Record<Who, string>
let tA: string, tB: string, acme: string, otroProv: string, beta: string
let contract: string, po: string, quote: string, invoice: string, incident: string, closedIncident: string, otroQuote: string, betaContract: string

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: Who | null) => asUser(db, w ? u[w] : null)
const uid = () => crypto.randomUUID()
const pathOf = (t: string, type: string, id: string, file = `${uid()}-a.pdf`) => `${t}/${type}/${id}/${file}`
/** Sube el objeto (política de Storage) como `who`. */
const put = async (who: Who, path: string) => { await as(who); await q(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('attachments', $1, $2)`, [path, u[who]]) }
const add = async (who: Who, type: string, id: string, o: Partial<{ file: string; mime: string; size: number; path: string; tenant: string }> = {}) => {
  const path = o.path ?? pathOf(o.tenant ?? tA, type, id, o.file)
  await put(who, path)
  await as(who)
  return (await q<{ id: string }>(`SELECT public.add_attachment($1,$2,$3,$4,$5,$6) AS id`, [type, id, path, 'factura.pdf', o.mime ?? 'application/pdf', o.size ?? 1000]))[0].id
}
const list = async (who: Who, type: string, id: string) => { await as(who); return q<{ id: string; can_remove: boolean; file_name: string }>(`SELECT * FROM public.list_attachments($1,$2)`, [type, id]) }
const wipe = async () => { await asSuperuser(db); await q(`DELETE FROM public.attachments`); await q(`DELETE FROM storage.objects`) }

beforeAll(async () => {
  db = await createDb()
  for (const n of ['ana', 'coord', 'viewer', 'pedro', 'tecnico', 'extviewer', 'otroLead', 'otro'] as const) u[n] = await createUser(db, n)
  await as('ana')
  tA = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa A', 'empresa-a') AS id`))[0].id
  await as('otro')
  tB = (await q<{ id: string }>(`SELECT public.create_tenant('Empresa B', 'empresa-b') AS id`))[0].id
  await asSuperuser(db)
  await db.query(`INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES ($1,$2,'coordinator'), ($1,$3,'viewer')`, [tA, u.coord, u.viewer])
  acme = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Acme') RETURNING id`, [tA]))[0].id
  otroProv = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Otro prov') RETURNING id`, [tA]))[0].id
  beta = (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,'Beta') RETURNING id`, [tB]))[0].id
  const mem = (c: string, user: string, role: string) => q(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,$4)`, [tA, c, user, role])
  await mem(acme, u.pedro, 'ext_admin'); await mem(acme, u.tecnico, 'ext_technician'); await mem(acme, u.extviewer, 'ext_viewer'); await mem(otroProv, u.otroLead, 'ext_admin')
  contract = (await q<{ id: string }>(`INSERT INTO public.contracts (tenant_id, external_company_id, title, start_date, end_date) VALUES ($1,$2,'Contrato',current_date,current_date+30) RETURNING id`, [tA, acme]))[0].id
  betaContract = (await q<{ id: string }>(`INSERT INTO public.contracts (tenant_id, external_company_id, title, start_date, end_date) VALUES ($1,$2,'Contrato B',current_date,current_date+30) RETURNING id`, [tB, beta]))[0].id
  po = (await q<{ id: string }>(`INSERT INTO public.purchase_orders (tenant_id, external_company_id, number, amount) VALUES ($1,$2,'OC-1',500) RETURNING id`, [tA, acme]))[0].id
  quote = (await q<{ id: string }>(`INSERT INTO public.quotes (tenant_id, external_company_id, title, amount) VALUES ($1,$2,'Cotización',100) RETURNING id`, [tA, acme]))[0].id
  otroQuote = (await q<{ id: string }>(`INSERT INTO public.quotes (tenant_id, external_company_id, title, amount) VALUES ($1,$2,'Cotización otro',100) RETURNING id`, [tA, otroProv]))[0].id
  invoice = (await q<{ id: string }>(`INSERT INTO public.invoices (tenant_id, external_company_id, number, amount, issued_on) VALUES ($1,$2,'F-1',100,current_date) RETURNING id`, [tA, acme]))[0].id
  incident = (await q<{ id: string }>(`INSERT INTO public.incidents (tenant_id, external_company_id, reported_by, kind, severity, title, occurred_at) VALUES ($1,$2,$3,'near_miss','low','Caída de herramienta',now()) RETURNING id`, [tA, acme, u.tecnico]))[0].id
  closedIncident = (await q<{ id: string }>(`INSERT INTO public.incidents (tenant_id, external_company_id, reported_by, kind, severity, title, occurred_at, status) VALUES ($1,$2,$3,'near_miss','low','Cerrado',now(),'closed') RETURNING id`, [tA, acme, u.tecnico]))[0].id
})
afterAll(async () => { await db.close() })

describe('quién puede adjuntar', () => {
  it('el personal (admin y coordinador) adjunta a contratos, órdenes, cotizaciones, facturas e incidentes', async () => {
    for (const who of ['ana', 'coord'] as const) {
      for (const [type, id] of [['contract', contract], ['purchase_order', po], ['quote', quote], ['invoice', invoice], ['incident', incident]] as const) {
        expect(await add(who, type, id)).toBeTruthy()
      }
    }
    await wipe()
  })
  it('el lector del personal no adjunta nada', async () => {
    for (const [type, id] of [['contract', contract], ['quote', quote], ['incident', incident]] as const) {
      await expect(add('viewer', type, id)).rejects.toThrow()
    }
  })
  it('el responsable del proveedor adjunta a su cotización y factura en revisión, no a contratos ni órdenes', async () => {
    expect(await add('pedro', 'quote', quote)).toBeTruthy()
    expect(await add('pedro', 'invoice', invoice)).toBeTruthy()
    await expect(add('pedro', 'contract', contract)).rejects.toThrow()
    await expect(add('pedro', 'purchase_order', po)).rejects.toThrow()
    await wipe()
  })
  it('el responsable ya no adjunta cuando la cotización o factura fue decidida', async () => {
    await asSuperuser(db)
    await q(`UPDATE public.quotes SET status = 'approved' WHERE id = $1`, [quote])
    await q(`UPDATE public.invoices SET status = 'approved' WHERE id = $1`, [invoice])
    await expect(add('pedro', 'quote', quote)).rejects.toThrow()
    await expect(add('pedro', 'invoice', invoice)).rejects.toThrow()
    expect(await add('coord', 'invoice', invoice)).toBeTruthy() // el personal sí
    await asSuperuser(db)
    await q(`UPDATE public.quotes SET status = 'submitted' WHERE id = $1`, [quote])
    await q(`UPDATE public.invoices SET status = 'submitted' WHERE id = $1`, [invoice])
    await wipe()
  })
  it('un responsable de otro proveedor no adjunta a lo ajeno', async () => {
    await expect(add('otroLead', 'quote', quote)).rejects.toThrow()
    await expect(add('otroLead', 'invoice', invoice)).rejects.toThrow()
    expect(await add('otroLead', 'quote', otroQuote)).toBeTruthy()
    await wipe()
  })
  it('un técnico o lector del proveedor no adjunta a cotizaciones ni facturas', async () => {
    for (const who of ['tecnico', 'extviewer'] as const) {
      await expect(add(who, 'quote', quote)).rejects.toThrow()
      await expect(add(who, 'invoice', invoice)).rejects.toThrow()
    }
  })
  it('en incidentes adjunta quien lo reportó y el responsable del proveedor, no el lector; nadie si está cerrado', async () => {
    expect(await add('tecnico', 'incident', incident)).toBeTruthy()
    expect(await add('pedro', 'incident', incident)).toBeTruthy()
    await expect(add('extviewer', 'incident', incident)).rejects.toThrow()
    await expect(add('otroLead', 'incident', incident)).rejects.toThrow()
    await expect(add('coord', 'incident', closedIncident)).rejects.toThrow()
    await expect(add('tecnico', 'incident', closedIncident)).rejects.toThrow()
    await wipe()
  })
  it('no autenticado, otro tenant y registros inexistentes se rechazan', async () => {
    await as(null)
    await expect(q(`SELECT public.add_attachment('contract',$1,'x','a.pdf','application/pdf',10)`, [contract])).rejects.toThrow()
    await expect(add('otro', 'contract', contract)).rejects.toThrow()
    await expect(add('ana', 'contract', betaContract)).rejects.toThrow()
    await expect(add('ana', 'contract', uid(), { tenant: tA })).rejects.toThrow()
  })
})

describe('validaciones del archivo', () => {
  it('rechaza tipos no permitidos, tamaños fuera de rango, rutas ajenas y archivos no subidos', async () => {
    const p = () => pathOf(tA, 'contract', contract)
    for (const mime of ['application/zip', 'text/html', 'image/svg+xml']) await expect(add('ana', 'contract', contract, { mime })).rejects.toThrow()
    for (const size of [0, -1, 10485761]) await expect(add('ana', 'contract', contract, { size })).rejects.toThrow()
    // ruta de otro registro
    const wrong = pathOf(tA, 'contract', po)
    await expect(add('ana', 'contract', contract, { path: wrong })).rejects.toThrow()
    // sin objeto en Storage
    await as('ana')
    await expect(q(`SELECT public.add_attachment('contract',$1,$2,'a.pdf','application/pdf',10)`, [contract, p()])).rejects.toThrow(/no se subió/)
    // nombre vacío
    const path = p(); await put('ana', path); await as('ana')
    await expect(q(`SELECT public.add_attachment('contract',$1,$2,'   ','application/pdf',10)`, [contract, path])).rejects.toThrow()
    await wipe()
  })
  it('acepta XML y PDF, JPG y PNG', async () => {
    for (const mime of ['application/xml', 'text/xml', 'application/pdf', 'image/jpeg', 'image/png']) expect(await add('ana', 'invoice', invoice, { mime })).toBeTruthy()
    await wipe()
  })
  it('admite hasta 10 archivos por registro', async () => {
    for (let i = 0; i < 10; i++) await add('ana', 'contract', contract)
    await expect(add('ana', 'contract', contract)).rejects.toThrow(/hasta 10/)
    expect(await add('ana', 'purchase_order', po)).toBeTruthy() // el límite es por registro
    await wipe()
  })
  it('no permite registrar dos veces el mismo archivo', async () => {
    const path = pathOf(tA, 'contract', contract)
    await add('ana', 'contract', contract, { path })
    await as('ana')
    await expect(q(`SELECT public.add_attachment('contract',$1,$2,'a.pdf','application/pdf',10)`, [contract, path])).rejects.toThrow()
    await wipe()
  })
})

describe('add_attachment por sí sola', () => {
  const raw = async (who: Who, type: string, id: string, path: string, name = 'a.pdf', mime = 'application/pdf', size = 10) => {
    await as(who)
    return q(`SELECT public.add_attachment($1,$2,$3,$4,$5,$6)`, [type, id, path, name, mime, size])
  }
  const seed = async (path: string) => { await asSuperuser(db); await q(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('attachments', $1, $2)`, [path, u.pedro]) }
  it('revisa el permiso al registrar, no solo al subir', async () => {
    const path = pathOf(tA, 'quote', quote)
    await put('pedro', path)
    await asSuperuser(db); await q(`UPDATE public.quotes SET status = 'approved' WHERE id = $1`, [quote])
    await expect(raw('pedro', 'quote', quote, path)).rejects.toThrow(/No puedes adjuntar/)
    await asSuperuser(db); await q(`UPDATE public.quotes SET status = 'submitted' WHERE id = $1`, [quote])
    await wipe()
  })
  it('la ruta debe pertenecer al registro y al tenant indicados', async () => {
    const other = pathOf(tA, 'purchase_order', po)
    await seed(other)
    await expect(raw('ana', 'contract', contract, other)).rejects.toThrow(/Ruta/)
    const foreign = pathOf(tB, 'contract', contract)
    await seed(foreign)
    await expect(raw('ana', 'contract', contract, foreign)).rejects.toThrow(/Ruta/)
    await wipe()
  })
  it('valida tipo, tamaño y nombre con mensajes claros', async () => {
    const path = pathOf(tA, 'contract', contract)
    await seed(path)
    await expect(raw('ana', 'contract', contract, path, 'a.zip', 'application/zip')).rejects.toThrow(/PDF, JPG, PNG o XML/)
    await expect(raw('ana', 'contract', contract, path, 'a.pdf', 'application/pdf', 0)).rejects.toThrow(/10 MB/)
    await expect(raw('ana', 'contract', contract, path, 'a.pdf', 'application/pdf', 10485761)).rejects.toThrow(/10 MB/)
    await expect(raw('ana', 'contract', contract, path, '   ')).rejects.toThrow(/nombre/)
    await wipe()
  })
  it('las funciones no se pueden ejecutar sin sesión', async () => {
    await asSuperuser(db)
    for (const fn of ['add_attachment(text,uuid,text,text,text,integer)', 'list_attachments(text,uuid)', 'remove_attachment(uuid)', 'attachment_entity(text,uuid)', 'can_attach_to_entity(text,uuid)']) {
      expect((await q<{ a: boolean }>(`SELECT has_function_privilege('anon', 'public.${fn}', 'EXECUTE') AS a`))[0].a).toBe(false)
    }
  })
})

describe('Storage: subir', () => {
  it('rechaza rutas mal formadas, otro tenant o sin permiso sobre el registro', async () => {
    const bad = [
      `${tA}/contract/${contract}`, `${tA}/contract/${contract}/a/b.pdf`, `${tA}/otro/${contract}/a.pdf`, `no-uuid/contract/${contract}/a.pdf`,
      `${tA}/contract/${contract}/a b.pdf`, `${tA}/contract/${contract}/../x.pdf`, `${tB}/contract/${contract}/a.pdf`, `${tA}/contract/${uid()}/a.pdf`,
    ]
    for (const path of bad) await expect(put('ana', path)).rejects.toThrow()
    await expect(put('viewer', pathOf(tA, 'contract', contract))).rejects.toThrow()
    await expect(put('pedro', pathOf(tA, 'contract', contract))).rejects.toThrow()
    await expect(put('otro', pathOf(tA, 'contract', contract))).rejects.toThrow()
    await expect(put('otro', pathOf(tB, 'contract', contract))).rejects.toThrow()
    await put('ana', pathOf(tA, 'contract', contract))
    await put('pedro', pathOf(tA, 'quote', quote))
    await wipe()
  })
  it('no se escribe en el bucket de otro tipo', async () => {
    await as('ana')
    await expect(q(`INSERT INTO storage.objects (bucket_id, name, owner_id) VALUES ('otro', $1, $2)`, [pathOf(tA, 'contract', contract), u.ana])).rejects.toThrow()
  })
})

describe('quién ve y descarga', () => {
  it('ve los adjuntos quien ve el registro, y nadie más', async () => {
    const a = await add('coord', 'invoice', invoice)
    const path = (await list('ana', 'invoice', invoice))[0].id === a ? (await q<{ file_path: string }>(`SELECT file_path FROM public.list_attachments('invoice',$1)`, [invoice]))[0].file_path : ''
    for (const who of ['ana', 'coord', 'viewer', 'pedro']) expect((await list(who as Who, 'invoice', invoice)).map((r) => r.id)).toEqual([a])
    for (const who of ['tecnico', 'extviewer', 'otroLead', 'otro'] as const) await expect(list(who, 'invoice', invoice)).rejects.toThrow()
    // archivo en Storage
    const visible = async (who: Who) => { await as(who); return (await q(`SELECT 1 FROM storage.objects WHERE name = $1`, [path])).length }
    expect(await visible('viewer')).toBe(1)
    expect(await visible('pedro')).toBe(1)
    expect(await visible('tecnico')).toBe(0)
    expect(await visible('extviewer')).toBe(0)
    expect(await visible('otroLead')).toBe(0)
    expect(await visible('otro')).toBe(0)
    await wipe()
  })
  it('los adjuntos de un incidente los ve el personal, el responsable del proveedor y quien lo reportó', async () => {
    const a = await add('tecnico', 'incident', incident)
    for (const who of ['ana', 'viewer', 'pedro', 'tecnico'] as const) expect((await list(who, 'incident', incident)).map((r) => r.id)).toEqual([a])
    for (const who of ['extviewer', 'otroLead', 'otro'] as const) await expect(list(who, 'incident', incident)).rejects.toThrow()
    await wipe()
  })
  it('lo de un proveedor no lo ve otro proveedor aunque comparta el tenant', async () => {
    await add('otroLead', 'quote', otroQuote)
    await expect(list('pedro', 'quote', otroQuote)).rejects.toThrow()
    expect((await list('coord', 'quote', otroQuote))).toHaveLength(1)
    await wipe()
  })
  it('no hay acceso directo a la tabla', async () => {
    await add('ana', 'contract', contract)
    for (const who of ['ana', 'pedro', 'otro'] as const) {
      await as(who)
      await expect(q(`SELECT * FROM public.attachments`)).rejects.toThrow()
      await expect(q(`INSERT INTO public.attachments (tenant_id, entity_type, entity_id, file_path, file_name, mime_type, size_bytes) VALUES ($1,'contract',$2,'x','a','application/pdf',1)`, [tA, contract])).rejects.toThrow()
      await expect(q(`DELETE FROM public.attachments`)).rejects.toThrow()
    }
    await as(null)
    await expect(q(`SELECT * FROM public.list_attachments('contract',$1)`, [contract])).rejects.toThrow()
    await wipe()
  })
})

describe('quitar adjuntos', () => {
  it('el personal quita cualquiera; quien lo subió quita el suyo mientras pueda adjuntar', async () => {
    const mine = await add('pedro', 'quote', quote)
    const other = await add('coord', 'quote', quote)
    expect((await list('pedro', 'quote', quote)).map((r) => [r.id === mine, r.can_remove])).toEqual([[true, true], [false, false]])
    await as('pedro')
    await expect(q(`SELECT public.remove_attachment($1)`, [other])).rejects.toThrow()
    await q(`SELECT public.remove_attachment($1)`, [mine])
    await as('coord')
    await q(`SELECT public.remove_attachment($1)`, [other])
    expect(await list('ana', 'quote', quote)).toHaveLength(0)
    await wipe()
  })
  it('quien subió el archivo ya no lo quita cuando el registro fue decidido', async () => {
    const mine = await add('pedro', 'quote', quote)
    await asSuperuser(db); await q(`UPDATE public.quotes SET status = 'approved' WHERE id = $1`, [quote])
    expect((await list('pedro', 'quote', quote))[0].can_remove).toBe(false)
    await as('pedro')
    await expect(q(`SELECT public.remove_attachment($1)`, [mine])).rejects.toThrow()
    expect((await list('ana', 'quote', quote))[0].can_remove).toBe(true)
    await asSuperuser(db); await q(`UPDATE public.quotes SET status = 'submitted' WHERE id = $1`, [quote])
    await wipe()
  })
  it('lector, otro tenant y no autenticado no quitan', async () => {
    const a = await add('ana', 'contract', contract)
    for (const who of ['viewer', 'otro', 'tecnico', 'otroLead'] as const) { await as(who); await expect(q(`SELECT public.remove_attachment($1)`, [a])).rejects.toThrow() }
    await as(null); await expect(q(`SELECT public.remove_attachment($1)`, [a])).rejects.toThrow()
    await as('ana'); await expect(q(`SELECT public.remove_attachment($1)`, [uid()])).rejects.toThrow()
    expect(await list('ana', 'contract', contract)).toHaveLength(1)
    await wipe()
  })
  it('el archivo huérfano lo puede borrar quien lo subió; uno registrado, nadie', async () => {
    const path = pathOf(tA, 'contract', contract)
    const a = await add('ana', 'contract', contract, { path })
    await as('ana')
    await q(`DELETE FROM storage.objects WHERE name = $1`, [path])
    expect((await q(`SELECT 1 FROM storage.objects WHERE name = $1`, [path])).length).toBe(1)
    await q(`SELECT public.remove_attachment($1)`, [a])
    await q(`DELETE FROM storage.objects WHERE name = $1`, [path])
    expect((await q(`SELECT 1 FROM storage.objects WHERE name = $1`, [path])).length).toBe(0)
    await wipe()
  })
})

describe('auditoría y borrado', () => {
  it('registra quién adjuntó y quién quitó', async () => {
    await asSuperuser(db); await q(`DELETE FROM public.audit_logs WHERE action LIKE 'attachment.%'`)
    const a = await add('coord', 'contract', contract, { file: 'x.pdf' })
    await as('ana'); await q(`SELECT public.remove_attachment($1)`, [a])
    await asSuperuser(db)
    const rows = await q<{ action: string; actor_id: string }>(`SELECT action, actor_id FROM public.audit_logs WHERE entity_type = 'contract' AND action LIKE 'attachment.%' ORDER BY created_at, action`)
    expect(rows.map((r) => r.action).sort()).toEqual(['attachment.added', 'attachment.removed'])
    expect(rows.find((r) => r.action === 'attachment.added')?.actor_id).toBe(u.coord)
    expect(rows.find((r) => r.action === 'attachment.removed')?.actor_id).toBe(u.ana)
    await wipe()
  })
})
