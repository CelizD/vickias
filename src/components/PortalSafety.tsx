import { useState } from 'react'
import { AccessQr } from './AccessQr'
import { ErrorNote } from './Shell'
import { courseQuestionsToTake, listCourseMaterial, myAccessPass, mySafetyStatus, rotateMyAccessPass, submitCourseAttempt } from '../lib/api'
import { COURSE_STATE_LABEL, type CourseState, type MyCourse } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const TONE: Record<CourseState, string> = { valid: 'ok', expiring: 'warn', expired: 'bad', missing: 'warn' }
const fmtDate = (d: string | null) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('es-MX', { dateStyle: 'medium' }) : '—')
export const formatCode = (code: string) => code.replace(/(.{4})(?=.)/g, '$1-')

/** Portal del externo: sus cursos de seguridad y su pase de acceso. */
export function PortalSafety({ tenantId, canWork }: { tenantId: string; canWork: boolean }) {
  const courses = useAsync(() => mySafetyStatus(tenantId), [tenantId])
  const [taking, setTaking] = useState<MyCourse | null>(null)
  const list = courses.data ?? []

  if (taking) {
    return <TakeCourse course={taking} onDone={() => { setTaking(null); courses.reload() }} />
  }
  return (
    <section>
      <h2>Cursos de seguridad</h2>
      <ErrorNote message={courses.error} />
      {!courses.loading && list.length === 0 && <p className="muted">Tu cliente aún no publicó cursos.</p>}
      <ul className="list">
        {list.map((c) => (
          <li key={c.course_id}>
            <span>
              <strong>{c.title}</strong> {c.required && <span className="badge warn">Obligatorio</span>}
              <br />
              <span className="muted">
                {c.state === 'missing' ? 'Aún no lo completas' : `Completado: ${fmtDate(c.completed_at?.slice(0, 10) ?? null)}`}
                {c.expires_at ? ` · vence ${fmtDate(c.expires_at)}` : ''}
              </span>
            </span>
            <span>
              <span className={`badge ${TONE[c.state]}`}>{COURSE_STATE_LABEL[c.state]}</span>{' '}
              {canWork && (c.state === 'missing' || c.state === 'expired' || c.state === 'expiring') && (
                <button className="btn" onClick={() => setTaking(c)}>{c.state === 'missing' ? 'Tomar curso' : 'Renovar'}</button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {canWork && <AccessPass />}
    </section>
  )
}

function TakeCourse({ course, onDone }: { course: MyCourse; onDone: () => void }) {
  const info = useAsync(() => courseQuestionsToTake(course.course_id), [course.course_id])
  const [answers, setAnswers] = useState<Record<number, number>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ passed: boolean; score: number | null } | null>(null)
  const qs = info.data ?? []

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const list = qs.map((q) => answers[q.pos])
      if (course.has_quiz && list.some((a) => a === undefined)) throw new Error('Responde todas las preguntas.')
      setResult(await submitCourseAttempt(course.course_id, course.has_quiz ? list : []))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error')
    } finally {
      setBusy(false)
    }
  }

  if (result) {
    return (
      <section className="card">
        <h2>{course.title}</h2>
        {result.passed ? (
          <p><span className="badge ok">Aprobado</span> {result.score !== null && `Calificación: ${result.score}`}</p>
        ) : (
          <p><span className="badge bad">No aprobado</span> Calificación: {result.score}. Repasa el material e inténtalo de nuevo.</p>
        )}
        <button className="btn" onClick={onDone}>Volver</button>
      </section>
    )
  }
  return (
    <section>
      <button className="btn ghost" onClick={onDone}>← Volver</button>
      <h2>{course.title}</h2>
      {course.description && <p>{course.description}</p>}
      <CourseMaterial courseId={course.course_id} />
      <ErrorNote message={error ?? info.error} />
      {course.has_quiz ? (
        qs.map((q) => (
          <fieldset key={q.pos} className="card">
            <legend>{q.pos}. {q.question}</legend>
            {q.options.map((o, i) => (
              <label key={i} className="inline">
                <input type="radio" name={`q${q.pos}`} checked={answers[q.pos] === i} onChange={() => setAnswers({ ...answers, [q.pos]: i })} /> {o}
              </label>
            ))}
          </fieldset>
        ))
      ) : (
        <p className="muted">Al continuar confirmas que leíste y entendiste este material.</p>
      )}
      <button className="btn" disabled={busy || info.loading} onClick={() => void submit()}>
        {course.has_quiz ? 'Enviar respuestas' : 'Confirmo que lo leí'}
      </button>
    </section>
  )
}

function CourseMaterial({ courseId }: { courseId: string }) {
  const m = useAsync(() => listCourseMaterial(courseId), [courseId])
  return m.data ? <div className="card" style={{ whiteSpace: 'pre-wrap' }}>{m.data}</div> : null
}

function AccessPass() {
  const pass = useAsync(() => myAccessPass(), [])
  const [code, setCode] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const current = code ?? pass.data
  return (
    <>
      <h2>Mi pase de acceso</h2>
      <p className="muted">Muéstralo en la puerta. Si lo compartes por error, cámbialo.</p>
      <ErrorNote message={error ?? pass.error} />
      {current && (
        <div className="card">
          <AccessQr text={`${window.location.origin}/?verify=${current}`} label="Código QR de mi pase de acceso" />
          <p><strong>{formatCode(current)}</strong></p>
          <button className="btn ghost" onClick={() => rotateMyAccessPass().then(setCode).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error'))}>
            Generar un código nuevo
          </button>
        </div>
      )}
    </>
  )
}
