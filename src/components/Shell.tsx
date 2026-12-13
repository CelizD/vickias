import type { ReactNode } from 'react'
import { useState } from 'react'
import { exportMyData } from '../lib/api'
import { ProfilePanel } from './ProfilePanel'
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

export function ErrorNote({ message }: { message: string | null }) {
  return message ? (
    <p className="error" role="alert">
      {message}
    </p>
  ) : null
}
