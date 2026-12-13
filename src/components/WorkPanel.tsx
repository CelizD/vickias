import { useState } from 'react'
import { SignaturePad } from './SignaturePad'
import { ErrorNote } from './Shell'
import {
  assignWork, cancelWork, createWorkRequest, currentPosition, evidenceUrl, listWorkRequests, reviewWork,
  submitWorkReport, uploadEvidence, workAssignees, workCheckIn, workCheckOut, workDetail,
} from '../lib/api'
import { WORK_PRIORITY_LABEL, WORK_STATUS_LABEL, type WorkPriority, type WorkRequest } from '../lib/types'
import { useAsync } from '../lib/useAsync'

export type WorkRole = 'staff_manage' | 'staff_view' | 'ext_admin' | 'ext_technician' | 'ext_viewer'

const TONE: Record<string, string> = { completed: 'ok', canceled: 'bad', rework: 'bad', submitted: 'warn', in_progress: '', assigned: '', open: 'warn' }
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—')
const EVENT_LABEL: Record<string, string> = {
  created: 'Solicitud creada', assigned: 'Asignada', check_in: 'Entrada registrada', check_out: 'Salida registrada', evidence: 'Evidencia agregada',
  report_submitted: 'Reporte enviado', review_approved: 'Aprobado', review_rejected: 'Corrección solicitada', canceled: 'Cancelada',
}

interface Props {
  tenantId: string
  role: WorkRole
  companies: Array<{ id: string; name: string }>
  /** Para personas externas: su propio registro de miembro (para saber qué trabajos son suyos). */
  myMemberId?: string
}

export function WorkPanel({ tenantId, role, companies, myMemberId }: Props) {
  const list = useAsync(() => listWorkRequests(tenantId), [tenantId])
  const [creating, setCreating] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const items = list.data ?? []
  const open = items.find((w) => w.id === openId) ?? null

  if (open) {
    return <WorkDetail key={open.id} work={open} tenantId={tenantId} role={role} myMemberId={myMemberId} onBack={() => setOpenId(null)} onChanged={list.reload} />
  }
  return (
    <section>
      <div className="row between">
        <h2>Trabajos</h2>
        {role === 'staff_manage' && (
          <button className="btn" onClick={() => setCreating(!creating)}>
            {creating ? 'Cerrar' : 'Nueva solicitud'}
          </button>
        )}
      </div>
      <ErrorNote message={list.error} />
      {creating && <CreateForm companies={companies} onDone={() => { setCreating(false); list.reload() }} />}
      {!list.loading && items.length === 0 && <p className="muted">Aún no hay trabajos.</p>}
      <ul className="list">
        {items.map((w) => (
          <li key={w.id}>
            <span>
              <button className="btn link" onClick={() => setOpenId(w.id)}>
                <strong>{w.title}</strong>
              </button>{' '}
              <span className="muted">{w.company_name}{w.assignee_name ? ` · ${w.assignee_name}` : ''}</span>
            </span>
            <span>
              {w.priority !== 'normal' && <span className="badge warn">{WORK_PRIORITY_LABEL[w.priority]}</span>}{' '}
              <span className={`badge ${TONE[w.status]}`}>{WORK_STATUS_LABEL[w.status]}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function CreateForm({ companies, onDone }: { companies: Array<{ id: string; name: string }>; onDone: () => void }) {
  const [f, setF] = useState({ companyId: companies[0]?.id ?? '', title: '', description: '', location: '', priority: 'normal' as WorkPriority, dueOn: '', checklist: '', ref: '' })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (k: keyof typeof f, v: string) => setF({ ...f, [k]: v })
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await createWorkRequest({ ...f, dueOn: f.dueOn || null, checklist: f.checklist.split('\n').map((x) => x.trim()).filter(Boolean) })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error')
      setBusy(false)
    }
  }
  if (companies.length === 0) return <p className="muted">Primero da de alta una empresa externa.</p>
  return (
    <form className="card form" onSubmit={submit}>
      <ErrorNote message={error} />
      <label>Empresa externa <select value={f.companyId} onChange={(e) => set('companyId', e.target.value)}>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Título <input required minLength={3} maxLength={160} value={f.title} onChange={(e) => set('title', e.target.value)} /></label>
      <label>Descripción <textarea maxLength={4000} value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
      <label>Lugar <input maxLength={200} value={f.location} onChange={(e) => set('location', e.target.value)} /></label>
      <label>Prioridad <select value={f.priority} onChange={(e) => set('priority', e.target.value)}>{(Object.keys(WORK_PRIORITY_LABEL) as WorkPriority[]).map((p) => <option key={p} value={p}>{WORK_PRIORITY_LABEL[p]}</option>)}</select></label>
      <label>Fecha límite <input type="date" value={f.dueOn} onChange={(e) => set('dueOn', e.target.value)} /></label>
      <label>Puntos a revisar (uno por línea) <textarea value={f.checklist} onChange={(e) => set('checklist', e.target.value)} /></label>
      <label>Referencia (orden o folio) <input maxLength={100} value={f.ref} onChange={(e) => set('ref', e.target.value)} /></label>
      <button className="btn" disabled={busy}>Crear solicitud</button>
    </form>
  )
}

function WorkDetail({ work: w, tenantId, role, myMemberId, onBack, onChanged }: { work: WorkRequest; tenantId: string; role: WorkRole; myMemberId?: string; onBack: () => void; onChanged: () => void }) {
  const detail = useAsync(() => workDetail(w.id), [w.id, w.status, w.check_out_at])
  const canAssign = (role === 'staff_manage' || role === 'ext_admin') && (w.status === 'open' || w.status === 'assigned')
  const mine = !!myMemberId && w.assigned_member_id === myMemberId
  const canRun = mine && (role === 'ext_technician' || role === 'ext_admin')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      onChanged()
      detail.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error')
    } finally {
      setBusy(false)
    }
  }
  const d = detail.data
  return (
    <section>
      <button className="btn ghost" onClick={onBack}>← Volver</button>
      <h2>{w.title} <span className={`badge ${TONE[w.status]}`}>{WORK_STATUS_LABEL[w.status]}</span></h2>
      <p className="muted">{w.company_name}{w.location ? ` · ${w.location}` : ''}{w.external_ref ? ` · ${w.external_ref}` : ''}{w.due_on ? ` · límite ${w.due_on}` : ''}</p>
      {w.description && <p>{w.description}</p>}
      {w.checklist.length > 0 && <ul>{w.checklist.map((c, i) => <li key={i}>{c}</li>)}</ul>}
      <p>Asignado a: <strong>{w.assignee_name ?? 'nadie todavía'}</strong> · Entrada: {fmt(w.check_in_at)} · Salida: {fmt(w.check_out_at)}</p>
      <ErrorNote message={error ?? detail.error} />

      {canAssign && <AssignBox work={w} busy={busy} onAssign={(m) => act(() => assignWork(w.id, m))} />}

      {canRun && w.status === 'assigned' && (
        <button className="btn" disabled={busy} onClick={() => act(async () => workCheckIn(w.id, await currentPosition()))}>Registrar entrada</button>
      )}
      {canRun && w.status === 'in_progress' && !w.check_out_at && (
        <button className="btn" disabled={busy} onClick={() => act(async () => workCheckOut(w.id, await currentPosition()))}>Registrar salida</button>
      )}
      {canRun && (w.status === 'in_progress' || w.status === 'rework') && (
        <EvidenceUpload tenantId={tenantId} work={w} onUploaded={() => detail.reload()} />
      )}
      {canRun && ((w.status === 'in_progress' && w.check_out_at) || w.status === 'rework') && (
        <ReportForm work={w} busy={busy} onSubmit={(v) => act(() => submitWorkReport({ requestId: w.id, ...v }))} />
      )}

      {role === 'staff_manage' && w.status === 'submitted' && <ReviewBox busy={busy} onReview={(dec, note) => act(() => reviewWork(w.id, dec, note))} />}
      {role === 'staff_manage' && w.status !== 'completed' && w.status !== 'canceled' && <CancelBox busy={busy} onCancel={(n) => act(() => cancelWork(w.id, n))} />}

      {d && d.evidence.length > 0 && (
        <>
          <h3>Evidencias</h3>
          <ul className="list">
            {d.evidence.map((e) => (
              <li key={e.id}>
                <span>{e.file_name} <span className="muted">{e.caption}</span></span>
                <button className="btn ghost" onClick={async () => {
                  const tab = window.open('about:blank', '_blank')
                  try { const url = await evidenceUrl(e.file_path); if (tab) tab.location.href = url } catch (err) { tab?.close(); setError(err instanceof Error ? err.message : 'Error') }
                }}>Abrir</button>
              </li>
            ))}
          </ul>
        </>
      )}
      {d && d.reports.length > 0 && (
        <>
          <h3>Reportes</h3>
          {d.reports.map((r) => (
            <div key={r.id} className="card">
              <p><strong>Intento {r.attempt}</strong> · {fmt(r.submitted_at)} {r.decision && <span className={`badge ${r.decision === 'approved' ? 'ok' : 'bad'}`}>{r.decision === 'approved' ? 'Aprobado' : 'Con correcciones'}</span>}</p>
              <p>{r.summary}</p>
              <ul>{r.checklist.map((c, i) => <li key={i}>{c.done ? '✔' : '✘'} {c.text}</li>)}</ul>
              {r.review_note && <p className="muted">Revisión: {r.review_note}</p>}
              <p className="muted">Firmó: {r.signer_name}</p>
              <img className="sig-img" alt={`Firma de ${r.signer_name}`} src={r.signature_png} />
            </div>
          ))}
        </>
      )}
      {d && (
        <>
          <h3>Historial</h3>
          <ul className="list">
            {d.events.map((e) => (
              <li key={e.id}>
                <span>{EVENT_LABEL[e.kind] ?? e.kind}{e.note && e.kind !== 'assigned' ? ` — ${e.note}` : ''}</span>
                <span className="muted">{fmt(e.created_at)}{e.lat != null ? ` · ${e.lat.toFixed(4)}, ${e.lng?.toFixed(4)}` : ''}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}

function AssignBox({ work, busy, onAssign }: { work: WorkRequest; busy: boolean; onAssign: (member: string) => void }) {
  const people = useAsync(() => workAssignees(work.external_company_id), [work.external_company_id])
  const [pick, setPick] = useState('')
  const options = people.data ?? []
  return (
    <div className="card">
      <h3>Asignar</h3>
      <ErrorNote message={people.error} />
      <select aria-label="Persona" value={pick} onChange={(e) => setPick(e.target.value)}>
        <option value="">Elige a una persona…</option>
        {options.map((p) => <option key={p.member_id} value={p.member_id} disabled={!p.apt}>{p.name}{p.apt ? '' : ' (no Apto)'}</option>)}
      </select>{' '}
      <button className="btn" disabled={busy || !pick} onClick={() => onAssign(pick)}>Asignar</button>
    </div>
  )
}

function EvidenceUpload({ tenantId, work, onUploaded }: { tenantId: string; work: WorkRequest; onUploaded: () => void }) {
  const [caption, setCaption] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <div className="card">
      <h3>Agregar evidencia</h3>
      <ErrorNote message={error} />
      <input aria-label="Descripción de la evidencia" placeholder="Descripción (opcional)" maxLength={300} value={caption} onChange={(e) => setCaption(e.target.value)} />
      <input
        type="file"
        aria-label="Archivo de evidencia"
        accept="image/jpeg,image/png,application/pdf"
        capture="environment"
        disabled={busy}
        onChange={async (e) => {
          const file = e.target.files?.[0]
          if (!file) return
          setBusy(true)
          setError(null)
          try {
            await uploadEvidence({ tenantId, companyId: work.external_company_id, requestId: work.id, file, caption })
            setCaption('')
            onUploaded()
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Error')
          } finally {
            setBusy(false)
            e.target.value = ''
          }
        }}
      />
    </div>
  )
}

function ReportForm({ work, busy, onSubmit }: { work: WorkRequest; busy: boolean; onSubmit: (v: { summary: string; checklist: boolean[]; signer: string; signature: string }) => void }) {
  const [summary, setSummary] = useState('')
  const [done, setDone] = useState<boolean[]>(work.checklist.map(() => false))
  const [signer, setSigner] = useState('')
  const [signature, setSignature] = useState<string | null>(null)
  const ready = summary.trim().length >= 10 && signer.trim().length >= 2 && !!signature
  return (
    <form className="card form" onSubmit={(e) => { e.preventDefault(); if (signature) onSubmit({ summary, checklist: done, signer, signature }) }}>
      <h3>Reporte</h3>
      {work.checklist.map((c, i) => (
        <label key={i} className="inline"><input type="checkbox" checked={done[i]} onChange={(e) => setDone(done.map((v, j) => (j === i ? e.target.checked : v)))} /> {c}</label>
      ))}
      <label>Qué se hizo <textarea required minLength={10} maxLength={4000} value={summary} onChange={(e) => setSummary(e.target.value)} /></label>
      <label>Nombre de quien recibe el trabajo <input required minLength={2} maxLength={120} value={signer} onChange={(e) => setSigner(e.target.value)} /></label>
      <p className="muted">Firma de quien recibe:</p>
      <SignaturePad onChange={setSignature} />
      <button className="btn" disabled={busy || !ready}>Enviar reporte</button>
    </form>
  )
}

function ReviewBox({ busy, onReview }: { busy: boolean; onReview: (d: 'approved' | 'rejected', note: string) => void }) {
  const [note, setNote] = useState('')
  return (
    <div className="card">
      <h3>Revisión</h3>
      <input aria-label="Nota de revisión" placeholder="Qué corregir (obligatorio al pedir correcciones)" value={note} onChange={(e) => setNote(e.target.value)} />{' '}
      <button className="btn" disabled={busy} onClick={() => onReview('approved', note)}>Aprobar</button>{' '}
      <button className="btn ghost" disabled={busy || note.trim().length < 3} onClick={() => onReview('rejected', note)}>Pedir correcciones</button>
    </div>
  )
}

function CancelBox({ busy, onCancel }: { busy: boolean; onCancel: (note: string) => void }) {
  const [show, setShow] = useState(false)
  const [note, setNote] = useState('')
  if (!show) return <p><button className="btn ghost" onClick={() => setShow(true)}>Cancelar solicitud</button></p>
  return (
    <div className="card">
      <input aria-label="Motivo de cancelación" placeholder="Motivo" value={note} onChange={(e) => setNote(e.target.value)} />{' '}
      <button className="btn" disabled={busy || note.trim().length < 3} onClick={() => onCancel(note)}>Confirmar cancelación</button>
    </div>
  )
}
