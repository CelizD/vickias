import { useEffect, useRef, useState } from 'react'
import { SignaturePad } from './SignaturePad'
import { useAuth } from '../lib/auth'
import { buildStoragePath, validateFile } from '../lib/documents'
import { applyPending, type QueueItem } from '../lib/offlineQueue'
import { performAction, useWorkQueue } from '../lib/workActions'
import { ErrorNote } from './Shell'
import { WorkPermits } from './WorkPermits'
import {
  acceptWorkOffer, assignWork, cancelWork, createWorkRequest, currentPosition, declineWorkOffer, evidenceUrl,
  listMultiTenantWorkRequests, listWorkRequests, reviewWork, workAssignees, workDetail,
  addWorkComment,
} from '../lib/api'
import {
  MAINTENANCE_KIND_LABEL, OFFER_STATUS_LABEL, WORK_PRIORITY_LABEL, WORK_STATUS_LABEL,
  type ExternalMembership, type MaintenanceKind, type WorkPriority, type WorkRequest,
} from '../lib/types'
import { useAsync } from '../lib/useAsync'

export type WorkRole = 'staff_manage' | 'staff_view' | 'ext_admin' | 'ext_technician' | 'ext_viewer'

const TONE: Record<string, string> = { completed: 'ok', canceled: 'bad', rework: 'bad', submitted: 'warn', in_progress: '', assigned: '', open: 'warn' }
const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' }) : '—')
const EVENT_LABEL: Record<string, string> = {
  created: 'Solicitud creada', offer_accepted: 'Orden aceptada', offer_declined: 'Orden rechazada',
  assigned: 'Asignada', check_in: 'Entrada registrada', check_out: 'Salida registrada', evidence: 'Evidencia agregada',
  comment: 'Comentario', qss_comment: 'Comentario desde QSS', report_submitted: 'Reporte enviado', review_approved: 'Aprobado', review_rejected: 'Corrección solicitada', canceled: 'Cancelada',
}

type WorkFilter = 'all' | 'pending' | 'preventive' | 'corrective'

interface Props {
  tenantId: string
  role: WorkRole
  companies: Array<{ id: string; name: string }>
  /** Para personas externas: su propio registro de miembro (para saber qué trabajos son suyos). */
  myMemberId?: string
  /** Si el contratista atiende a varios clientes, permite ver todas sus órdenes juntas. */
  allMemberships?: ExternalMembership[]
}

export function WorkPanel({ tenantId, role, companies, myMemberId, allMemberships }: Props) {
  const { session } = useAuth()
  const userId = session?.user.id
  const multiClient = Boolean(allMemberships && allMemberships.length > 1)
  const [scopeAll, setScopeAll] = useState(false)
  const [filter, setFilter] = useState<WorkFilter>('all')
  const [viewMode, setViewMode] = useState<'list' | 'calendar'>('list')
  const list = useAsync(
    () =>
      scopeAll && allMemberships && allMemberships.length > 1
        ? listMultiTenantWorkRequests(allMemberships.map((m) => m.tenant))
        : listWorkRequests(tenantId),
    [tenantId, scopeAll, allMemberships?.length],
  )
  const queue = useWorkQueue(userId)
  const [creating, setCreating] = useState(false)
  const pendingCount = queue.items.length
  // Al sincronizar (la cola se vacía o baja) se recarga la lista para ver lo que ya confirmó el servidor.
  const lastCount = useRef(pendingCount)
  useEffect(() => {
    if (pendingCount < lastCount.current) list.reload()
    lastCount.current = pendingCount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingCount])
  const [openId, setOpenId] = useState<string | null>(null)
  const items = list.data ?? []
  const filtered = items.filter((w) => {
    if (filter === 'pending') return w.offer_status === 'pending' && w.status !== 'canceled' && w.status !== 'completed'
    if (filter === 'preventive') return w.maintenance_kind === 'preventive'
    if (filter === 'corrective') return w.maintenance_kind === 'corrective'
    return true
  })
  const pendingOfferCount = items.filter((w) => w.offer_status === 'pending' && w.status !== 'canceled' && w.status !== 'completed').length
  const open = items.find((w) => w.id === openId) ?? null

  if (open) {
    const openMember = scopeAll && allMemberships
      ? allMemberships.find((m) => m.tenant.id === open.tenant_id && m.company.id === open.external_company_id)
      : undefined
    return (
      <WorkDetail
        key={open.id}
        work={open}
        tenantId={open.tenant_id ?? tenantId}
        role={openMember?.role ?? role}
        myMemberId={openMember?.id ?? myMemberId}
        userId={userId}
        queue={queue}
        onBack={() => setOpenId(null)}
        onChanged={list.reload}
      />
    )
  }

  const byDate = new Map<string, WorkRequest[]>()
  if (viewMode === 'calendar') {
    for (const w of filtered) {
      const k = w.due_on ?? 'Sin fecha programada'
      byDate.set(k, [...(byDate.get(k) ?? []), w])
    }
  }
  const calendarKeys = [...byDate.keys()].sort((a, b) => {
    if (a === 'Sin fecha programada') return 1
    if (b === 'Sin fecha programada') return -1
    return a.localeCompare(b)
  })

  const renderItem = (w: WorkRequest) => (
    <li key={w.id} className={`work-item st-${w.status}`}>
      <span>
        <button className="btn link" onClick={() => setOpenId(w.id)}>
          <strong>{w.title}</strong>
        </button>{' '}
        <span className="muted">
          {w.tenant_name ? `${w.tenant_name} · ` : ''}
          {w.company_name}
          {w.equipment_label ? ` · ${w.equipment_label}` : ''}
          {w.assignee_name ? ` · ${w.assignee_name}` : ''}
          {w.due_on ? ` · ${w.due_on}` : ''}
        </span>
      </span>
      <span>
        {w.maintenance_kind && w.maintenance_kind !== 'general' && (
          <><span className="badge">{MAINTENANCE_KIND_LABEL[w.maintenance_kind]}</span>{' '}</>
        )}
        {w.offer_status === 'pending' && w.status !== 'canceled' && (
          <><span className="badge warn">{OFFER_STATUS_LABEL.pending}</span>{' '}</>
        )}
        {w.offer_status === 'declined' && (
          <><span className="badge bad">{OFFER_STATUS_LABEL.declined}</span>{' '}</>
        )}
        {w.priority !== 'normal' && <><span className="badge warn">{WORK_PRIORITY_LABEL[w.priority]}</span>{' '}</>}
        <span className={`badge ${TONE[w.status]}`}>{WORK_STATUS_LABEL[w.status]}</span>
      </span>
    </li>
  )

  return (
    <section>
      <SyncStatus queue={queue} />
      <div className="row between">
        <h2>Trabajos</h2>
        <div className="row">
          {multiClient && (
            <button type="button" className="btn ghost" onClick={() => setScopeAll((v) => !v)}>
              {scopeAll ? 'Solo este cliente' : 'Todos los clientes'}
            </button>
          )}
          <button type="button" className="btn ghost" onClick={() => setViewMode((v) => (v === 'list' ? 'calendar' : 'list'))}>
            {viewMode === 'list' ? 'Calendario' : 'Lista'}
          </button>
          {role === 'staff_manage' && (
            <button className="btn" onClick={() => setCreating(!creating)}>
              {creating ? 'Cerrar' : 'Nueva solicitud'}
            </button>
          )}
        </div>
      </div>
      <div className="tabs" role="tablist" aria-label="Filtrar trabajos">
        <button type="button" role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>
          Todos ({items.length})
        </button>
        {pendingOfferCount > 0 && (
          <button type="button" role="tab" aria-selected={filter === 'pending'} className={filter === 'pending' ? 'active' : ''} onClick={() => setFilter('pending')}>
            Por aceptar ({pendingOfferCount})
          </button>
        )}
        <button type="button" role="tab" aria-selected={filter === 'preventive'} className={filter === 'preventive' ? 'active' : ''} onClick={() => setFilter('preventive')}>
          Preventivo
        </button>
        <button type="button" role="tab" aria-selected={filter === 'corrective'} className={filter === 'corrective' ? 'active' : ''} onClick={() => setFilter('corrective')}>
          Correctivo
        </button>
      </div>
      <ErrorNote message={list.error} />
      {creating && <CreateForm companies={companies} onDone={() => { setCreating(false); list.reload() }} />}
      {!list.loading && filtered.length === 0 && <p className="muted">Aún no hay trabajos.</p>}
      {viewMode === 'list' ? (
        <ul className="list">{filtered.map(renderItem)}</ul>
      ) : (
        calendarKeys.map((dateKey) => (
          <div key={dateKey} className="card">
            <h3>{dateKey}</h3>
            <ul className="list">{(byDate.get(dateKey) ?? []).map(renderItem)}</ul>
          </div>
        ))
      )}
    </section>
  )
}

function CreateForm({ companies, onDone }: { companies: Array<{ id: string; name: string }>; onDone: () => void }) {
  const [f, setF] = useState({
    companyId: companies[0]?.id ?? '', title: '', description: '', location: '',
    priority: 'normal' as WorkPriority, maintenanceKind: 'general' as MaintenanceKind, equipmentLabel: '',
    dueOn: '', checklist: '', ref: '', offerPending: false,
  })
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const companyId = f.companyId || companies[0]?.id || ''
  const set = (k: keyof typeof f, v: string | boolean) => setF({ ...f, [k]: v })
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await createWorkRequest({
        companyId, title: f.title, description: f.description, location: f.location,
        priority: f.priority, dueOn: f.dueOn || null,
        checklist: f.checklist.split('\n').map((x) => x.trim()).filter(Boolean),
        ref: f.ref,
        maintenanceKind: f.maintenanceKind,
        equipmentLabel: f.equipmentLabel,
        offerPending: f.offerPending,
      })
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
      <label>Empresa externa <select value={companyId} onChange={(e) => set('companyId', e.target.value)}>{companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
      <label>Título <input required minLength={3} maxLength={160} value={f.title} onChange={(e) => set('title', e.target.value)} /></label>
      <label>
        Tipo de mantenimiento
        <select value={f.maintenanceKind} onChange={(e) => set('maintenanceKind', e.target.value)}>
          {(Object.keys(MAINTENANCE_KIND_LABEL) as MaintenanceKind[]).map((k) => <option key={k} value={k}>{MAINTENANCE_KIND_LABEL[k]}</option>)}
        </select>
      </label>
      <label>Equipo (opcional) <input maxLength={260} placeholder="Ej. COMP-01 Compresor principal" value={f.equipmentLabel} onChange={(e) => set('equipmentLabel', e.target.value)} /></label>
      <label>Descripción <textarea maxLength={4000} value={f.description} onChange={(e) => set('description', e.target.value)} /></label>
      <label>Lugar <input maxLength={200} value={f.location} onChange={(e) => set('location', e.target.value)} /></label>
      <label>Prioridad <select value={f.priority} onChange={(e) => set('priority', e.target.value)}>{(Object.keys(WORK_PRIORITY_LABEL) as WorkPriority[]).map((p) => <option key={p} value={p}>{WORK_PRIORITY_LABEL[p]}</option>)}</select></label>
      <label>Fecha límite <input type="date" value={f.dueOn} onChange={(e) => set('dueOn', e.target.value)} /></label>
      <label>Puntos a revisar (uno por línea) <textarea value={f.checklist} onChange={(e) => set('checklist', e.target.value)} /></label>
      <label>Referencia (orden o folio) <input maxLength={100} value={f.ref} onChange={(e) => set('ref', e.target.value)} /></label>
      <label className="inline">
        <input type="checkbox" checked={f.offerPending} onChange={(e) => set('offerPending', e.target.checked)} />
        Pedir confirmación del contratista (aceptar o rechazar)
      </label>
      <button className="btn" disabled={busy}>Crear solicitud</button>
    </form>
  )
}

type Queue = ReturnType<typeof useWorkQueue>

function SyncStatus({ queue }: { queue: Queue }) {
  const pending = queue.items.filter((i) => i.state === 'pending').length
  const failed = queue.items.filter((i) => i.state === 'failed')
  if (queue.online && pending === 0 && failed.length === 0) return null
  return (
    <div className={`banner ${failed.length ? 'bad' : 'warn'}`} role="status">
      {!queue.online && <p>Sin conexión. Puedes seguir trabajando: lo que hagas se guarda en este dispositivo y se enviará solo al volver la señal.</p>}
      {pending > 0 && <p>{pending} acción(es) pendientes de enviar. {queue.online && <button className="btn" onClick={queue.flush}>Enviar ahora</button>}</p>}
      {failed.map((f) => (
        <p key={f.id}>
          No se pudo enviar «{KIND_LABEL[f.kind]}»: {f.error}{' '}
          <button className="btn" onClick={() => void queue.retry(f.id)}>Reintentar</button>{' '}
          <button className="btn ghost" onClick={() => void queue.discard(f.id)}>Descartar</button>
        </p>
      ))}
    </div>
  )
}

const KIND_LABEL: Record<QueueItem['kind'], string> = { check_in: 'entrada', check_out: 'salida', evidence: 'evidencia', report: 'reporte' }

function WorkDetail({ work: base, tenantId, role, myMemberId, userId, queue, onBack, onChanged }: { work: WorkRequest; tenantId: string; role: WorkRole; myMemberId?: string; userId?: string; queue: Queue; onBack: () => void; onChanged: () => void }) {
  const view = applyPending(base, queue.items)
  const w = view.work
  const detail = useAsync(() => workDetail(base.id), [base.id, base.status, base.check_out_at])
  const record = (kind: QueueItem['kind'], extra: Partial<QueueItem> = {}) => {
    if (!userId) throw new Error('Sesión expirada.')
    return performAction({ userId, workId: base.id, tenantId, companyId: base.external_company_id, kind, at: new Date().toISOString(), pos: null, ...extra })
  }
  const canAssign = (role === 'staff_manage' || role === 'ext_admin') && (w.status === 'open' || w.status === 'assigned')
  const mine = !!myMemberId && w.assigned_member_id === myMemberId
  const canComment = role === 'staff_manage' || role === 'ext_admin' || (role === 'ext_technician' && mine)
  const canRun = mine && (role === 'ext_technician' || role === 'ext_admin')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [notice, setNotice] = useState<string | null>(null)
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const r = await fn()
      if (r === 'queued') setNotice('Guardado en este dispositivo. Se enviará solo cuando haya señal.')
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
      <div className="card work-head">
      <h2>
        {w.title}{' '}
        {w.maintenance_kind && w.maintenance_kind !== 'general' && <><span className="badge">{MAINTENANCE_KIND_LABEL[w.maintenance_kind]}</span>{' '}</>}
        {w.offer_status === 'pending' && w.status !== 'canceled' && <><span className="badge warn">{OFFER_STATUS_LABEL.pending}</span>{' '}</>}
        {w.offer_status === 'declined' && <><span className="badge bad">{OFFER_STATUS_LABEL.declined}</span>{' '}</>}
        <span className={`badge ${TONE[w.status]}`}>{WORK_STATUS_LABEL[w.status]}</span>
      </h2>
      <p className="muted">
        {w.tenant_name ? `${w.tenant_name} · ` : ''}
        {w.company_name}
        {w.equipment_label ? ` · Equipo: ${w.equipment_label}` : ''}
        {w.location ? ` · ${w.location}` : ''}
        {w.external_ref ? ` · ${w.external_ref}` : ''}
        {w.due_on ? ` · límite ${w.due_on}` : ''}
      </p>
      {w.description && <p>{w.description}</p>}
      {w.offer_status === 'declined' && w.declined_reason && (
        <p className="banner bad" role="status">Orden rechazada: {w.declined_reason}</p>
      )}
      {w.checklist.length > 0 && <ul className="checklist">{w.checklist.map((c, i) => <li key={i}>{c}</li>)}</ul>}
      <p className="facts">Asignado a: <strong>{w.assignee_name ?? 'nadie todavía'}</strong> · Entrada: {fmt(w.check_in_at)} · Salida: {fmt(w.check_out_at)}</p>
      </div>
      <ErrorNote message={error ?? (queue.online ? detail.error : null)} />
      {notice && <p className="banner warn" role="status">{notice}</p>}
      <SyncStatus queue={queue} />
      {view.pending.filter((p) => p.kind === 'evidence').length > 0 && <p className="muted">{view.pending.filter((p) => p.kind === 'evidence').length} evidencia(s) esperando para subir.</p>}

      {w.offer_status === 'pending' && w.status !== 'completed' && w.status !== 'canceled' && (role === 'ext_admin' || role === 'ext_technician') && (
        <OfferResponseBox
          busy={busy}
          canDecline={role === 'ext_admin'}
          onAccept={() => act(() => acceptWorkOffer(w.id))}
          onDecline={(reason) => act(() => declineWorkOffer(w.id, reason))}
        />
      )}

      {canAssign && <AssignBox work={w} busy={busy} onAssign={(m) => act(() => assignWork(w.id, m))} />}

      {canRun && w.status === 'assigned' && (
        <button className="btn" disabled={busy} onClick={() => act(async () => record('check_in', { pos: await currentPosition() }))}>Registrar entrada</button>
      )}
      {canRun && w.status === 'in_progress' && !w.check_out_at && (
        <button className="btn" disabled={busy} onClick={() => act(async () => record('check_out', { pos: await currentPosition() }))}>Registrar salida</button>
      )}
      <WorkPermits work={w} canManage={role === 'staff_manage'} canRequest={canRun} onChanged={onChanged} />

      {canRun && (w.status === 'in_progress' || w.status === 'rework') && (
        <EvidenceUpload tenantId={tenantId} work={w} onAdd={(e) => act(() => record('evidence', { evidence: e }))} />
      )}
      {canRun && ((w.status === 'in_progress' && w.check_out_at) || w.status === 'rework') && (
        <ReportForm work={w} busy={busy} onSubmit={(v) => act(() => record('report', { report: v }))} />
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
                  if (tab) tab.opener = null
                  try {
                    const url = await evidenceUrl(e.file_path)
                    if (tab) tab.location.href = url
                    else window.location.assign(url)
                  } catch (err) {
                    tab?.close()
                    setError(err instanceof Error ? err.message : 'Error')
                  }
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
          {canComment && w.status !== 'canceled' && <CommentBox busy={busy} onSend={(text) => act(() => addWorkComment(base.id, text))} />}
        </>
      )}
    </section>
  )
}

function CommentBox({ busy, onSend }: { busy: boolean; onSend: (text: string) => Promise<unknown> }) {
  const [text, setText] = useState('')
  return (
    <form className="form comment-box" onSubmit={(e) => { e.preventDefault(); void onSend(text.trim()).then(() => setText('')) }}>
      <label>
        Agregar un comentario
        <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={1000} rows={2} />
      </label>
      <button className="btn" disabled={busy || text.trim().length === 0}>Comentar</button>
    </form>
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

function EvidenceUpload({ tenantId, work, onAdd }: { tenantId: string; work: WorkRequest; onAdd: (e: NonNullable<QueueItem['evidence']>) => Promise<unknown> }) {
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
        disabled={busy}
        onChange={async (e) => {
          const input = e.target
          const file = input.files?.[0]
          if (!file) return
          setBusy(true)
          setError(null)
          try {
            const check = await validateFile(file)
            if (!check.ok) throw new Error(check.error)
            await onAdd({
              path: buildStoragePath(tenantId, work.external_company_id, file.name, crypto.randomUUID()),
              name: file.name, mime: check.mime, size: file.size, caption, bytes: await file.arrayBuffer(),
            })
            setCaption('')
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Error')
          } finally {
            setBusy(false)
            input.value = ''
          }
        }}
      />
    </div>
  )
}

function ReportForm({ work, busy, onSubmit }: { work: WorkRequest; busy: boolean; onSubmit: (v: { summary: string; checklist: boolean[]; signer: string; signature: string; clientId: string }) => void }) {
  // Un mismo reporte conserva su identificador: si se reenvía, el servidor no lo duplica.
  const clientId = useRef(crypto.randomUUID()).current
  const [summary, setSummary] = useState('')
  const [done, setDone] = useState<boolean[]>(work.checklist.map(() => false))
  const [signer, setSigner] = useState('')
  const [signature, setSignature] = useState<string | null>(null)
  const ready = summary.trim().length >= 10 && signer.trim().length >= 2 && !!signature
  return (
    <form className="card form" onSubmit={(e) => { e.preventDefault(); if (signature) onSubmit({ summary, checklist: done, signer, signature, clientId }) }}>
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

function OfferResponseBox({
  busy,
  canDecline,
  onAccept,
  onDecline,
}: {
  busy: boolean
  canDecline: boolean
  onAccept: () => void
  onDecline: (reason: string) => void
}) {
  const [declining, setDeclining] = useState(false)
  const [reason, setReason] = useState('')
  return (
    <div className="card">
      <h3>Orden ofrecida</h3>
      <p className="muted">Confirma si tu equipo puede atender esta orden de mantenimiento.</p>
      {!declining ? (
        <div className="row">
          <button type="button" className="btn" disabled={busy} onClick={onAccept}>Aceptar orden</button>
          {canDecline && (
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setDeclining(true)}>Rechazar</button>
          )}
        </div>
      ) : (
        <div className="form">
          <label>
            Motivo del rechazo
            <input aria-label="Motivo del rechazo" placeholder="Ej. Sin disponibilidad esta semana" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <div className="row">
            <button type="button" className="btn" disabled={busy || reason.trim().length < 3} onClick={() => onDecline(reason)}>Confirmar rechazo</button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setDeclining(false)}>Volver</button>
          </div>
        </div>
      )}
    </div>
  )
}
