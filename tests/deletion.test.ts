import type { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { asSuperuser, asUser, createDb, createUser } from './helpers'

let db: PGlite
let ana: string, beto: string, op: string

const ask = (reason = 'Ya no trabajo aquí') => db.query<{ id: string }>(`SELECT public.request_account_deletion($1) AS id`, [reason])
const mine = async () => (await db.query<{ t: string | null }>(`SELECT public.my_deletion_request() AS t`)).rows[0].t

beforeAll(async () => {
  db = await createDb()
  ana = await createUser(db, 'ana')
  beto = await createUser(db, 'beto')
  op = await createUser(db, 'operador')
  await db.query(`INSERT INTO public.platform_operators (user_id) VALUES ($1)`, [op])
})
afterAll(async () => { await db.close() })

describe('baja de cuenta', () => {
  it('sin solicitud no hay nada pendiente', async () => {
    await asUser(db, ana)
    expect(await mine()).toBeNull()
  })
  it('pide la baja con motivo y queda pendiente', async () => {
    await asUser(db, ana)
    await ask()
    expect(await mine()).not.toBeNull()
  })
  it('es idempotente: pedir dos veces devuelve la misma y no duplica', async () => {
    await asUser(db, ana)
    const a = (await ask()).rows[0].id
    const b = (await ask('otro')).rows[0].id
    expect(b).toBe(a)
    await asSuperuser(db)
    expect((await db.query(`SELECT 1 FROM public.account_deletion_requests WHERE user_id = $1`, [ana])).rows).toHaveLength(1)
  })
  it('límites del motivo: 500 sí, 501 no; sin motivo también vale', async () => {
    await asUser(db, beto)
    await expect(ask('x'.repeat(501))).rejects.toThrow('500')
    await ask('x'.repeat(500))
    await db.query(`SELECT public.cancel_account_deletion()`)
    await ask('')
    await db.query(`SELECT public.cancel_account_deletion()`)
  })
  it('cada quien ve solo lo suyo', async () => {
    await asUser(db, ana)
    await ask()
    await asUser(db, beto)
    expect(await mine()).toBeNull()
    expect((await db.query(`SELECT 1 FROM public.account_deletion_requests WHERE user_id = $1`, [ana])).rows).toHaveLength(0)
    expect((await db.query<{ user_id: string }>(`SELECT DISTINCT user_id FROM public.account_deletion_requests`)).rows).toEqual([{ user_id: beto }])
  })
  it('no se puede escribir directo en la tabla', async () => {
    await asUser(db, beto)
    await expect(db.query(`INSERT INTO public.account_deletion_requests (user_id) VALUES ($1)`, [beto])).rejects.toThrow()
    await expect(db.query(`UPDATE public.account_deletion_requests SET status = 'cancelled'`)).rejects.toThrow()
    await expect(db.query(`DELETE FROM public.account_deletion_requests`)).rejects.toThrow()
  })
  it('cancelar retira la solicitud; cancelar sin solicitud devuelve false', async () => {
    await asUser(db, beto)
    expect((await db.query<{ c: boolean }>(`SELECT public.cancel_account_deletion() AS c`)).rows[0].c).toBe(false)
    await asUser(db, ana)
    expect((await db.query<{ c: boolean }>(`SELECT public.cancel_account_deletion() AS c`)).rows[0].c).toBe(true)
    expect(await mine()).toBeNull()
    await ask() // se puede volver a pedir
    expect(await mine()).not.toBeNull()
  })
  it('anónimo no puede usar nada', async () => {
    await asUser(db, null)
    await expect(ask()).rejects.toThrow()
    await expect(db.query(`SELECT public.cancel_account_deletion()`)).rejects.toThrow()
    await expect(db.query(`SELECT public.my_deletion_request()`)).rejects.toThrow()
  })
  it('solo el operador ve la lista de pendientes', async () => {
    await asUser(db, beto)
    await expect(db.query(`SELECT * FROM public.operator_list_deletion_requests()`)).rejects.toThrow('Sin permiso')
    await asUser(db, op)
    const r = await db.query<{ email: string; reason: string }>(`SELECT email, reason FROM public.operator_list_deletion_requests()`)
    expect(r.rows).toEqual([{ email: 'ana@example.com', reason: 'Ya no trabajo aquí' }])
  })
  it('las canceladas no aparecen en la lista del operador', async () => {
    await asUser(db, ana)
    await db.query(`SELECT public.cancel_account_deletion()`)
    await asUser(db, op)
    expect((await db.query(`SELECT * FROM public.operator_list_deletion_requests()`)).rows).toHaveLength(0)
  })
  it('al borrar al usuario sus solicitudes se van con él', async () => {
    await asUser(db, beto)
    await ask()
    await asSuperuser(db)
    await db.query(`DELETE FROM auth.users WHERE id = $1`, [beto])
    expect((await db.query(`SELECT 1 FROM public.account_deletion_requests WHERE user_id = $1`, [beto])).rows).toHaveLength(0)
  })
})
