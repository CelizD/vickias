import { Suspense, lazy, useEffect, type ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { ErrorNote } from './components/Shell'
import { MFA_REQUIRED_EVENT, getMfaState, loadContext } from './lib/api'
import { InvitationNotice } from './components/InvitationNotice'
import { MfaGate } from './components/MfaPanel'
import { RecoveryPage } from './components/RecoveryPage'
import { AuthProvider, useAuth } from './lib/auth'
import { isSupabaseConfigured } from './lib/supabase'
import { useAsync } from './lib/useAsync'
const AcceptInvitePage = lazy(() => import('./pages/AcceptInvitePage').then((m) => ({ default: m.AcceptInvitePage })))
const LegalPage = lazy(() => import('./pages/LegalPage').then((m) => ({ default: m.LegalPage })))
import { LoginPage } from './pages/LoginPage'
const OperatorPage = lazy(() => import('./pages/OperatorPage').then((m) => ({ default: m.OperatorPage })))
import { OnboardingPage } from './pages/OnboardingPage'
const PanelPage = lazy(() => import('./pages/PanelPage').then((m) => ({ default: m.PanelPage })))
const PortalPage = lazy(() => import('./pages/PortalPage').then((m) => ({ default: m.PortalPage })))
import { StatusPage } from './pages/StatusPage'

const isMissingMfaRpc = (e: unknown): boolean =>
  /my_mfa_state.*does not exist|could not find the function.*my_mfa_state/i.test(e instanceof Error ? e.message : String(e))

/** Exige verificación 2FA en cualquier ruta con sesión (fail-closed ante errores de red o servidor). */
function MfaBarrier({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth()
  const userId = session?.user.id
  const mfa = useAsync(
    () =>
      userId
        ? getMfaState().catch((e) => {
            if (isMissingMfaRpc(e)) return null
            throw e
          })
        : Promise.resolve(null),
    [userId],
  )
  const reloadMfa = mfa.reload
  useEffect(() => {
    window.addEventListener(MFA_REQUIRED_EVENT, reloadMfa)
    return () => window.removeEventListener(MFA_REQUIRED_EVENT, reloadMfa)
  }, [reloadMfa])

  if (loading) return <main className="center">Cargando…</main>
  if (!session) return <>{children}</>
  if (mfa.loading && !mfa.data) return <main className="center">Cargando…</main>
  if (mfa.error) {
    return (
      <main className="center">
        <div className="card">
          <ErrorNote message={mfa.error} />
          <button className="btn" onClick={mfa.reload}>Reintentar</button>
        </div>
      </main>
    )
  }
  if (mfa.data && !mfa.data.ok) return <MfaGate state={mfa.data} onDone={mfa.reload} />
  return <>{children}</>
}

/** Decide a dónde va cada persona según sus membresías. */
function Home() {
  const { session, loading, recovering } = useAuth()
  const userId = session?.user.id
  const ctx = useAsync(() => (userId ? loadContext(userId) : Promise.resolve(null)), [userId])

  useEffect(() => {
    document.title = 'QSS Communication'
  }, [])

  if (loading) return <main className="center">Cargando…</main>
  if (!session) return <LoginPage />
  // Viene del enlace de recuperación: primero elige la nueva contraseña (después del código de 2FA si lo tiene).
  if (recovering) return <RecoveryPage />
  if (ctx.loading && !ctx.data) return <main className="center">Cargando…</main>
  if (ctx.error) {
    return (
      <main className="center">
        <ErrorNote message={ctx.error} />
      </main>
    )
  }
  const data = ctx.data
  const notice = <InvitationNotice onAccepted={ctx.reload} />
  if (data && data.tenants.length > 0) return <>{notice}<PanelPage memberships={data.tenants} /></>
  if (data && (data.externals.length > 0 || (data.contractors?.length ?? 0) > 0)) {
    return <>{notice}<PortalPage memberships={data.externals} contractors={data.contractors} onReloadContext={ctx.reload} /></>
  }
  return <>{notice}<OnboardingPage onDone={ctx.reload} /></>
}

export function App() {
  if (!isSupabaseConfigured) return <StatusPage />
  return (
    <AuthProvider>
      <Suspense fallback={<main className="center">Cargando…</main>}>
      <Routes>
        <Route path="/invitar/:token" element={<MfaBarrier><AcceptInvitePage /></MfaBarrier>} />
        <Route path="/privacidad" element={<LegalPage kind="privacy" />} />
        <Route path="/terminos" element={<LegalPage kind="terms" />} />
        <Route path="/operador" element={<MfaBarrier><OperatorPage /></MfaBarrier>} />
        <Route path="/" element={<MfaBarrier><Home /></MfaBarrier>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </AuthProvider>
  )
}
