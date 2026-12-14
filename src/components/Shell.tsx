import type { ReactNode } from 'react'
import { useEffect, useState } from 'react'
import { exportMyData } from '../lib/api'
import { initialOf } from '../lib/initial'
import { ProfilePanel } from './ProfilePanel'
import { useAuth } from '../lib/auth'
import { WelcomeGuide, useGuide, type GuideKind } from './WelcomeGuide'
import { LegalLinks } from './LegalLinks'
import { BrandLogo } from './BrandLogo'
import { CloseIcon, MenuIcon, NavIcon, type NavIconName } from './Icons'
import { ThemeSwitch } from './ThemeSwitch'
import { useWide } from '../lib/useWide'

export type QuickNavItem = { key: NavIconName; label: string; active: boolean; onSelect: () => void }

export function Shell({
  title,
  subtitle,
  section,
  right,
  guide,
  nav,
  quickNav,
  children,
}: {
  title: string
  subtitle?: string
  /** Nombre de la sección activa (visible en el encabezado, útil en móvil/PWA). */
  section?: string
  right?: ReactNode
  guide?: GuideKind
  /** Menú de secciones: va en la barra lateral (escritorio) o en el cajón deslizable (celular/PWA). */
  nav?: ReactNode
  /** Accesos rápidos para la barra inferior en celular/PWA (máx. 4); el resto va en «Más». */
  quickNav?: QuickNavItem[]
  children: ReactNode
}) {
  const { session, signOut } = useAuth()
  const [exportError, setExportError] = useState<string | null>(null)
  const [profileOpen, setProfileOpen] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const welcome = useGuide(session?.user.id, guide)
  const wide = useWide()
  const sidebar = wide && Boolean(nav)
  const email = session?.user.email ?? ''

  // Cierra el cajón al pasar a pantalla ancha.
  useEffect(() => {
    if (wide) setDrawerOpen(false)
  }, [wide])

  // Bloquea el scroll del fondo y permite cerrar con Escape cuando el cajón está abierto.
  useEffect(() => {
    if (!drawerOpen) return
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrawerOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prev
      document.removeEventListener('keydown', onKey)
    }
  }, [drawerOpen])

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

  const openGuide = () => {
    setDrawerOpen(false)
    welcome.reopen()
  }
  const toggleProfile = () => {
    setDrawerOpen(false)
    setProfileOpen((v) => !v)
  }
  const handleSignOut = () => {
    setDrawerOpen(false)
    void signOut()
  }

  const accountActions = (
    <>
      {email && (
        <div className="sb-user">
          <span className="sb-avatar" aria-hidden="true">{initialOf(email)}</span>
          <span className="muted user-email" title={email}>{email}</span>
        </div>
      )}
      <ThemeSwitch />
      <div className="sb-actions">
        {guide && <button className="btn ghost" onClick={openGuide}>Guía</button>}
        <button className="btn ghost" onClick={toggleProfile}>Mi perfil</button>
        <button className="btn ghost sb-full" onClick={() => void download()}>
          Descargar mis datos
        </button>
        <button className="btn ghost sb-full sb-signout" onClick={handleSignOut}>
          Salir
        </button>
      </div>
    </>
  )

  const main = (
    <main className="content">
      <ErrorNote message={exportError} />
      {profileOpen ? <ProfilePanel onClose={() => setProfileOpen(false)} /> : null}
      {guide && session && <WelcomeGuide userId={session.user.id} kind={guide} open={welcome.open} onClose={welcome.close} />}
      <div className="page-header">
        <div className="page-title-wrap">
          <h1>{title}</h1>
          {subtitle && !sidebar ? <p className="muted page-sub">{subtitle}</p> : null}
        </div>
        {section ? <span className="section-pill">{section}</span> : null}
      </div>
      {children}
      <LegalLinks />
    </main>
  )

  if (sidebar) {
    return (
      <div className="shell app-grid">
        <aside className="sidebar" aria-label="Menú principal">
          <div className="sb-brand">
            <BrandLogo height={46} />
            {right}
          </div>
          {subtitle ? <p className="sb-org muted">{subtitle}</p> : null}
          <div className="sb-nav">{nav}</div>
          <div className="sb-foot">{accountActions}</div>
        </aside>
        {main}
      </div>
    )
  }

  if (wide) {
    return (
      <div className="shell">
        <header className="topbar">
          <div className="topbar-left">
            <BrandLogo height={40} />
            {subtitle ? <span className="muted topbar-sub">· {subtitle}</span> : null}
          </div>
          <div className="topbar-right">
            {right}
            {guide && <button className="btn ghost" onClick={openGuide}>Guía</button>}
            <button className="btn ghost" onClick={toggleProfile}>Mi perfil</button>
            {email && <span className="muted user-email">{email}</span>}
            <button className="btn ghost" onClick={() => void download()}>
              Descargar mis datos
            </button>
            <button className="btn ghost" onClick={handleSignOut}>
              Salir
            </button>
          </div>
        </header>
        {main}
      </div>
    )
  }

  return (
    <div className="shell mobile-shell">
      <header className="topbar mobile-topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn menu-btn"
            aria-label={drawerOpen ? 'Cerrar menú' : 'Abrir menú'}
            aria-expanded={drawerOpen}
            aria-controls="app-drawer"
            onClick={() => setDrawerOpen((v) => !v)}
          >
            <MenuIcon size={22} />
          </button>
          <BrandLogo height={32} />
        </div>
        <div className="topbar-right">
          {right}
        </div>
      </header>
      <div
        className={`drawer-backdrop${drawerOpen ? ' is-open' : ''}`}
        aria-hidden="true"
        onClick={() => setDrawerOpen(false)}
      />
      <aside
        id="app-drawer"
        className={`sidebar drawer${drawerOpen ? ' is-open' : ''}`}
        aria-label="Menú de navegación"
      >
        <div className="sb-brand">
          <BrandLogo height={36} />
          <button
            type="button"
            className="icon-btn"
            aria-label="Cerrar menú"
            onClick={() => setDrawerOpen(false)}
          >
            <CloseIcon size={20} />
          </button>
        </div>
        <div className="sb-org">
          <strong>{title}</strong>
          {subtitle ? <span className="muted">{subtitle}</span> : null}
        </div>
        {nav ? (
          <div
            className="sb-nav"
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('button')) setDrawerOpen(false)
            }}
          >
            {nav}
          </div>
        ) : (
          <div className="sb-nav" />
        )}
        <div className="sb-foot">{accountActions}</div>
      </aside>
      {main}
      {quickNav && quickNav.length > 0 ? (
        <nav className="bottom-bar" aria-label="Accesos rápidos">
          {quickNav.slice(0, 4).map((q) => (
            <button
              key={q.key}
              type="button"
              className={q.active ? 'active' : ''}
              aria-current={q.active ? 'page' : undefined}
              onClick={q.onSelect}
            >
              <NavIcon name={q.key} size={22} />
              <span>{q.label}</span>
            </button>
          ))}
          <button type="button" aria-haspopup="dialog" aria-expanded={drawerOpen} onClick={() => setDrawerOpen(true)}>
            <MenuIcon size={22} />
            <span>Más</span>
          </button>
        </nav>
      ) : null}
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
