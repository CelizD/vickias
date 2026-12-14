import { useCallback, useEffect, useRef, useState } from 'react'
import { getEmailEnabled, listNotifications, markNotificationsRead, setEmailEnabled } from '../lib/api'
import { useAuth } from '../lib/auth'
import { disablePush, enablePush, pushState, type PushState } from '../lib/push'
import type { AppNotification } from '../lib/types'
import { BellIcon } from './Icons'

export type NavTarget = 'messages' | 'announcements' | 'documents' | 'work'

/** Campana con avisos dentro de la app. Se actualiza cada minuto y al abrirse. */
export function NotificationsBell({ onNavigate }: { onNavigate: (target: NavTarget) => void }) {
  const { session } = useAuth()
  const userId = session?.user.id
  const [items, setItems] = useState<AppNotification[]>([])
  const [open, setOpen] = useState(false)
  const [emailOn, setEmailOn] = useState(true)
  const wrapRef = useRef<HTMLDivElement>(null)

  const refresh = useCallback(() => {
    listNotifications()
      .then(setItems)
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 60_000)
    return () => clearInterval(t)
  }, [refresh])

  useEffect(() => {
    if (open && userId) void getEmailEnabled(userId).then(setEmailOn).catch(() => undefined)
  }, [open, userId])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    const onClick = (e: MouseEvent) => { if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onClick)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onClick)
    }
  }, [open])

  const unread = items.filter((n) => !n.read_at)

  return (
    <div className="bell" ref={wrapRef}>
      <button
        type="button"
        className="icon-btn bell-btn"
        aria-label={`Notificaciones${unread.length ? `, ${unread.length} sin leer` : ''}`}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open)
          if (!open) refresh()
        }}
      >
        <BellIcon size={20} />
        {unread.length > 0 && <span className="count">{unread.length > 9 ? '9+' : unread.length}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Notificaciones">
          <div className="row between">
            <strong>Notificaciones</strong>
            {unread.length > 0 && (
              <button
                className="btn link"
                onClick={() => void markNotificationsRead(unread.map((n) => n.id)).then(refresh).catch(() => undefined)}
              >
                Marcar todo como leído
              </button>
            )}
          </div>
          {items.length === 0 && <p className="muted">No tienes notificaciones.</p>}
          <ul className="plain-list">
            {items.map((n) => (
              <li key={n.id} className={n.read_at ? '' : 'unread'}>
                <button
                  className="btn link"
                  onClick={() => {
                    void markNotificationsRead([n.id]).then(refresh).catch(() => undefined)
                    setOpen(false)
                    onNavigate(n.target)
                  }}
                >
                  <strong>{n.title}</strong>
                  {n.body && <span className="muted"> {n.body.slice(0, 90)}</span>}
                  <span className="muted"> · {new Date(n.created_at).toLocaleString('es-MX', { dateStyle: 'short', timeStyle: 'short' })}</span>
                </button>
              </li>
            ))}
          </ul>
          {userId && (
            <label className="check">
              <input
                type="checkbox"
                checked={emailOn}
                onChange={(e) => {
                  const next = e.target.checked
                  setEmailOn(next)
                  void setEmailEnabled(userId, next).catch(() => setEmailOn(!next))
                }}
              />
              Recibir también por correo
            </label>
          )}
          <PushToggle />
        </div>
      )}
    </div>
  )
}

/** Avisos en el teléfono o computadora (aunque la app esté cerrada). Solo aparece si el servidor tiene push configurado. */
function PushToggle() {
  const [state, setState] = useState<PushState>('unsupported')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void pushState().then(setState).catch(() => setState('unsupported'))
  }, [])
  if (state === 'unsupported') return null
  return (
    <div>
      <label className="check">
        <input
          type="checkbox"
          checked={state === 'on'}
          disabled={state === 'denied'}
          onChange={async (e) => {
            setError(null)
            try {
              setState(e.target.checked ? await enablePush() : await disablePush())
            } catch (err) {
              setError(err instanceof Error ? err.message : 'No se pudo cambiar.')
            }
          }}
        />
        Avisos en este dispositivo
      </label>
      {state === 'denied' && <p className="muted">Bloqueaste las notificaciones en el navegador; actívalas en sus ajustes.</p>}
      {error && <p className="error">{error}</p>}
    </div>
  )
}
