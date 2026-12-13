import { useState } from 'react'
import { ErrorNote } from './Shell'
import { addAvailability, cancelShift, createShift, listExternalPeople, listSchedule, removeAvailability } from '../lib/api'
import {
  AVAILABILITY_LABEL, addDays, buildGrid, entryLabel, isoDay, weekDays, weekStart, type AvailabilityKind, type GridPerson, type ScheduleEntry,
} from '../lib/schedule'
import { useAsync } from '../lib/useAsync'

const DAY_NAMES = ['lun', 'mar', 'mié', 'jue', 'vie', 'sáb', 'dom']
const dayHeader = (d: string, i: number) => `${DAY_NAMES[i]} ${d.slice(8, 10)}/${d.slice(5, 7)}`

function useAction(after: () => void) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [info, setInfo] = useState<string | null>(null)
  const run = async (fn: () => Promise<string | void>) => {
    setBusy(true); setError(null); setInfo(null)
    try { const msg = await fn(); if (msg) setInfo(msg); after() } catch (e) { setError(e instanceof Error ? e.message : 'No se pudo guardar.') } finally { setBusy(false) }
  }
  return { error, busy, info, run }
}

function Chip({ e, onOpen, active }: { e: ScheduleEntry; onOpen: (e: ScheduleEntry) => void; active: boolean }) {
  const cls = e.entry === 'block' ? 'badge warn' : e.status === 'cancelled' ? 'badge muted' : 'badge'
  const label = entryLabel(e)
  const clickable = e.can_edit && e.status !== 'cancelled'
  const conflict = e.conflict && e.status !== 'cancelled'
  return (
    <div>
      <button
        className={`chip ${cls}`}
        style={e.status === 'cancelled' ? { textDecoration: 'line-through' } : undefined}
        disabled={!clickable}
        aria-pressed={active}
        aria-label={`${e.member_name}: ${label}${e.status === 'cancelled' ? ' (cancelado)' : ''}${conflict ? ' (conflicto)' : ''}`}
        onClick={() => onOpen(e)}
      >
        {label}{conflict ? ' ⚠' : ''}
      </button>
    </div>
  )
}

/**
 * Agenda semanal de turnos y disponibilidad.
 * `canSchedule`: programa y cancela turnos (personal o responsable del proveedor).
 * `canBlock`: registra "no disponible" (la propia persona o su responsable).
 * `people`: a quién programar / marcar (los que no tengan nada igual salen en la tabla).
 */
export function SchedulePanel({ tenantId, people, canSchedule, canBlock }: { tenantId: string; people: GridPerson[]; canSchedule: boolean; canBlock: boolean }) {
  const [start, setStart] = useState(() => weekStart(isoDay(new Date())))
  const days = weekDays(start)
  const sched = useAsync(() => listSchedule(tenantId, days[0], days[6]), [tenantId, start])
  const [form, setForm] = useState<'shift' | 'block' | null>(null)
  const [open, setOpen] = useState<ScheduleEntry | null>(null)
  const [reason, setReason] = useState('')
  const reload = () => { setForm(null); setOpen(null); setReason(''); sched.reload() }
  const act = useAction(reload)
  const first = people[0]?.id ?? ''
  const [s, setS] = useState({ memberId: first, start: '', end: '', location: '', notes: '' })
  const [b, setB] = useState<{ memberId: string; from: string; to: string; kind: AvailabilityKind; note: string }>({ memberId: first, from: '', to: '', kind: 'vacation', note: '' })
  const rows = buildGrid(sched.data ?? [], people, days)
  const conflicts = (sched.data ?? []).filter((e) => e.entry === 'shift' && e.conflict && e.status === 'scheduled').length
  const pick = (id: string) => (people.some((p) => p.id === id) ? id : first)

  return (
    <section>
      <h2>Turnos y disponibilidad</h2>
      <ErrorNote message={sched.error} />
      <p className="week-bar">
        <button className="btn" onClick={() => setStart(addDays(start, -7))} aria-label="Semana anterior">←</button>{' '}
        <strong>{days[0]} al {days[6]}</strong>{' '}
        <button className="btn" onClick={() => setStart(addDays(start, 7))} aria-label="Semana siguiente">→</button>{' '}
        <button className="btn ghost" onClick={() => setStart(weekStart(isoDay(new Date())))}>Esta semana</button>
      </p>
      {(canSchedule || canBlock) && !form && people.length > 0 && (
        <p className="actions">
          {canSchedule && <button className="btn" onClick={() => { setS({ ...s, memberId: pick(s.memberId) }); setForm('shift') }}>Programar turno</button>}{' '}
          {canBlock && <button className="btn" onClick={() => { setB({ ...b, memberId: pick(b.memberId) }); setForm('block') }}>Marcar no disponible</button>}
        </p>
      )}
      {act.info && <p role="status">{act.info}</p>}
      {form === 'shift' && (
        <div className="card">
          <h3>Programar turno</h3>
          <label>Persona
            <select value={s.memberId} onChange={(e) => setS({ ...s, memberId: e.target.value })}>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>Entrada <input type="datetime-local" value={s.start} onChange={(e) => setS({ ...s, start: e.target.value })} /></label>
          <label>Salida <input type="datetime-local" value={s.end} onChange={(e) => setS({ ...s, end: e.target.value })} /></label>
          <label>Lugar (opcional) <input value={s.location} maxLength={200} onChange={(e) => setS({ ...s, location: e.target.value })} /></label>
          <label>Notas (opcional) <input value={s.notes} maxLength={500} onChange={(e) => setS({ ...s, notes: e.target.value })} /></label>
          <p className="muted">Horas en hora local del sitio. Un turno de 22:00 a 06:00 cruza la medianoche; dura hasta 16 horas.</p>
          <ErrorNote message={act.error} />
          <button className="btn" disabled={act.busy} onClick={() => void act.run(async () => { await createShift(s); return 'Turno programado.' })}>Guardar turno</button>{' '}
          <button className="btn ghost" onClick={() => setForm(null)}>Cancelar</button>
        </div>
      )}
      {form === 'block' && (
        <div className="card">
          <h3>Marcar no disponible</h3>
          <label>Persona
            <select value={b.memberId} onChange={(e) => setB({ ...b, memberId: e.target.value })}>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
          <label>Desde <input type="date" value={b.from} onChange={(e) => setB({ ...b, from: e.target.value })} /></label>
          <label>Hasta <input type="date" value={b.to} onChange={(e) => setB({ ...b, to: e.target.value })} /></label>
          <label>Motivo
            <select value={b.kind} onChange={(e) => setB({ ...b, kind: e.target.value as AvailabilityKind })}>
              {Object.entries(AVAILABILITY_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </label>
          <label>Nota (opcional) <input value={b.note} maxLength={300} onChange={(e) => setB({ ...b, note: e.target.value })} /></label>
          <p className="muted">El motivo y la nota los ven solo la persona y su responsable; el personal de la empresa ve únicamente que no está disponible.</p>
          <ErrorNote message={act.error} />
          <button
            className="btn"
            disabled={act.busy}
            onClick={() => void act.run(async () => {
              const r = await addAvailability(b)
              return r.affected_shifts > 0 ? `Registrado. Hay ${r.affected_shifts} turno(s) programado(s) en esas fechas; se avisó al personal.` : 'Registrado.'
            })}
          >
            Guardar
          </button>{' '}
          <button className="btn ghost" onClick={() => setForm(null)}>Cancelar</button>
        </div>
      )}
      {conflicts > 0 && <p role="alert" className="banner warn">⚠ {conflicts} turno(s) caen en días no disponibles de la persona.</p>}
      {open && (
        <div className="card">
          <strong>{open.member_name}</strong> · {entryLabel(open)}
          {open.entry === 'block' && open.note ? <div className="muted">{open.note}</div> : null}
          {open.entry === 'shift' && open.work_title ? <div className="muted">Trabajo: {open.work_title}</div> : null}
          <ErrorNote message={act.error} />
          {open.entry === 'shift' ? (
            <>
              <label>Motivo de la cancelación (opcional) <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></label>
              <button className="btn" disabled={act.busy} onClick={() => void act.run(async () => { await cancelShift(open.id, reason); return 'Turno cancelado.' })}>Cancelar turno</button>
            </>
          ) : (
            <button className="btn" disabled={act.busy} onClick={() => void act.run(async () => { await removeAvailability(open.id); return 'Periodo quitado.' })}>Quitar periodo</button>
          )}{' '}
          <button className="btn ghost" onClick={() => setOpen(null)}>Cerrar</button>
        </div>
      )}
      {sched.loading && !sched.data ? <p className="muted">Cargando…</p> : rows.length === 0 ? <p className="muted">No hay personas para mostrar.</p> : (
        <div className="table-scroll" style={{ overflowX: 'auto' }}>
          <table className="schedule-grid">
            <thead>
              <tr><th scope="col">Persona</th>{days.map((d, i) => <th scope="col" key={d} className={d === isoDay(new Date()) ? 'today' : undefined}>{dayHeader(d, i)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.person.id}>
                  <th scope="row">{r.person.name}</th>
                  {r.cells.map((cell, i) => (
                    <td key={days[i]} className={days[i] === isoDay(new Date()) ? 'today' : undefined}>
                      {cell.map((e) => <Chip key={`${e.entry}-${e.id}`} e={e} active={open?.id === e.id} onOpen={setOpen} />)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export type ScheduleMode = 'staff' | 'lead' | 'self' | 'viewer'

/**
 * Pestaña de turnos según quién la usa:
 * staff: el personal programa; lead: el responsable programa y marca a su gente; self: la persona marca lo suyo;
 * viewer: solo consulta.
 */
export function ScheduleTab({ tenantId, mode, canManage = false, companyId, companies = [], selfMemberId }: {
  tenantId: string; mode: ScheduleMode; canManage?: boolean; companyId?: string; companies?: Array<{ id: string; name: string }>; selfMemberId?: string
}) {
  const everyone = useAsync(() => (mode === 'staff' || mode === 'lead' ? listExternalPeople(tenantId) : Promise.resolve([])), [tenantId, mode])
  const names = new Map(companies.map((c) => [c.id, c.name]))
  const eligible = (everyone.data ?? []).filter((p) => p.status === 'active' && p.role !== 'ext_viewer' && (mode === 'staff' || p.external_company_id === companyId))
  const people: GridPerson[] =
    mode === 'self' && selfMemberId ? [{ id: selfMemberId, name: 'Yo' }]
    : eligible.map((p) => ({ id: p.id, name: mode === 'staff' && names.get(p.external_company_id) ? `${p.name} (${names.get(p.external_company_id)})` : p.name }))
  return (
    <>
      <ErrorNote message={everyone.error} />
      <SchedulePanel tenantId={tenantId} people={people} canSchedule={(mode === 'staff' && canManage) || mode === 'lead'} canBlock={mode === 'lead' || mode === 'self'} />
    </>
  )
}
