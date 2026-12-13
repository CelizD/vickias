import { describe, expect, it } from 'vitest'
import { isAuthorizedCron } from '../api/_lib/cron'

const SECRET = 'a-long-enough-cron-secret'

describe('isAuthorizedCron', () => {
  it('acepta el secreto correcto', () => {
    expect(isAuthorizedCron(`Bearer ${SECRET}`, SECRET)).toBe(true)
  })
  it('rechaza secretos incorrectos, vacíos o de otra longitud', () => {
    expect(isAuthorizedCron(`Bearer ${SECRET}x`, SECRET)).toBe(false)
    expect(isAuthorizedCron('Bearer wrong-secret-value!!', SECRET)).toBe(false)
    expect(isAuthorizedCron(SECRET, SECRET)).toBe(false)
    expect(isAuthorizedCron(undefined, SECRET)).toBe(false)
    expect(isAuthorizedCron('Bearer ', SECRET)).toBe(false)
  })
  it('sin secreto configurado (o demasiado corto) nadie entra', () => {
    expect(isAuthorizedCron('Bearer ', undefined)).toBe(false)
    expect(isAuthorizedCron('Bearer abc', 'abc')).toBe(false)
    expect(isAuthorizedCron(`Bearer ${SECRET}`, '')).toBe(false)
  })
})
