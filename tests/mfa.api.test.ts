// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rpc: vi.fn(), listFactors: vi.fn(), enroll: vi.fn(), unenroll: vi.fn(), challengeAndVerify: vi.fn(),
}))
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: h.rpc, auth: { mfa: { listFactors: h.listFactors, enroll: h.enroll, unenroll: h.unenroll, challengeAndVerify: h.challengeAndVerify } } } }))
import { MFA_REQUIRED_EVENT, checkTotpCode, getMfaState, listMfaFactors, removeMfaFactor, setTenant2faRequired, startMfaEnrollment, tenant2faStatus, verifyMfaCode } from '../src/lib/api'

beforeEach(() => { Object.values(h).forEach((f) => f.mockReset()); h.unenroll.mockResolvedValue({ error: null }) })

describe('código', () => {
  it('seis dígitos exactos', () => {
    expect(checkTotpCode('123456')).toBeNull()
    expect(checkTotpCode(' 123456 ')).toBeNull()
    for (const c of ['', '12345', '1234567', 'abcdef', '12 456', '12345a']) expect(checkTotpCode(c)).toMatch(/6 dígitos/)
  })
})
describe('estado y factores', () => {
  it('consulta el estado al servidor', async () => {
    h.rpc.mockResolvedValue({ data: { ok: false, required: true, enrolled: true, aal: 'aal1' }, error: null })
    expect(await getMfaState()).toEqual({ ok: false, required: true, enrolled: true, aal: 'aal1' })
    expect(h.rpc).toHaveBeenCalledWith('my_mfa_state')
  })
  it('lista solo los factores verificados con un nombre por omisión', async () => {
    h.listFactors.mockResolvedValue({ data: { totp: [{ id: 'f1', friendly_name: 'Mi cel' }, { id: 'f2', friendly_name: null }] }, error: null })
    expect(await listMfaFactors()).toEqual([{ id: 'f1', name: 'Mi cel' }, { id: 'f2', name: 'Aplicación de autenticación' }])
    h.listFactors.mockResolvedValue({ data: null, error: { message: 'x' } })
    await expect(listMfaFactors()).rejects.toThrow(/factores/)
  })
})
describe('registro', () => {
  it('borra intentos abandonados (sin verificar) antes de registrar y devuelve QR y clave', async () => {
    h.listFactors.mockResolvedValue({ data: { all: [{ id: 'old', factor_type: 'totp', status: 'unverified' }, { id: 'keep', factor_type: 'totp', status: 'verified' }, { id: 'ph', factor_type: 'phone', status: 'unverified' }] }, error: null })
    h.enroll.mockResolvedValue({ data: { id: 'new', totp: { qr_code: 'data:image/svg+xml;utf-8,<svg/>', secret: 'ABC' } }, error: null })
    expect(await startMfaEnrollment()).toEqual({ factorId: 'new', qr: 'data:image/svg+xml;utf-8,<svg/>', secret: 'ABC' })
    expect(h.unenroll).toHaveBeenCalledTimes(1)
    expect(h.unenroll).toHaveBeenCalledWith({ factorId: 'old' })
    expect(h.enroll.mock.calls[0][0]).toMatchObject({ factorType: 'totp' })
    expect(h.enroll.mock.calls[0][0].friendlyName).toMatch(/^App \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  })
  it('error al registrar: mensaje claro sin texto técnico', async () => {
    h.listFactors.mockResolvedValue({ data: { all: [] }, error: null })
    h.enroll.mockResolvedValue({ data: null, error: { message: 'boom internal' } })
    await expect(startMfaEnrollment()).rejects.toThrow('No se pudo iniciar el registro. Intenta de nuevo.')
  })
  it('verifica con reto y código, sin llamar si el código no tiene 6 dígitos', async () => {
    await expect(verifyMfaCode('f1', '123')).rejects.toThrow(/6 dígitos/)
    expect(h.challengeAndVerify).not.toHaveBeenCalled()
    h.challengeAndVerify.mockResolvedValue({ error: null })
    await verifyMfaCode('f1', ' 123456 ')
    expect(h.challengeAndVerify).toHaveBeenCalledWith({ factorId: 'f1', code: '123456' })
    h.challengeAndVerify.mockResolvedValue({ error: { message: 'Invalid TOTP code entered' } })
    await expect(verifyMfaCode('f1', '123456')).rejects.toThrow(/no es correcto/)
  })
  it('quitar un factor: error comprensible', async () => {
    await removeMfaFactor('f1')
    expect(h.unenroll).toHaveBeenCalledWith({ factorId: 'f1' })
    h.unenroll.mockResolvedValue({ error: { message: 'AAL2 required' } })
    await expect(removeMfaFactor('f1')).rejects.toThrow(/Verifica tu código/)
  })
})
describe('exigencia por empresa', () => {
  it('estado y cambio', async () => {
    h.rpc.mockResolvedValue({ data: { required: true }, error: null })
    expect(await tenant2faStatus('t1')).toEqual({ required: true })
    expect(h.rpc).toHaveBeenCalledWith('tenant_2fa_status', { p_tenant: 't1' })
    await setTenant2faRequired('t1', true)
    expect(h.rpc).toHaveBeenLastCalledWith('set_tenant_2fa_required', { p_tenant: 't1', p_required: true })
  })
  it('si el servidor pide 2FA a mitad de sesión, avisa a la app con un evento (y solo en ese caso)', async () => {
    const seen = vi.fn()
    window.addEventListener(MFA_REQUIRED_EVENT, seen)
    try {
      h.rpc.mockResolvedValue({ data: null, error: { message: 'Se requiere verificación en dos pasos' } })
      await expect(tenant2faStatus('t1')).rejects.toThrow(/dos pasos/)
      expect(seen).toHaveBeenCalledTimes(1)
      h.rpc.mockResolvedValue({ data: null, error: { message: 'otra cosa' } })
      await expect(tenant2faStatus('t1')).rejects.toThrow('otra cosa')
      expect(seen).toHaveBeenCalledTimes(1)
    } finally { window.removeEventListener(MFA_REQUIRED_EVENT, seen) }
  })
})
