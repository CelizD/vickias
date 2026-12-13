import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ErrorNote } from './Shell'
import { useAuth } from '../lib/auth'
import {
  MFA_REQUIRED_EVENT, cancelMfaEnrollment, listMfaFactors, removeMfaFactor, startMfaEnrollment, verifyMfaCode,
  type MfaEnrollment, type MfaState,
} from '../lib/api'
import { useAsync } from '../lib/useAsync'

function CodeForm({ label, button, busy, onSubmit }: { label: string; button: string; busy: boolean; onSubmit: (code: string) => void }) {
  const [code, setCode] = useState('')
  return (
    <form onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(code) }}>
      <label>{label}
        <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      </label>
      <button className="btn" disabled={busy || code.length !== 6}>{button}</button>
    </form>
  )
}

/** Registrar una app de autenticación: muestra el QR y el código manual, y confirma con un código. */
export function MfaSetup({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const [enr, setEnr] = useState<MfaEnrollment | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    startMfaEnrollment().then(setEnr).catch((e: unknown) => setError(e instanceof Error ? e.message : 'No se pudo iniciar el registro.'))
  }, [])

  async function confirm(code: string) {
    if (!enr) return
    setBusy(true)
    setError(null)
    try {
      await verifyMfaCode(enr.factorId, code)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo verificar el código.')
      setBusy(false)
    }
  }
  async function cancel() {
    if (enr) await cancelMfaEnrollment(enr.factorId).catch(() => {})
    onCancel?.()
  }

  return (
    <div className="card">
      <h3>Activar la verificación en dos pasos</h3>
      <ol>
        <li>Instala una app de autenticación (Google Authenticator, Microsoft Authenticator, Authy, 1Password…).</li>
        <li>Escanea este código QR, o escribe la clave a mano.</li>
        <li>Escribe aquí el código de 6 dígitos que muestra la app.</li>
      </ol>
      {enr ? (
        <>
          <img src={enr.qr} alt="Código QR para tu app de autenticación" width={180} height={180} />
          <p>Clave manual: <code>{enr.secret}</code></p>
          <CodeForm label="Código de 6 dígitos" button="Activar" busy={busy} onSubmit={(c) => void confirm(c)} />
        </>
      ) : !error ? <p className="muted">Preparando…</p> : null}
      <ErrorNote message={error} />
      {onCancel && <button type="button" className="btn ghost" onClick={() => void cancel()}>Cancelar</button>}
    </div>
  )
}

/** Pide el código de 6 dígitos para subir la sesión a «verificada». */
export function MfaChallenge({ onDone }: { onDone: () => void }) {
  const factors = useAsync(listMfaFactors, [])
  const [factorId, setFactorId] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const list = factors.data ?? []
  const chosen = factorId || list[0]?.id || ''

  async function submit(code: string) {
    setBusy(true)
    setError(null)
    try {
      await verifyMfaCode(chosen, code)
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo verificar el código.')
      setBusy(false)
    }
  }
  return (
    <div className="card">
      <h2>Verificación en dos pasos</h2>
      <p>Escribe el código de 6 dígitos de tu app de autenticación.</p>
      <ErrorNote message={factors.error} />
      {list.length > 1 && (
        <label>Dispositivo
          <select value={chosen} onChange={(e) => setFactorId(e.target.value)}>
            {list.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
        </label>
      )}
      {list.length === 0 && !factors.loading && !factors.error && <p className="error" role="alert">No encontramos tu dispositivo registrado. Pide ayuda al administrador.</p>}
      <CodeForm label="Código de 6 dígitos" button="Verificar" busy={busy || !chosen} onSubmit={(c) => void submit(c)} />
      <ErrorNote message={error} />
    </div>
  )
}

/** Pantalla que bloquea la app hasta que la sesión cumpla la exigencia de 2FA. */
export function MfaGate({ state, onDone }: { state: MfaState; onDone: () => void }) {
  const { signOut } = useAuth()
  return (
    <main className="center">
      <h1>QSS Communication</h1>
      {state.enrolled ? (
        <MfaChallenge onDone={onDone} />
      ) : (
        <>
          <p>Tu empresa exige la verificación en dos pasos. Actívala para continuar.</p>
          <MfaSetup onDone={onDone} />
        </>
      )}
      <button className="btn ghost" onClick={() => void signOut()}>Salir</button>
    </main>
  )
}

/** Sección de «Seguridad» del perfil: ver, agregar y quitar dispositivos. */
export function MfaSettings() {
  const factors = useAsync(listMfaFactors, [])
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const list = factors.data ?? []

  async function remove(id: string) {
    setBusy(true)
    setError(null)
    try {
      await removeMfaFactor(id)
      factors.reload()
      window.dispatchEvent(new Event(MFA_REQUIRED_EVENT)) // si la empresa lo exige, la app pedirá registrar uno nuevo
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo quitar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>Verificación en dos pasos</h3>
      <p className="muted">Además de tu contraseña, se pide un código de tu teléfono. Protege tu cuenta si alguien descubre tu contraseña.</p>
      <ErrorNote message={factors.error} />
      {list.length === 0 && !factors.loading ? <p>Está desactivada.</p> : (
        <ul className="list">
          {list.map((f) => (
            <li key={f.id}>
              <span>{f.name}</span>
              <button type="button" className="btn ghost" disabled={busy} onClick={() => void remove(f.id)}>Quitar</button>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote message={error} />
      {adding ? (
        <MfaSetup onDone={() => { setAdding(false); factors.reload() }} onCancel={() => setAdding(false)} />
      ) : (
        <button type="button" className="btn" onClick={() => setAdding(true)}>{list.length === 0 ? 'Activar' : 'Agregar otro dispositivo'}</button>
      )}
      <p className="muted">Consejo: registra dos dispositivos. Si pierdes el único, solo un operador de la plataforma puede restablecer tu acceso.</p>
    </div>
  )
}
