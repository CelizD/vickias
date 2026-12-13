import { useState, type FormEvent } from 'react'
import { ErrorNote } from './Shell'
import {
  acknowledgeAnnouncement,
  announcementAckRows,
  archiveAnnouncement,
  listAnnouncements,
  listExternalPeople,
  myAcknowledgedIds,
  publishAnnouncement,
} from '../lib/api'
import { useAuth } from '../lib/auth'
import type { Announcement, Severity } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const SEV_LABEL: Record<Severity, string> = { info: 'Informativo', important: 'Importante', safety: 'Seguridad' }
const SEV_TONE: Record<Severity, string> = { info: '', important: 'warn', safety: 'bad' }

export function AnnouncementsPanel(props: {
  tenantId: string
  mode: 'staff' | 'external'
  canPublish: boolean
  /** Solo responsables y técnicos firman el acuse; los lectores no. */
  canAck: boolean
  companies: Array<{ id: string; name: string }>
}) {
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  const list = useAsync(() => listAnnouncements(props.tenantId), [props.tenantId])
  const acked = useAsync(() => (props.mode === 'external' ? myAcknowledgedIds(userId) : Promise.resolve(new Set<string>())), [props.mode, userId])
  const rows = useAsync(() => (props.mode === 'staff' ? announcementAckRows(props.tenantId) : Promise.resolve([])), [props.mode, props.tenantId])
  const people = useAsync(() => (props.mode === 'staff' ? listExternalPeople(props.tenantId) : Promise.resolve([])), [props.mode, props.tenantId])
  const [composing, setComposing] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const reload = () => {
    list.reload()
    acked.reload()
    rows.reload()
  }
  const act = (fn: () => Promise<void>) =>
    fn()
      .then(() => {
        setError(null)
        reload()
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error'))

  const nameOf = (uid: string) => people.data?.find((p) => p.user_id === uid)?.name ?? 'Persona'
  const companyOf = (id: string) => props.companies.find((c) => c.id === id)?.name ?? ''
  const visible = (list.data ?? []).filter((a) => props.mode === 'staff' || !a.archived_at)

  return (
    <section>
      <div className="row between">
        <h2>Comunicados</h2>
        {props.canPublish && (
          <button className="btn" onClick={() => setComposing(!composing)}>
            {composing ? 'Cancelar' : 'Nuevo comunicado'}
          </button>
        )}
      </div>
      <ErrorNote message={error ?? list.error} />
      {composing && (
        <PublishForm
          tenantId={props.tenantId}
          companies={props.companies}
          onDone={() => {
            setComposing(false)
            reload()
          }}
        />
      )}
      {visible.length === 0 && <p className="muted">No hay comunicados.</p>}
      <ul className="cards">
        {visible.map((a) => {
          const ackRows = (rows.data ?? []).filter((r) => r.announcement_id === a.id)
          const done = ackRows.filter((r) => r.acknowledged_at).length
          const mine = acked.data?.has(a.id) ?? false
          const needsMine = props.mode === 'external' && a.requires_ack && props.canAck && !mine
          return (
            <li key={a.id} className={`card announcement sev-${a.severity}`}>
              <div className="row between">
                <div>
                  <strong>{a.title}</strong> <span className={`badge ${SEV_TONE[a.severity]}`}>{SEV_LABEL[a.severity]}</span>{' '}
                  {a.archived_at && <span className="badge">Archivado</span>}
                  <div className="muted">
                    {new Date(a.published_at).toLocaleDateString('es-MX')}
                    {a.ack_due_on ? ` · firmar antes del ${a.ack_due_on}` : ''}
                    {a.target === 'companies' ? ' · dirigido a empresas específicas' : ''}
                  </div>
                </div>
                {props.mode === 'staff' && a.requires_ack && (
                  <button className="btn ghost" onClick={() => setOpenId(openId === a.id ? null : a.id)}>
                    {done}/{ackRows.length} firmaron
                  </button>
                )}
              </div>
              <p className="pre ann-body">{a.body}</p>
              {needsMine && (
                <button className="btn" onClick={() => void act(() => acknowledgeAnnouncement(a.id))}>
                  Enterado
                </button>
              )}
              {props.mode === 'external' && a.requires_ack && props.canAck && mine && <span className="badge ok">Ya firmaste</span>}
              {props.mode === 'staff' && openId === a.id && (
                <div className="detail">
                  <ul className="list">
                    {ackRows.map((r) => (
                      <li key={r.user_id}>
                        <span>
                          {nameOf(r.user_id)} <span className="muted">· {companyOf(r.external_company_id)}</span>
                        </span>
                        <span className={`badge ${r.acknowledged_at ? 'ok' : 'bad'}`}>
                          {r.acknowledged_at ? `Firmó ${new Date(r.acknowledged_at).toLocaleDateString('es-MX')}` : 'Pendiente'}
                        </span>
                      </li>
                    ))}
                    {ackRows.length === 0 && <li className="muted">No hay destinatarios activos.</li>}
                  </ul>
                </div>
              )}
              {props.mode === 'staff' && props.canPublish && !a.archived_at && (
                <button className="btn ghost" onClick={() => void act(() => archiveAnnouncement(a.id))}>
                  Archivar
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function PublishForm({ tenantId, companies, onDone }: { tenantId: string; companies: Array<{ id: string; name: string }>; onDone: () => void }) {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [severity, setSeverity] = useState<Severity>('info')
  const [requiresAck, setRequiresAck] = useState(true)
  const [due, setDue] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const today = new Date().toISOString().slice(0, 10)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await publishAnnouncement({ tenantId, title: title.trim(), body: body.trim(), severity, requiresAck, ackDueOn: due || null, companyIds: picked })
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo publicar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card form" onSubmit={submit}>
      <label>
        Título
        <input value={title} onChange={(e) => setTitle(e.target.value)} required minLength={3} maxLength={160} />
      </label>
      <label>
        Mensaje
        <textarea value={body} onChange={(e) => setBody(e.target.value)} required maxLength={5000} rows={5} />
      </label>
      <label>
        Importancia
        <select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
          {(Object.keys(SEV_LABEL) as Severity[]).map((s) => (
            <option key={s} value={s}>
              {SEV_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      <label className="check">
        <input type="checkbox" checked={requiresAck} onChange={(e) => setRequiresAck(e.target.checked)} /> Pedir acuse de lectura («Enterado»)
      </label>
      {requiresAck && (
        <label>
          Fecha límite para firmar (opcional)
          <input type="date" min={today} value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
      )}
      <fieldset>
        <legend className="muted">Dirigido a (sin marcar = todas las empresas externas)</legend>
        {companies.map((c) => (
          <label key={c.id} className="check">
            <input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id))} /> {c.name}
          </label>
        ))}
      </fieldset>
      <ErrorNote message={error} />
      <button className="btn" disabled={busy}>
        Publicar y avisar
      </button>
    </form>
  )
}

export type { Announcement }
