import { useState, type FormEvent } from 'react'
import { BrandLogo } from './BrandLogo'
import { ErrorNote } from './Shell'
import { changePassword, signOutOthers } from '../lib/api'
import { useAuth } from '../lib/auth'

/** Pantalla que se abre desde el enlace del correo: elegir la nueva contraseña. */
export function RecoveryPage() {
  const { finishRecovery, signOut } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await changePassword(password, confirm)
      // Por seguridad, cualquier otra sesión abierta con la contraseña anterior se cierra.
      await signOutOthers().catch(() => undefined)
      finishRecovery()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar la contraseña.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card">
      <BrandLogo height={64} className="auth-logo" />
      <h1>QSS Communication</h1>
      <form className="form" onSubmit={submit}>
        <h2>Elige tu nueva contraseña</h2>
        <label>
          Nueva contraseña
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={10} autoComplete="new-password" />
        </label>
        <label>
          Repite la contraseña
          <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required autoComplete="new-password" />
        </label>
        <p className="muted hint-box">Al menos 10 caracteres, con letras y números. Se cerrarán tus otras sesiones abiertas.</p>
        <ErrorNote message={error} />
        <button className="btn" disabled={busy}>{busy ? 'Guardando…' : 'Guardar contraseña'}</button>
        <button type="button" className="btn link" onClick={() => void signOut()}>Cancelar y salir</button>
      </form>
      </section>
    </main>
  )
}
