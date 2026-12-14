import { useMemo, useState } from 'react'
import { ErrorNote } from './Shell'
import {
  courseQuestionsStaff, listAccessEvents, listPendingPermits, listSafetyCourses, recordCourseCompletion, reviewWorkPermit, safetyOverview, saveSafetyCourse,
  verifyAccessPass,
} from '../lib/api'
import {
  COURSE_STATE_LABEL, PERMIT_KIND_LABEL, type AccessCheck, type CourseQuestionInput, type CourseState, type SafetyCourse,
} from '../lib/types'
import { useAsync } from '../lib/useAsync'

type Section = 'cursos' | 'cumplimiento' | 'permisos' | 'accesos'
const SECTIONS: Array<[Section, string]> = [['cursos', 'Cursos'], ['cumplimiento', 'Cumplimiento'], ['permisos', 'Permisos'], ['accesos', 'Accesos']]
const TONE: Record<CourseState, string> = { valid: 'ok', expiring: 'warn', expired: 'bad', missing: 'warn' }
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—')
const fmtDate = (d: string | null) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('es-MX', { dateStyle: 'medium' }) : '—')
const ISSUE_STATE: Record<string, string> = { missing: 'falta', expired: 'vencido', pending: 'en revisión', rejected: 'rechazado' }

interface Props {
  tenantId: string
  canManage: boolean
  /** Código que llegó por QR (`?verify=`), si lo hay. */
  initialCode?: string | null
}

/** Panel de la empresa: cursos, cumplimiento, permisos de trabajo y control de acceso. */
export function SafetyPanel({ tenantId, canManage, initialCode }: Props) {
  const [section, setSection] = useState<Section>(initialCode ? 'accesos' : 'cursos')
  return (
    <section>
      <nav className="tabs">
        {SECTIONS.map(([k, label]) => (
          <button key={k} className={section === k ? 'active' : ''} onClick={() => setSection(k)}>{label}</button>
        ))}
      </nav>
      {section === 'cursos' && <Courses tenantId={tenantId} canManage={canManage} />}
      {section === 'cumplimiento' && <Compliance tenantId={tenantId} canManage={canManage} />}
      {section === 'permisos' && <Permits tenantId={tenantId} canManage={canManage} />}
      {section === 'accesos' && <Access tenantId={tenantId} canManage={canManage} initialCode={initialCode ?? ''} />}
    </section>
  )
}

// ---------------------------------------------------------------------------
function Courses({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const courses = useAsync(() => listSafetyCourses(tenantId), [tenantId])
  const [editing, setEditing] = useState<{ course: SafetyCourse | null } | null>(null)
  if (editing) {
    return <CourseForm tenantId={tenantId} course={editing.course} onDone={() => { setEditing(null); courses.reload() }} />
  }
  const list = courses.data ?? []
  return (
    <>
      <div className="row between">
        <h2>Cursos e inducciones</h2>
        {canManage && <button className="btn" onClick={() => setEditing({ course: null })}>Nuevo curso</button>}
      </div>
      <ErrorNote message={courses.error} />
      {!courses.loading && list.length === 0 && <p className="muted">Aún no hay cursos.</p>}
      <ul className="list">
        {list.map((c) => (
          <li key={c.id}>
            <span>
              <strong>{c.title}</strong> {c.required && <span className="badge warn">Obligatorio</span>} {!c.active && <span className="badge">Inactivo</span>}
              <br />
              <span className="muted">
                {c.pass_score ? `Examen (mínimo ${c.pass_score})` : 'Solo lectura'} · {c.validity_months ? `vigencia ${c.validity_months} meses` : 'sin vencimiento'}
              </span>
            </span>
            {canManage && <button className="btn ghost" onClick={() => setEditing({ course: c })}>Editar</button>}
          </li>
        ))}
      </ul>
      <p className="muted">Los cursos obligatorios cuentan para «Apto»: quien no los tenga vigentes no puede recibir ni iniciar trabajos.</p>
    </>
  )
}

const blankQuestion = (): CourseQuestionInput => ({ question: '', options: ['', ''], correct: 0 })

function CourseForm({ tenantId, course, onDone }: { tenantId: string; course: SafetyCourse | null; onDone: () => void }) {
  const existing = useAsync(() => (course?.pass_score ? courseQuestionsStaff(course.id) : Promise.resolve([] as CourseQuestionInput[])), [course?.id])
  const [f, setF] = useState({
    title: course?.title ?? '', description: course?.description ?? '', material: course?.material ?? '',
    validity: course?.validity_months ? String(course.validity_months) : '', hasQuiz: course ? course.pass_score !== null : true,
    pass: String(course?.pass_score ?? 80), required: course?.required ?? false, active: course?.active ?? true,
  })
  const [qs, setQs] = useState<CourseQuestionInput[] | null>(null)
  const questions = qs ?? (existing.data && existing.data.length ? existing.data : [blankQuestion()])
  const loadingQuiz = Boolean(course?.pass_score) && existing.loading
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const setQ = (i: number, patch: Partial<CourseQuestionInput>) => setQs(questions.map((q, j) => (j === i ? { ...q, ...patch } : q)))

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await saveSafetyCourse(
        tenantId, course?.id ?? null,
        {
          title: f.title, description: f.description, material: f.material, validity_months: f.validity ? Number(f.validity) : null,
          pass_score: f.hasQuiz ? Number(f.pass) : null, required: f.required, active: f.active,
        },
        f.hasQuiz ? questions.map((q) => ({ ...q, options: q.options.map((o) => o.trim()).filter(Boolean) })) : [],
      )
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error')
      setBusy(false)
    }
  }
  return (
    <form className="card form" onSubmit={submit}>
      <button type="button" className="btn ghost" onClick={onDone}>← Cancelar</button>
      <h2>{course ? 'Editar curso' : 'Nuevo curso'}</h2>
      <ErrorNote message={error ?? existing.error} />
      <label>Título <input required minLength={3} maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label>Descripción <input maxLength={2000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
      <label>Material (lo que debe leer la persona) <textarea rows={6} maxLength={8000} value={f.material} onChange={(e) => setF({ ...f, material: e.target.value })} /></label>
      <label>Vigencia en meses (vacío = no vence) <input type="number" min={1} max={120} value={f.validity} onChange={(e) => setF({ ...f, validity: e.target.value })} /></label>
      <label className="inline"><input type="checkbox" checked={f.required} onChange={(e) => setF({ ...f, required: e.target.checked })} /> Obligatorio para ser Apto</label>
      <label className="inline"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Activo</label>
      <label className="inline"><input type="checkbox" checked={f.hasQuiz} onChange={(e) => setF({ ...f, hasQuiz: e.target.checked })} /> Con examen (si no, basta confirmar que lo leyó)</label>
      {f.hasQuiz && (
        loadingQuiz ? <p className="muted">Cargando preguntas…</p> : (
        <>
          <label>Calificación mínima (1 a 100) <input type="number" min={1} max={100} required value={f.pass} onChange={(e) => setF({ ...f, pass: e.target.value })} /></label>
          {questions.map((q, i) => (
            <fieldset key={i} className="card">
              <legend>Pregunta {i + 1}</legend>
              <label>Pregunta <input required minLength={3} maxLength={300} value={q.question} onChange={(e) => setQ(i, { question: e.target.value })} /></label>
              <label>Opciones (una por línea, de 2 a 6)
                <textarea rows={3} value={q.options.join('\n')} onChange={(e) => setQ(i, { options: e.target.value.split('\n').slice(0, 6) })} />
              </label>
              <label>Número de la opción correcta
                <input type="number" min={1} max={Math.max(q.options.filter((o) => o.trim()).length, 2)} value={q.correct + 1} onChange={(e) => setQ(i, { correct: Math.max(Number(e.target.value) - 1, 0) })} />
              </label>
              {questions.length > 1 && <button type="button" className="btn ghost" onClick={() => setQs(questions.filter((_, j) => j !== i))}>Quitar pregunta</button>}
            </fieldset>
          ))}
          {questions.length < 30 && <button type="button" className="btn ghost" onClick={() => setQs([...questions, blankQuestion()])}>Agregar pregunta</button>}
        </>
        )
      )}
      <button className="btn" disabled={busy || loadingQuiz || Boolean(existing.error)}>Guardar curso</button>
    </form>
  )
}

// ---------------------------------------------------------------------------
function Compliance({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const rows = useAsync(() => safetyOverview(tenantId), [tenantId])
  const [error, setError] = useState<string | null>(null)
  const [form, setForm] = useState({ course: '', member: '', date: '', note: '' })
  const data = rows.data ?? []
  const people = useMemo(() => {
    const m = new Map<string, { id: string; name: string; company: string }>()
    for (const r of data) m.set(r.member_id, { id: r.member_id, name: r.member_name, company: r.company_name })
    return [...m.values()]
  }, [data])
  const courses = useMemo(() => {
    const m = new Map<string, string>()
    for (const r of data) m.set(r.course_id, r.course_title)
    return [...m.entries()]
  }, [data])

  const register = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    try {
      await recordCourseCompletion(form.course, form.member, form.date, form.note)
      setForm({ ...form, note: '' })
      rows.reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error')
    }
  }
  return (
    <>
      <h2>Cumplimiento por persona</h2>
      <ErrorNote message={error ?? rows.error} />
      {!rows.loading && data.length === 0 && <p className="muted">Todavía no hay personas externas o cursos activos.</p>}
      {people.map((p) => (
        <div key={p.id} className="card">
          <p><strong>{p.name}</strong> <span className="muted">{p.company}</span></p>
          <ul className="list">
            {data.filter((r) => r.member_id === p.id).map((r) => (
              <li key={r.course_id}>
                <span>{r.course_title} {r.required && <span className="badge warn">Obligatorio</span>}</span>
                <span><span className={`badge ${TONE[r.state]}`}>{COURSE_STATE_LABEL[r.state]}</span> {r.expires_at && <span className="muted">vence {fmtDate(r.expires_at)}</span>}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      {canManage && courses.length > 0 && (
        <form className="card form" onSubmit={register}>
          <h3>Registrar inducción presencial</h3>
          <label>Curso <select required value={form.course} onChange={(e) => setForm({ ...form, course: e.target.value })}><option value="">—</option>{courses.map(([id, t]) => <option key={id} value={id}>{t}</option>)}</select></label>
          <label>Persona <select required value={form.member} onChange={(e) => setForm({ ...form, member: e.target.value })}><option value="">—</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.company}</option>)}</select></label>
          <label>Fecha en que la recibió <input type="date" max={new Date().toISOString().slice(0, 10)} value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></label>
          <label>Nota (quién la impartió) <input maxLength={300} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
          <button className="btn">Registrar</button>
        </form>
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
function Permits({ tenantId, canManage }: { tenantId: string; canManage: boolean }) {
  const list = useAsync(() => listPendingPermits(tenantId), [tenantId])
  const [error, setError] = useState<string | null>(null)
  const [hours, setHours] = useState<Record<string, string>>({})
  const [note, setNote] = useState<Record<string, string>>({})
  const decide = async (id: string, approve: boolean) => {
    setError(null)
    try {
      await reviewWorkPermit(id, approve, note[id] ?? '', Number(hours[id] || 12))
      list.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error')
    }
  }
  const items = list.data ?? []
  return (
    <>
      <h2>Permisos de trabajo por revisar</h2>
      <ErrorNote message={error ?? list.error} />
      {!list.loading && items.length === 0 && <p className="muted">No hay permisos pendientes.</p>}
      {items.map((p) => (
        <div key={p.id} className="card">
          <p><strong>{PERMIT_KIND_LABEL[p.kind]}</strong> · {p.work_title} <span className="muted">{fmt(p.requested_at)}</span></p>
          <p><strong>Riesgos:</strong> {p.hazards}</p>
          <p><strong>Medidas:</strong> {p.measures}</p>
          {canManage ? (
            <div className="form">
              <label>Vigencia (horas, 1 a 168) <input type="number" min={1} max={168} value={hours[p.id] ?? '12'} onChange={(e) => setHours({ ...hours, [p.id]: e.target.value })} /></label>
              <label>Nota (obligatoria si rechazas) <input maxLength={500} value={note[p.id] ?? ''} onChange={(e) => setNote({ ...note, [p.id]: e.target.value })} /></label>
              <div className="row">
                <button className="btn" onClick={() => void decide(p.id, true)}>Aprobar</button>
                <button className="btn ghost" onClick={() => void decide(p.id, false)}>Rechazar</button>
              </div>
            </div>
          ) : (
            <p className="muted">Solo administradores y coordinadores pueden revisar.</p>
          )}
        </div>
      ))}
    </>
  )
}

// ---------------------------------------------------------------------------
function Access({ tenantId, canManage, initialCode }: { tenantId: string; canManage: boolean; initialCode: string }) {
  const [code, setCode] = useState(initialCode)
  const [result, setResult] = useState<AccessCheck | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const events = useAsync(() => listAccessEvents(tenantId), [tenantId])
  const run = async (action: 'check' | 'entry' | 'exit') => {
    setBusy(true)
    setError(null)
    try {
      setResult(await verifyAccessPass(tenantId, code, action))
      if (action !== 'check') events.reload()
    } catch (e) {
      setResult(null)
      setError(e instanceof Error ? e.message : 'Error')
    } finally {
      setBusy(false)
    }
  }
  const KIND = { entry: 'Entrada', exit: 'Salida', denied: 'Acceso negado' } as const
  return (
    <>
      <h2>Control de acceso</h2>
      <p className="muted">Escanea el QR del pase con la cámara del teléfono, o escribe el código que muestra la persona.</p>
      <ErrorNote message={error} />
      <div className="card form access-form">
        <label>Código del pase <input value={code} maxLength={30} autoComplete="off" onChange={(e) => setCode(e.target.value)} placeholder="XXXX-XXXX-XXXX-XXXX" /></label>
        <div className="row">
          <button className="btn" disabled={busy || !code.trim()} onClick={() => void run('check')}>Verificar</button>
          {canManage && <button className="btn" disabled={busy || !code.trim()} onClick={() => void run('entry')}>Registrar entrada</button>}
          {canManage && <button className="btn ghost" disabled={busy || !code.trim()} onClick={() => void run('exit')}>Registrar salida</button>}
        </div>
      </div>
      {result && !result.found && <p className="error" role="alert">Código no válido para esta empresa.</p>}
      {result?.found && (
        <div className={`card verdict ${result.apt ? 'verdict-ok' : 'verdict-bad'}`} role="status">
          <p>
            <strong>{result.name}</strong> <span className="muted">{result.company}</span>{' '}
            <span className={`badge ${result.apt ? 'ok' : 'bad'}`}>{result.apt ? 'Apto' : 'No apto'}</span>
          </p>
          {result.action === 'entry' && <p>{result.allowed ? '✔ Entrada registrada.' : '✘ Acceso negado (queda registrado).'}</p>}
          {result.action === 'exit' && <p>✔ Salida registrada.</p>}
          {result.issues && result.issues.length > 0 && (
            <ul>{result.issues.map((i, k) => <li key={k}>{i.kind === 'course' ? 'Curso' : 'Documento'}: {i.name} ({ISSUE_STATE[i.state] ?? i.state})</li>)}</ul>
          )}
        </div>
      )}
      <h3>Últimos registros</h3>
      <ErrorNote message={events.error} />
      {(events.data ?? []).length === 0 && !events.loading && <p className="muted">Aún no hay entradas ni salidas.</p>}
      <ul className="list">
        {(events.data ?? []).map((e) => (
          <li key={e.id}>
            <span><span className={`badge ${e.kind === 'denied' ? 'bad' : e.kind === 'entry' ? 'ok' : ''}`}>{KIND[e.kind]}</span> {e.person ?? '—'} <span className="muted">{e.company}</span></span>
            <span className="muted">{fmt(e.created_at)}</span>
          </li>
        ))}
      </ul>
    </>
  )
}
