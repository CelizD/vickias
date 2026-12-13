import { LEGAL_VERSION } from './legal'
import type { Session } from '@supabase/supabase-js'
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { cacheClear } from './cache'
import { supabase } from './supabase'

interface AuthState {
  session: Session | null
  loading: boolean
  signIn: (email: string, password: string) => Promise<string | null>
  signUp: (email: string, password: string, fullName: string) => Promise<string | null>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(Boolean(supabase))

  useEffect(() => {
    if (!supabase) return
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next))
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
        cacheClear()
        await supabase?.auth.signOut()
      },
    }),
    [session, loading],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth debe usarse dentro de AuthProvider')
  return ctx
}
