import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { exportMyData } from '../lib/api'
import { ProfilePanel } from './ProfilePanel'
import { useAuth } from '../lib/auth'
import { WelcomeGuide, useGuide, type GuideKind } from './WelcomeGuide'
import { LegalLinks } from './LegalLinks'
import { BrandLogo } from './BrandLogo'
import { ThemeSwitch } from './ThemeSwitch'
import { useWide } from '../lib/useWide'

export function Shell({ title, subtitle, right, guide, nav, children }: { title: string; subtitle?: string; right?: ReactNode; guide?: GuideKind; /** Menú de secciones: va en la barra lateral (pantalla ancha) o arriba del contenido (celular). */ nav?: ReactNode; children: ReactNode }) {
  const { session, signOut } = useAuth()
  const [exportError, setExportError] = useState<string | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const welcome = useGuide(session?.user.id, guide)
  const wide = useWide()
  const sidebar = wide && Boolean(nav)
  // En celular las pestañas se desplazan: la activa (por ejemplo, al abrir desde un aviso) debe quedar a la vista.
  useEffect(() => {
    document.querySelector('nav.tabs button.active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [nav, wide])
  async function download() {
    setExportError(null)
    try {
      const blob = new Blob([JSON.stringify(await exportMyData(), null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'mis-datos.json'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setExportError('No se pudieron descargar tus datos. Intenta de nuevo.')
    }
  }
  const buttons = (
    <>
      {guide && <button className="btn ghost" onClick={welcome.reopen}>Guía</button>}
      <button className="btn ghost" onClick={() => setProfileOpen((v) => !v)}>Mi perfil</button>
      <span className="muted user-email">{session?.user.email}</span>
      <button className="btn ghost" onClick={() => void download()}>
        Descargar mis datos
      </button>
      <button className="btn ghost" onClick={() => void signOut()}>
        Salir
      </button>
    </>
  )
  const main = (
    <main className="content">
      <ErrorNote message={exportError} />
      {profileOpen ? <ProfilePanel onClose={() => setProfileOpen(false)} /> : null}
      {guide && session && <WelcomeGuide userId={session.user.id} kind={guide} open={welcome.open} onClose={welcome.close} />}
      <h1>{title}</h1>
      {!sidebar && nav}
      {children}
      <LegalLinks />
    </main>
  )
  if (sidebar) {
    return (
      <div className="shell app-grid">
        <aside className="sidebar">
          <div className="sb-brand">
            <BrandLogo height={52} />
            {right}
          </div>
          {subtitle ? <p className="sb-org muted">{subtitle}</p> : null}
          <div className="sb-nav">{nav}</div>
          <div className="sb-foot">
            <ThemeSwitch />
            {buttons}
          </div>
        </aside>
        {main}
      </div>
    )
  }
  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <BrandLogo height={44} />
          {subtitle ? <span className="muted"> · {subtitle}</span> : null}
        </div>
        <div className="topbar-right">
          {right}
          {buttons}
        </div>
      </header>
      {main}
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
