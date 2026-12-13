import { RECOVERY_HINT } from './recoveryHint'
import { LEGAL_VERSION } from './legal'
import type { Session } from '@supabase/supabase-js'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { cacheClear, cacheSetScope } from './cache'
import { disablePush } from './push'
import { supabase } from './supabase'
import { clearOfflineQueue } from './workActions'

interface AuthState {
  session: Session | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<string | null>
  signUp: (email: string, password: string, fullName: string) => Promise<string | null>
  signOut: () => Promise<void>
  /** Envía el enlace para restablecer la contraseña. La respuesta no revela si el correo existe. */
  requestPasswordReset: (email: string) => Promise<string | null>
  /** Llegó desde un enlace de recuperación y falta elegir la nueva contraseña. */
  recovering: boolean
  finishRecovery: () => void
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(Boolean(supabase))
  const [recovering, setRecovering] = useState(RECOVERY_HINT)

  useEffect(() => {
    if (!supabase) return
    supabase.auth
      .getSession()
      .then(({ data }) => {
        cacheSetScope(data.session?.user.id ?? null)
        setSession(data.session)
        setLoading(false)
      })
      .catch(() => {
        cacheSetScope(null)
        setSession(null)
        setLoading(false)
      })
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      cacheSetScope(next?.user.id ?? null)
      setSession(next)
      if (event === 'PASSWORD_RECOVERY') setRecovering(true)
      if (event === 'SIGNED_OUT') {
        cacheClear()
        setRecovering(false)
      }
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const value = useMemo<AuthState>(
    () => ({
      session,
      loading,
      async signIn(email, password) {
        if (!supabase) return 'Supabase no está configurado.'
        const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
        return error ? 'Correo o contraseña incorrectos.' : null
      },
      async signUp(email, password, fullName) {
        if (!supabase) return 'Supabase no está configurado.'
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          // El enlace del correo vuelve a esta misma dirección (debe estar en Redirect URLs de Supabase).
          options: { data: { full_name: fullName.trim(), terms_version: LEGAL_VERSION, terms_accepted_at: new Date().toISOString() }, emailRedirectTo: window.location.origin },
        })
        if (error) return error.message
        // Si el proyecto exige confirmar el correo no hay sesión todavía.
        if (!data.session) return 'Revisa tu correo para confirmar la cuenta y luego inicia sesión.'
        return null
      },
      async signOut() {
        const uid = session?.user.id
        await disablePush().catch(() => undefined)
        await clearOfflineQueue(uid).catch(() => undefined)
        cacheSetScope(null)
        cacheClear()
        await supabase?.auth.signOut()
      },
      async requestPasswordReset(email) {
        if (!supabase) return 'Supabase no está configurado.'
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: window.location.origin })
        // Solo se informa un fallo de red o de límite de envíos; nunca si el correo existe o no.
        if (error && /rate|limit|fetch|network/i.test(error.message)) return 'No se pudo enviar el correo ahora. Espera un minuto e inténtalo de nuevo.'
        return null
      },
      recovering: recovering && Boolean(session),
      finishRecovery() {
        setRecovering(false)
        if (typeof window !== 'undefined' && /type=recovery/.test(window.location.hash)) window.history.replaceState(null, '', window.location.pathname)
      },
    }),
    [session, loading, recovering],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider')
  return ctx
}
