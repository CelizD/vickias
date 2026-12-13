import type { FormEvent, ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { exportMyData, getMyProfile, updateMyName } from '../lib/api'
import { useAuth } from '../lib/auth'

export function Shell({ title, subtitle, right, children }: { title: string; subtitle?: string; right?: ReactNode; children: ReactNode }) {
  const { session, signOut } = useAuth()
  const [exportError, setExportError] = useState<string | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  async function download() {
    setExportError(null)
    try {
      const blob = new Blob([JSON.stringify(await exportMyData(), null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'mis-datos.json'
      a.click()
      URL.revokeObjectURL(url)
    } catch {
      setExportError('No se pudieron descargar tus datos. Intenta de nuevo.')
    }
  }
  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <strong>QSS Communication</strong>
          {subtitle ? <span className="muted"> · {subtitle}</span> : null}
        </div>
        <div className="topbar-right">
          {right}
          <button className="btn ghost" onClick={() => setProfileOpen((v) => !v)}>Mi perfil</button>
          <span className="muted">{session?.user.email}</span>
          <button className="btn ghost" onClick={() => void download()}>
            Descargar mis datos
          </button>
          <button className="btn ghost" onClick={() => void signOut()}>
            Salir
          </button>
        </div>
      </header>
      <main className="content">
        <ErrorNote message={exportError} />
        {profileOpen ? <ProfilePanel onClose={() => setProfileOpen(false)} /> : null}
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  )
}

function ProfilePanel({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    let alive = true
    getMyProfile()
      .then((p) => { if (alive) { setEmail(p.email); setName(p.fullName); setLoaded(true) } })
      .catch(() => { if (alive) setMsg({ ok: false, text: 'No se pudo cargar tu perfil.' }) })
    return () => { alive = false }
  }, [])
  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      await updateMyName(name)
      setMsg({ ok: true, text: 'Perfil guardado.' })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'No se pudo guardar.' })
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card" aria-label="Mi perfil">
      <h2>Mi perfil</h2>
      <form onSubmit={(e) => void save(e)}>
        <label>
          Correo
          <input value={email} readOnly disabled />
        </label>
        <label>
          Nombre completo
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} disabled={!loaded} />
        </label>
        {msg ? <p className={msg.ok ? 'muted' : 'error'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</p> : null}
        <button className="btn" disabled={busy || !loaded}>Guardar</button>{' '}
        <button type="button" className="btn ghost" onClick={onClose}>Cerrar</button>
      </form>
    </section>
  )
}

export function ErrorNote({ message }: { message: string | null }) {
  return message ? (
    <p className="error" role="alert">
      {message}
    </p>
  ) : null
}
