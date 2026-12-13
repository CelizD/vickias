import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ calls: [] as Array<[string, unknown]>, result: {} as Record<string, { data: unknown; error: { message: string } | null }> }))
vi.mock('../src/lib/supabase', () => ({
  supabase: { rpc: async (n: string, a: unknown) => { h.calls.push([n, a]); return h.result[n] ?? { data: null, error: null } } },
}))
import { addIncidentUpdate, checkIncident, incidentDetail, listIncidents, reportIncident, setIncidentStatus, type IncidentInput } from '../src/lib/api'

const ok: IncidentInput = { kind: 'injury', severity: 'high', title: 'Caída de escalera', description: 'Se cayó', location: 'Nave 2', occurredAt: '2026-12-01T10:00', companyId: 'c1' }
beforeEach(() => { h.calls.length = 0; h.result = {} })

describe('incidentes (api)', () => {
  it('valida título, fecha y largos', () => {
    expect(checkIncident(ok)).toBeNull()
    expect(checkIncident({ ...ok, title: ' ab ' })).toMatch(/título/)
    expect(checkIncident({ ...ok, title: 'x'.repeat(161) })).toMatch(/título/)
    expect(checkIncident({ ...ok, occurredAt: '' })).toMatch(/cuándo/)
    expect(checkIncident({ ...ok, occurredAt: new Date(Date.now() + 86_400_000).toISOString() })).toMatch(/futura/)
    expect(checkIncident({ ...ok, description: 'x'.repeat(4001) })).toMatch(/descripción/)
    expect(checkIncident({ ...ok, location: 'x'.repeat(201) })).toMatch(/lugar/)
  })
  it('reporta con los parámetros correctos y devuelve el id', async () => {
    h.result.report_incident = { data: 'i1', error: null }
    expect(await reportIncident('t1', ok)).toBe('i1')
    const [name, args] = h.calls[0] as [string, Record<string, unknown>]
    expect(name).toBe('report_incident')
    expect(args).toMatchObject({ p_tenant: 't1', p_company: 'c1', p_work: null, p_kind: 'injury', p_severity: 'high', p_title: 'Caída de escalera' })
    expect(args.p_occurred_at).toBe(new Date('2026-12-01T10:00').toISOString())
  })
  it('no llama al servidor si no valida', async () => {
    await expect(reportIncident('t1', { ...ok, title: '' })).rejects.toThrow(/título/)
    expect(h.calls).toHaveLength(0)
  })
  it('propaga el error del servidor', async () => {
    h.result.report_incident = { data: null, error: { message: 'No tienes permiso para reportar incidentes' } }
    await expect(reportIncident('t1', ok)).rejects.toThrow(/permiso/)
  })
  it('lista con y sin filtro de estado', async () => {
    h.result.list_incidents = { data: [{ id: 'i1' }], error: null }
    expect(await listIncidents('t1')).toHaveLength(1)
    await listIncidents('t1', 'open')
    expect(h.calls[0][1]).toEqual({ p_tenant: 't1', p_status: null })
    expect(h.calls[1][1]).toEqual({ p_tenant: 't1', p_status: 'open' })
  })
  it('detalle, nota y cambio de estado', async () => {
    h.result.incident_detail = { data: { id: 'i1' }, error: null }
    expect(await incidentDetail('i1')).toEqual({ id: 'i1' })
    await expect(addIncidentUpdate('i1', '  ')).rejects.toThrow(/nota/)
    await addIncidentUpdate('i1', 'Avance')
    expect(h.calls[1]).toEqual(['add_incident_update', { p_incident: 'i1', p_body: 'Avance' }])
    await expect(setIncidentStatus('i1', 'closed', 'ok')).rejects.toThrow(/resolvió/)
    await setIncidentStatus('i1', 'closed', 'Se corrigió')
    expect(h.calls[2]).toEqual(['set_incident_status', { p_incident: 'i1', p_status: 'closed', p_note: 'Se corrigió' }])
    await setIncidentStatus('i1', 'investigating', '')
    expect(h.calls).toHaveLength(4)
  })
})
