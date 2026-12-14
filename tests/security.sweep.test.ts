import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

/**
 * Barrido dinámico entre empresas: se siembra una empresa "víctima" con datos de todos los módulos y se
 * llama CADA función pública ejecutable por `authenticated` como alguien de OTRA empresa (y como alguien
 * sin ninguna membresía), usando los identificadores reales de la víctima. Nada de la víctima debe volver
 * en la respuesta ni cambiar en la base.
 */
const MARK = 'SECRETO-VICTIMA'
let db: PGlite
let tV = '', tE = ''
const u = {} as Record<'vic' | 'vicExt' | 'eve' | 'eveExt' | 'nadie', string>
let pool: string[] = []
let fns: { n: string; names: string[]; types: string[] }[] = []

const q = async <T = any>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows
const as = (w: keyof typeof u | null) => asUser(db, w ? u[w] : null)
const d = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10)

async function victimFingerprint(): Promise<string> {
  await asSuperuser(db)
  const tabs = await q<{ table_name: string }>(`SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='tenant_id' AND table_name NOT IN ('audit_logs','notifications') ORDER BY 1`)
  const parts: string[] = []
  for (const t of tabs) parts.push(`${t.table_name}:` + JSON.stringify((await q(`SELECT to_jsonb(x) j FROM public.${t.table_name} x WHERE tenant_id = $1 ORDER BY 1`, [tV])).map((r: any) => r.j)))
  return parts.join('\n')
}

function argsFor(fn: (typeof fns)[number], other: string): unknown[] {
  return fn.names.map((nm, i) => {
    const t = fn.types[i]
    if (t === 'uuid') return /tenant/.test(nm) ? tV : other
    if (t === 'uuid[]') return [other]
    if (t === 'text') return /type/.test(nm) ? 'contract' : /path|name/.test(nm) ? `${tV}/contract/${other}/x.pdf` : null
    return null
  })
}
const call = async (fn: (typeof fns)[number], args: unknown[]) => {
  if (args.length !== fn.types.length) throw new Error(`argumentos mal armados para ${fn.n}`)
  const ph = fn.types.map((t, i) => `$${i + 1}::${t}`).join(',')
  return (await db.query<any>(`SELECT * FROM public.${fn.n}(${ph})`, args)).rows
}

beforeAll(async () => {
  db = await createDb()
  for (const n of ['vic', 'vicExt', 'eve', 'eveExt', 'nadie'] as const) u[n] = await createUser(db, n)
  await as('vic'); tV = (await q<{ id: string }>(`SELECT public.create_tenant('Victima SA', 'victima') AS id`))[0].id
  await as('eve'); tE = (await q<{ id: string }>(`SELECT public.create_tenant('Eve SA', 'eve-sa') AS id`))[0].id
  await asSuperuser(db)
  const co = async (t: string, name: string) => (await q<{ id: string }>(`INSERT INTO public.external_companies (tenant_id, name) VALUES ($1,$2) RETURNING id`, [t, name]))[0].id
  const cV = await co(tV, `Prov ${MARK}`); const cE = await co(tE, 'Prov Eve')
  const mem = async (t: string, c: string, user: string, role: string) => (await q<{ id: string }>(`INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role) VALUES ($1,$2,$3,$4) RETURNING id`, [t, c, user, role]))[0].id
  const mV = await mem(tV, cV, u.vicExt, 'ext_admin'); await mem(tE, cE, u.eveExt, 'ext_technician')
  // Datos de la víctima a través de las funciones reales
  await as('vic')
  const wr = (await q<{ id: string }>(`SELECT public.create_work_request($1,$2,$3,'Planta','normal',$4::date,ARRAY['paso 1'],'') AS id`, [cV, `Trabajo ${MARK}`, `desc ${MARK}`, d(10)]))[0].id
  const ct = (await q<{ id: string }>(`SELECT public.create_contract($1,$2,'C-1',$3,$4::date,$5::date,1000,'MXN',$6) AS id`, [tV, cV, `Contrato ${MARK}`, d(-5), d(300), `nota ${MARK}`]))[0].id
  await q(`SELECT public.create_purchase_order($1,$2,$3,'OC-1',$4,500,'MXN',$5::date)`, [tV, cV, ct, `OC ${MARK}`, d(-1)])
  await q(`SELECT public.report_incident($1,$2,$3,'injury','high',$4,$5,'Planta',now())`, [tV, cV, wr, `Incidente ${MARK}`, `detalle ${MARK}`])
  await q(`SELECT public.publish_announcement($1,$2,$3,'info',true,NULL,NULL)`, [tV, `Aviso ${MARK}`, `cuerpo ${MARK}`])
  const th = (await q<{ id: string }>(`SELECT public.create_thread($1,$2,'leads',$3) AS id`, [cV, `Hilo ${MARK}`, `mensaje ${MARK}`]))[0].id
  await q(`SELECT public.post_message($1,$2)`, [th, `otro ${MARK}`])
  await q(`SELECT public.save_safety_course($1,NULL,$2,'d','material',12,70,true,true,$3::jsonb)`, [tV, `Curso ${MARK}`, JSON.stringify([{ question: 'Pregunta de prueba', options: ['a', 'b'], correct: 0 }])])
  await q(`SELECT public.create_shift($1,$2::timestamp,$3::timestamp,NULL,'Planta',$4)`, [mV, `${d(2)} 08:00`, `${d(2)} 16:00`, `turno ${MARK}`])
  await q(`SELECT public.create_invitation($1,'external','ext_technician',$2,$3)`, [tV, 'invitado@victima.test', cV])
  await as('vicExt')
  await q(`SELECT public.add_availability_block($1,$2::date,$3::date,'vacation',$4)`, [mV, d(20), d(25), `vacaciones ${MARK}`])
  await q(`SELECT public.submit_quote($1,$2,$3,$4,$5,100,'MXN',$6::date)`, [tV, cV, wr, `Cotizacion ${MARK}`, `d ${MARK}`, d(30)])
  await q(`SELECT public.submit_invoice($1,$2,NULL,NULL,'F-1',100,'MXN',$3::date,$4::date,$5)`, [tV, cV, d(-1), d(30), `factura ${MARK}`])
  await asSuperuser(db)
  await q(`INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title) VALUES ($1,'q1','F1',$2)`, [tV, `OT ${MARK}`])
  // Pool de identificadores de la víctima, tomado de TODAS las tablas con tenant_id
  const tabs = await q<{ table_name: string }>(`SELECT c.table_name FROM information_schema.columns c WHERE c.table_schema='public' AND c.column_name='tenant_id' AND EXISTS (SELECT 1 FROM information_schema.columns k WHERE k.table_schema='public' AND k.table_name=c.table_name AND k.column_name='id' AND k.data_type='uuid')`)
  const ids = new Set<string>([tV, cV, mV, u.vic, u.vicExt])
  for (const t of tabs) for (const r of await q<{ id: string }>(`SELECT id FROM public.${t.table_name} WHERE tenant_id = $1`, [tV])) ids.add(r.id)
  pool = [...ids]
  fns = (await q<any>(`
    SELECT p.proname n, (coalesce(p.proargnames, '{}'::text[]))[1:p.pronargs] names,
           (SELECT coalesce(array_agg(format_type(t, NULL) ORDER BY o), '{}') FROM unnest(p.proargtypes::oid[]) WITH ORDINALITY x(t, o)) types
      FROM pg_proc p JOIN pg_namespace ns ON ns.oid = p.pronamespace
     WHERE ns.nspname='public' AND p.prosecdef AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
       AND pg_get_function_result(p.oid) <> 'trigger' AND p.proname NOT IN ('enforce_mfa', 'create_tenant', 'handle_new_user')`)).map((r: any) => ({ n: r.n, names: r.names, types: r.types }))
})
afterAll(async () => { await db.close() })

describe('barrido entre empresas', () => {
  it('la siembra es real: la víctima tiene datos en muchas tablas y hay muchas funciones que probar', async () => {
    expect(pool.length).toBeGreaterThan(25)
    expect(fns.length).toBeGreaterThan(80)
    // control positivo: el dueño de la víctima SÍ ve sus datos (si no, el barrido no probaría nada)
    await as('vic')
    expect(JSON.stringify(await call(fns.find((f) => f.n === 'list_contracts')!, [tV]))).toContain(MARK)
    expect(JSON.stringify(await call(fns.find((f) => f.n === 'list_incidents')!, [tV, null]))).toContain(MARK)
    expect(JSON.stringify(await call(fns.find((f) => f.n === 'list_quotes')!, [tV, null]))).toContain(MARK)
  })

  for (const who of ['eve', 'eveExt', 'nadie'] as const) {
    it(`${who}: ninguna función devuelve ni cambia datos de la víctima`, async () => {
      const before = await victimFingerprint()
      const leaks: string[] = []
      let ok = 0
      for (const fn of fns) {
        const others = fn.types.includes('uuid') || fn.types.includes('uuid[]') ? pool : [tV]
        for (const other of others) {
          await as(who)
          let rows: unknown[]
          const args = argsFor(fn, other)
          if (args.length !== fn.types.length) throw new Error(`argumentos mal armados para ${fn.n}`)
          try { rows = await call(fn, args) } catch { continue }
          ok++
          const s = JSON.stringify(rows)
          if (s.includes(MARK) || pool.some((id) => s.includes(id))) leaks.push(`${fn.n}(${other}) -> ${s.slice(0, 160)}`)
        }
      }
      expect(ok).toBeGreaterThan(0)
      expect(leaks).toEqual([])
      expect(await victimFingerprint()).toBe(before)
    }, 240_000)
  }
})
