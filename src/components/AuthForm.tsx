import { useState, type FormEvent } from 'react'
import { ErrorNote } from './Shell'
import { useAuth } from '../lib/auth'

/** Formulario de acceso y registro. Con `fixedEmail` (invitaciones) el correo no se puede cambiar. */
export function AuthForm({ fixedEmail, defaultMode = 'login' }: { fixedEmail?: string; defaultMode?: 'login' | 'register' }) {
  const { signIn, signUp } = useAuth()
  const [mode, setMode] = useState<'login' | 'register'>(defaultMode)
  const [email, setEmail] = useState(fixedEmail ?? '')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (mode === 'register' && password.length < 10) {
      setError('La contraseña debe tener al menos 10 caracteres.')
      return
    }
    setBusy(true)
    const msg = mode === 'login' ? await signIn(email, password) : await signUp(email, password, fullName)
    setBusy(false)
    if (msg) setError(msg)
  }

  return (
    <form className="card form" onSubmit={onSubmit}>
      <h2>{mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta'}</h2>
      {mode === 'register' && (
        <label>
          Nombre completo
          <input value={fullName} onChange={(e) => setFullName(e.target.value)} required maxLength={120} autoComplete="name" />
        </label>
      )}
      <label>
        Correo
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
          readOnly={Boolean(fixedEmail)}
          autoComplete="email"
        />
      </label>
      <label>
        Contraseña
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={mode === 'register' ? 10 : undefined}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        />
      </label>
      <ErrorNote message={error} />
      <button className="btn" disabled={busy}>
        {busy ? 'Un momento…' : mode === 'login' ? 'Entrar' : 'Crear cuenta'}
      </button>
      <button
        type="button"
        className="btn link"
        onClick={() => {
          setMode(mode === 'login' ? 'register' : 'login')
          setError(null)
        }}
      >
        {mode === 'login' ? '¿No tienes cuenta? Regístrate' : '¿Ya tienes cuenta? Inicia sesión'}
      </button>
    </form>
  )
}
