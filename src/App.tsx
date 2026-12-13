import { useEffect } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { ErrorNote } from './components/Shell'
import { loadContext } from './lib/api'
import { AuthProvider, useAuth } from './lib/auth'
import { isSupabaseConfigured } from './lib/supabase'
import { useAsync } from './lib/useAsync'
import { AcceptInvitePage } from './pages/AcceptInvitePage'
import { LoginPage } from './pages/LoginPage'
import { OperatorPage } from './pages/OperatorPage'
import { OnboardingPage } from './pages/OnboardingPage'
import { PanelPage } from './pages/PanelPage'
import { PortalPage } from './pages/PortalPage'
import { StatusPage } from './pages/StatusPage'

/** Decide a dónde va cada persona según sus membresías. */
function Home() {
  const { session, loading } = useAuth()
  const userId = session?.user.id
  const ctx = useAsync(() => (userId ? loadContext(userId) : Promise.resolve(null)), [userId])

  useEffect(() => {
    document.title = 'QSS Communication'
  }, [])

  if (loading) return <main className="center">Cargando…</main>
  if (!session) return <LoginPage />
  if (ctx.loading && !ctx.data) return <main className="center">Cargando…</main>
  if (ctx.error) {
    return (
      <main className="center">
        <ErrorNote message={ctx.error} />
      </main>
    )
  }
  const data = ctx.data
  if (data && data.tenants.length > 0) return <PanelPage memberships={data.tenants} />
  if (data && data.externals.length > 0) return <PortalPage memberships={data.externals} />
  return <OnboardingPage onDone={ctx.reload} />
}

export function App() {
  if (!isSupabaseConfigured) return <StatusPage />
  return (
    <AuthProvider>
      <Routes>
        <Route path="/invitar/:token" element={<AcceptInvitePage />} />
        <Route path="/operador" element={<OperatorPage />} />
        <Route path="/" element={<Home />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AuthProvider>
  )
}
