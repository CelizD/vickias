import { useState, type FormEvent } from 'react'
import { ErrorNote } from './Shell'
import { useAuth } from '../lib/auth'
import { checkNewPassword } from '../lib/password'

/** Formulario de acceso y registro. Con `fixedEmail` (invitaciones) el correo no se puede cambiar. */
export function AuthForm({ fixedEmail, defaultMode = 'login' }: { fixedEmail?: string; defaultMode?: 'login' | 'register' }) {
  const { signIn, signUp, requestPasswordReset } = useAuth()
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>(defaultMode)
  const [sent, setSent] = useState(false)
  const [email, setEmail] = useState(fixedEmail ?? '')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [accepted, setAccepted] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function onSubmit(e: FormEvent) {
    e.preventDefault()
    setError(null)
    if (mode === 'reset') {
      setBusy(true)
      const problem = await requestPasswordReset(email)
      setBusy(false)
      if (problem) setError(problem)
      else setSent(true)
      return
    }
    const weak = mode === 'register' ? checkNewPassword(password, password) : null
    if (weak) {
      setError(weak)
      return
    }
    if (mode === 'register' && !accepted) {
      setError('Debes aceptar los términos de uso y el aviso de privacidad para crear tu cuenta.')
      return
    }
    setBusy(true)
    const msg = mode === 'login' ? await signIn(email, password) : await signUp(email, password, fullName)
    setBusy(false)
    if (msg) setError(msg)
  }

  return (
    <form className="card form" onSubmit={onSubmit}>
      <h2>{mode === 'login' ? 'Iniciar sesión' : mode === 'register' ? 'Crear cuenta' : 'Recuperar contraseña'}</h2>
      {mode === 'reset' && sent && <p role="status">Si ese correo tiene una cuenta, te enviamos un enlace para elegir una contraseña nueva. Revisa también la carpeta de correo no deseado.</p>}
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
      {mode !== 'reset' && <label>
        Contraseña
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          minLength={mode === 'register' ? 10 : undefined}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        />
      </label>}
      {mode === 'register' && (
        <label className="inline">
          <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />{' '}
          Acepto los <a href="/terminos" target="_blank" rel="noopener">términos de uso</a> y el <a href="/privacidad" target="_blank" rel="noopener">aviso de privacidad</a>
        </label>
      )}
      <ErrorNote message={error} />
      <button className="btn" disabled={busy}>
        {busy ? 'Un momento…' : mode === 'login' ? 'Entrar' : mode === 'register' ? 'Crear cuenta' : 'Enviar enlace'}
      </button>
      {mode === 'login' && (
        <button type="button" className="btn link" onClick={() => { setMode('reset'); setError(null); setSent(false) }}>
          ¿Olvidaste tu contraseña?
        </button>
      )}
      <button
        type="button"
        className="btn link"
        onClick={() => {
          setMode(mode === 'register' ? 'login' : mode === 'reset' ? 'login' : 'register')
          setError(null)
          setSent(false)
        }}
      >
        {mode === 'login' ? '¿No tienes cuenta? Regístrate' : mode === 'register' ? '¿Ya tienes cuenta? Inicia sesión' : 'Volver a iniciar sesión'}
      </button>
    </form>
  )
}
