import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react'
import { ErrorNote } from './Shell'
import { createThread, listMessages, listThreads, markThreadRead, postMessage, setThreadClosed, threadUnreadCounts } from '../lib/api'
import { useAuth } from '../lib/auth'
import { useAsync } from '../lib/useAsync'

interface Props {
  tenantId: string
  companies: Array<{ id: string; name: string }>
  /** staff = personal de la empresa; external = persona externa */
  mode: 'staff' | 'external'
  canWrite: boolean
  /** Solo un responsable externo (o el personal) puede elegir "para todo el equipo". */
  canChooseAudience: boolean
  canClose: boolean
}

export function MessagesPanel({ tenantId, companies, mode, canWrite, canChooseAudience, canClose }: Props) {
  const threads = useAsync(() => listThreads(tenantId), [tenantId])
  const unread = useAsync(() => threadUnreadCounts(), [tenantId])
  const [openId, setOpenId] = useState<string | null>(null)
  const [composing, setComposing] = useState(false)
  const names = new Map(companies.map((c) => [c.id, c.name]))
  const reload = () => {
    threads.reload()
    unread.reload()
  }
  const open = threads.data?.find((t) => t.id === openId)

  if (open) {
    return (
      <ThreadView
        key={open.id}
        thread={open}
        companyName={names.get(open.external_company_id) ?? 'Empresa externa'}
        mode={mode}
        canWrite={canWrite}
        canClose={canClose}
        onBack={() => {
          setOpenId(null)
          reload()
        }}
        onChanged={reload}
      />
    )
  }

  return (
    <section>
      <div className="row between">
        <h2>Mensajes</h2>
        {canWrite && (
          <button className="btn" onClick={() => setComposing(!composing)}>
            {composing ? 'Cancelar' : 'Nueva conversación'}
          </button>
        )}
      </div>
      <ErrorNote message={threads.error} />
      {composing && (
        <NewThread
          companies={companies}
          canChooseAudience={canChooseAudience}
          onCreated={(id) => {
            setComposing(false)
            reload()
            setOpenId(id)
          }}
        />
      )}
      {threads.data?.length === 0 && !composing && <p className="muted">Aún no hay conversaciones.</p>}
      <ul className="list">
        {(threads.data ?? []).map((t) => {
          const n = unread.data?.get(t.id) ?? 0
          return (
            <li key={t.id} className={`thread-item${n > 0 ? ' has-unread' : ''}`}>
              <button className="btn link" onClick={() => setOpenId(t.id)}>
                <strong>{t.subject}</strong>
                {n > 0 && <span className="unread-dot">{n}</span>}
                <div className="muted">
                  {mode === 'staff' ? `${names.get(t.external_company_id) ?? 'Empresa externa'} · ` : ''}
                  {t.audience === 'all' ? 'Para todo el equipo externo' : 'Solo responsables'} ·{' '}
                  {new Date(t.last_message_at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}
                </div>
              </button>
              {t.closed_at && <span className="badge">Cerrada</span>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function NewThread({ companies, canChooseAudience, onCreated }: { companies: Array<{ id: string; name: string }>; canChooseAudience: boolean; onCreated: (id: string) => void }) {
  const [company, setCompany] = useState(companies[0]?.id ?? '')
  const effectiveCompany = company || companies[0]?.id || ''
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [audience, setAudience] = useState<'leads' | 'all'>('leads')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      onCreated(await createThread(effectiveCompany, subject.trim(), audience, body.trim()))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la conversación.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card form" onSubmit={submit}>
      {companies.length > 1 && (
        <label>
          Empresa externa
          <select value={effectiveCompany} onChange={(e) => setCompany(e.target.value)}>
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Asunto
        <input value={subject} onChange={(e) => setSubject(e.target.value)} required minLength={2} maxLength={160} />
      </label>
      {canChooseAudience && (
        <label>
          ¿Quién la ve?
          <select value={audience} onChange={(e) => setAudience(e.target.value as 'leads' | 'all')}>
            <option value="leads">Solo los responsables de la empresa externa</option>
            <option value="all">Todo el equipo de la empresa externa</option>
          </select>
        </label>
      )}
      <label>
        Mensaje
        <textarea value={body} onChange={(e) => setBody(e.target.value)} required maxLength={4000} rows={4} />
      </label>
      <ErrorNote message={error} />
      <button className="btn" disabled={busy || !effectiveCompany}>
        Enviar
      </button>
    </form>
  )
}

function ThreadView(props: {
  thread: { id: string; subject: string; audience: 'leads' | 'all'; closed_at: string | null }
  companyName: string
  mode: 'staff' | 'external'
  canWrite: boolean
  canClose: boolean
  onBack: () => void
  onChanged: () => void
}) {
  const { session } = useAuth()
  const me = session?.user.id
  const msgs = useAsync(() => listMessages(props.thread.id), [props.thread.id])
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const endRef = useRef<HTMLDivElement>(null)

  // Al abrir se marca como leída; se refresca cada 30 s mientras está abierta.
  useEffect(() => {
    void markThreadRead(props.thread.id).then(props.onChanged).catch(() => undefined)
    const t = setInterval(msgs.reload, 30_000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.thread.id])
  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [msgs.data?.length])

  async function send(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await postMessage(props.thread.id, text.trim())
      setText('')
      msgs.reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo enviar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <button className="btn link" onClick={props.onBack}>
        ← Volver a mensajes
      </button>
      <div className="row between">
        <h2>{props.thread.subject}</h2>
        {props.canClose && (
          <button className="btn ghost" onClick={() => void setThreadClosed(props.thread.id, !props.thread.closed_at).then(props.onBack).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error'))}>
            {props.thread.closed_at ? 'Reabrir' : 'Cerrar conversación'}
          </button>
        )}
      </div>
      <p className="muted thread-meta">
        {props.companyName} · {props.thread.audience === 'all' ? 'visible para todo el equipo externo' : 'visible solo para responsables'}
        {props.thread.closed_at && <span className="badge">Cerrada</span>}
      </p>
      <ErrorNote message={msgs.error} />
      <div className="chat">
        {(msgs.data ?? []).map((m, i, all) => {
          const day = new Date(m.created_at).toLocaleDateString('es-MX', { dateStyle: 'long' })
          const prev = i > 0 ? new Date(all[i - 1].created_at).toLocaleDateString('es-MX', { dateStyle: 'long' }) : null
          return (
            <Fragment key={m.id}>
              {day !== prev && <div className="day-sep" role="separator"><span>{day}</span></div>}
              <div className={`bubble ${m.sender_id === me ? 'mine' : ''} side-${m.sender_side}`}>
                <div className="who">
                  {m.sender_name} · {m.sender_side === 'staff' ? 'Empresa' : 'Externo'} ·{' '}
                  {new Date(m.created_at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}
                </div>
                {m.body}
              </div>
            </Fragment>
          )
        })}
        <div ref={endRef} />
      </div>
      {props.thread.closed_at ? (
        <p className="muted">Esta conversación está cerrada.</p>
      ) : props.canWrite ? (
        <form className="form composer" onSubmit={send}>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim() && !busy) e.currentTarget.form?.requestSubmit() }}
            required
            maxLength={4000}
            rows={3}
            placeholder="Escribe tu respuesta…"
          />
          <p className="muted hint">Ctrl + Enter para enviar · {text.length}/4000</p>
          <ErrorNote message={error} />
          <button className="btn" disabled={busy || text.trim().length === 0}>
            Enviar
          </button>
        </form>
      ) : (
        <p className="muted">Tienes acceso de solo lectura.</p>
      )}
    </section>
  )
}
