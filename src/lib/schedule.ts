export type AvailabilityKind = 'vacation' | 'sick' | 'training' | 'other'
export const AVAILABILITY_LABEL: Record<AvailabilityKind, string> = { vacation: 'Vacaciones', sick: 'Incapacidad', training: 'Capacitación', other: 'Otro' }

export interface ScheduleEntry {
  entry: 'shift' | 'block'
  id: string
  member_id: string
  member_name: string
  company_id: string
  company_name: string
  /** Hora local del sitio, "AAAA-MM-DDTHH:MM:SS". En periodos, `ends_at` es exclusivo (00:00 del día siguiente). */
  starts_at: string
  ends_at: string
  status: 'scheduled' | 'cancelled' | 'unavailable'
  kind: AvailabilityKind | null
  note: string | null
  work_title: string | null
  location: string
  conflict: boolean
  can_edit: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
export const isoDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const parseDay = (s: string) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d) }
export const addDays = (day: string, n: number) => { const d = parseDay(day); d.setDate(d.getDate() + n); return isoDay(d) }
/** Lunes de la semana de `day`. */
export function weekStart(day: string): string {
  const dow = (parseDay(day).getDay() + 6) % 7
  return addDays(day, -dow)
}
export const weekDays = (start: string) => Array.from({ length: 7 }, (_, i) => addDays(start, i))
const normalize = (ts: string) => ts.replace(' ', 'T')

/** Días calendario que toca una entrada (un turno nocturno toca dos; un periodo, todos sus días). */
export function entryDays(e: Pick<ScheduleEntry, 'starts_at' | 'ends_at'>): string[] {
  const first = normalize(e.starts_at).slice(0, 10)
  const end = normalize(e.ends_at)
  // El fin es exclusivo: 00:00 exacto no toca ese día.
  const lastExclusive = end.slice(11, 19) === '00:00:00' || end.length === 10 ? end.slice(0, 10) : addDays(end.slice(0, 10), 1)
  const out: string[] = []
  for (let d = first; d < lastExclusive && out.length < 400; d = addDays(d, 1)) out.push(d)
  return out
}

export const hm = (ts: string) => normalize(ts).slice(11, 16)

/** Texto corto de una entrada: "08:00–16:00 Nave 3" o "No disponible (Vacaciones)". */
export function entryLabel(e: ScheduleEntry): string {
  if (e.entry === 'block') return e.kind ? `No disponible (${AVAILABILITY_LABEL[e.kind]})` : 'No disponible'
  return `${hm(e.starts_at)}–${hm(e.ends_at)}${e.location ? ` ${e.location}` : ''}`
}

export interface GridPerson { id: string; name: string }
export interface GridRow { person: GridPerson; cells: ScheduleEntry[][] }

/** Una fila por persona (incluidas las que no tienen nada) y una celda por día, ordenadas por hora. */
export function buildGrid(entries: ScheduleEntry[], people: GridPerson[], days: string[]): GridRow[] {
  const known = new Map(people.map((p) => [p.id, p]))
  for (const e of entries) if (!known.has(e.member_id)) known.set(e.member_id, { id: e.member_id, name: e.member_name || '(sin nombre)' })
  const rows: GridRow[] = [...known.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'es'))
    .map((person) => ({ person, cells: days.map(() => []) }))
  const byMember = new Map(rows.map((r) => [r.person.id, r]))
  for (const e of entries) {
    const row = byMember.get(e.member_id)
    if (!row) continue
    for (const d of entryDays(e)) {
      const i = days.indexOf(d)
      if (i >= 0) row.cells[i].push(e)
    }
  }
  for (const r of rows) for (const c of r.cells) c.sort((a, b) => (a.entry === b.entry ? a.starts_at.localeCompare(b.starts_at) : a.entry === 'block' ? -1 : 1))
  return rows
}

/** Valida el turno antes de enviarlo. `start`/`end` en formato datetime-local ("AAAA-MM-DDTHH:MM"). */
export function checkShift(i: { memberId: string; start: string; end: string; location?: string; notes?: string }): string | null {
  if (!i.memberId) return 'Elige a la persona.'
  if (!i.start || !i.end) return 'Indica la entrada y la salida.'
  const a = new Date(i.start).getTime(), b = new Date(i.end).getTime()
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 'Las fechas no son válidas.'
  if (b <= a) return 'La salida debe ser posterior a la entrada.'
  if (b - a > 16 * 3_600_000) return 'Un turno dura hasta 16 horas.'
  if ((i.location ?? '').length > 200) return 'El lugar admite hasta 200 caracteres.'
  if ((i.notes ?? '').length > 500) return 'Las notas admiten hasta 500 caracteres.'
  return null
}

export function checkAvailability(i: { memberId: string; from: string; to: string; note?: string }): string | null {
  if (!i.memberId) return 'Elige a la persona.'
  if (!i.from || !i.to) return 'Indica desde cuándo y hasta cuándo.'
  if (i.to < i.from) return 'La fecha final no puede ser anterior a la inicial.'
  if ((parseDay(i.to).getTime() - parseDay(i.from).getTime()) / 86_400_000 > 365) return 'El periodo admite hasta 365 días.'
  if ((i.note ?? '').length > 300) return 'La nota admite hasta 300 caracteres.'
  return null
}
