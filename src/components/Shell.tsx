import type { ReactNode } from 'react'
import { useAuth } from '../lib/auth'

export function Shell({ title, subtitle, right, children }: { title: string; subtitle?: string; right?: ReactNode; children: ReactNode }) {
  const { session, signOut } = useAuth()
  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <strong>QSS Communication</strong>
          {subtitle ? <span className="muted"> · {subtitle}</span> : null}
        </div>
        <div className="topbar-right">
          {right}
          <span className="muted">{session?.user.email}</span>
          <button className="btn ghost" onClick={() => void signOut()}>
            Salir
          </button>
        </div>
      </header>
      <main className="content">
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
