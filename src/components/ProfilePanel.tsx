import { ThemeSwitch } from './ThemeSwitch'
import { useWide } from '../lib/useWide'
import { MfaSettings } from './MfaPanel'
import type { ChangeEvent, FormEvent } from 'react'
import { useEffect, useRef, useState } from 'react'
import {
  avatarUrl, cancelAccountDeletion, changePassword, getMyProfile, getNotificationPrefs, loadContext, myDeletionRequest, removeAvatar,
  requestAccountDeletion, setNotificationPrefs, signOutEverywhere, updateMyProfile, uploadAvatar, MAX_SKILLS, MAX_SKILL_LENGTH,
  NOTIFICATION_KINDS, PASSWORD_MIN, type NotificationPrefs, type ProfileFields,
} from '../lib/api'
import { useAuth } from '../lib/auth'
import { EXT_ROLE_LABEL, TENANT_ROLE_LABEL } from '../lib/types'
import { useAsync } from '../lib/useAsync'

type Msg = { ok: boolean; text: string } | null
const EMPTY: ProfileFields = { fullName: '', phone: '', jobTitle: '', emergencyName: '', emergencyPhone: '', skills: [], yearsExperience: null }

function Note({ msg }: { msg: Msg }) {
  return msg ? (
    <p className={msg.ok ? 'muted' : 'error'} role={msg.ok ? 'status' : 'alert'}>
      {msg.text}
    </p>
  ) : null
}

function Initials({ name, email }: { name: string; email: string }) {
  const base = (name || email || '?').trim()
  const letters = base.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('')
  return (
    <span
      aria-hidden="true"
      style={{ width: 72, height: 72, borderRadius: '50%', background: '#e8edfb', color: '#1e3f8f', display: 'grid', placeItems: 'center', fontSize: '1.5rem', fontWeight: 600 }}
    >
      {letters || '?'}
    </span>
  )
}

function DataTab() {
  const [email, setEmail] = useState('')
  const [form, setForm] = useState<ProfileFields>(EMPTY)
  const [skillsText, setSkillsText] = useState('')
  const [years, setYears] = useState('')
  const [avatarPath, setAvatarPath] = useState('')
  const [photo, setPhoto] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)
  const [photoMsg, setPhotoMsg] = useState<Msg>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let alive = true
    getMyProfile()
      .then((p) => {
        if (!alive) return
        setEmail(p.email)
        setForm({ fullName: p.fullName, phone: p.phone, jobTitle: p.jobTitle, emergencyName: p.emergencyName, emergencyPhone: p.emergencyPhone, skills: p.skills, yearsExperience: p.yearsExperience })
        setSkillsText(p.skills.join(', '))
        setYears(p.yearsExperience === null ? '' : String(p.yearsExperience))
        setAvatarPath(p.avatarPath)
        setLoaded(true)
      })
      .catch(() => alive && setMsg({ ok: false, text: 'No se pudo cargar tu perfil.' }))
    return () => { alive = false }
  }, [])

  useEffect(() => {
    let alive = true
    if (!avatarPath) { setPhoto(null); return }
    avatarUrl(avatarPath).then((u) => alive && setPhoto(u)).catch(() => alive && setPhoto(null))
    return () => { alive = false }
  }, [avatarPath])

  const set = (k: 'fullName' | 'phone' | 'jobTitle' | 'emergencyName' | 'emergencyPhone') => (e: ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      const yearsNum = years.trim() === '' ? null : Number(years)
      await updateMyProfile({ ...form, skills: skillsText.split(',').map((x) => x.trim()).filter(Boolean), yearsExperience: yearsNum })
      setMsg({ ok: true, text: 'Perfil guardado.' })
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'No se pudo guardar.' })
    } finally {
      setBusy(false)
    }
  }

  async function pick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setBusy(true)
    setPhotoMsg(null)
    try {
      setAvatarPath(await uploadAvatar(file))
      setPhotoMsg({ ok: true, text: 'Foto actualizada.' })
    } catch (err) {
      setPhotoMsg({ ok: false, text: err instanceof Error ? err.message : 'No se pudo subir la foto.' })
    } finally {
      setBusy(false)
    }
  }

  async function dropPhoto() {
    setBusy(true)
    setPhotoMsg(null)
    try {
      await removeAvatar()
      setAvatarPath('')
      setPhotoMsg({ ok: true, text: 'Foto eliminada.' })
    } catch {
      setPhotoMsg({ ok: false, text: 'No se pudo quitar la foto.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap', marginBottom: '1rem' }}>
        {photo ? (
          <img src={photo} alt="Tu foto de perfil" width={72} height={72} style={{ borderRadius: '50%', objectFit: 'cover' }} />
        ) : (
          <Initials name={form.fullName} email={email} />
        )}
        <div>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => void pick(e)} hidden aria-label="Elegir foto" />
          <button type="button" className="btn ghost" disabled={busy || !loaded} onClick={() => fileRef.current?.click()}>
            {avatarPath ? 'Cambiar foto' : 'Subir foto'}
          </button>{' '}
          {avatarPath ? (
            <button type="button" className="btn ghost" disabled={busy} onClick={() => void dropPhoto()}>
              Quitar foto
            </button>
          ) : null}
          <p className="muted">JPG, PNG o WebP, hasta 2 MB. La ven las personas de tus mismas empresas.</p>
          <Note msg={photoMsg} />
        </div>
      </div>

      <form onSubmit={(e) => void save(e)}>
        <label>
          Correo
          <input value={email} readOnly disabled />
        </label>
        <label>
          Nombre completo
          <input value={form.fullName} onChange={set('fullName')} maxLength={120} disabled={!loaded} />
        </label>
        <label>
          Puesto o especialidad
          <input value={form.jobTitle} onChange={set('jobTitle')} maxLength={80} disabled={!loaded} placeholder="Ej. Técnico electricista" />
        </label>
        <label>
          Especialidades (separadas por comas)
          <input value={skillsText} onChange={(e) => setSkillsText(e.target.value)} disabled={!loaded} placeholder="Ej. Soldadura, Electricidad" />
        </label>
        <p className="muted">Hasta {MAX_SKILLS}, de {MAX_SKILL_LENGTH} caracteres cada una. La empresa las ve en tu ficha.</p>
        <label>
          Años de experiencia
          <input type="number" min={0} max={60} value={years} onChange={(e) => setYears(e.target.value)} disabled={!loaded} />
        </label>
        <label>
          Teléfono
          <input value={form.phone} onChange={set('phone')} maxLength={40} inputMode="tel" disabled={!loaded} />
        </label>
        <h3>Contacto de emergencia</h3>
        <p className="muted">Solo tú lo ves. Úsalo para accidentes en obra o en planta.</p>
        <label>
          Nombre del contacto
          <input value={form.emergencyName} onChange={set('emergencyName')} maxLength={120} disabled={!loaded} />
        </label>
        <label>
          Teléfono del contacto
          <input value={form.emergencyPhone} onChange={set('emergencyPhone')} maxLength={40} inputMode="tel" disabled={!loaded} />
        </label>
        <Note msg={msg} />
        <button className="btn" disabled={busy || !loaded}>Guardar</button>
      </form>
    </div>
  )
}

function NoticesTab() {
  const { session } = useAuth()
  const uid = session?.user.id ?? ''
  const [prefs, setPrefs] = useState<NotificationPrefs | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<Msg>(null)

  useEffect(() => {
    let alive = true
    getNotificationPrefs(uid).then((p) => alive && setPrefs(p)).catch(() => alive && setMsg({ ok: false, text: 'No se pudieron cargar tus preferencias.' }))
    return () => { alive = false }
  }, [uid])

  async function change(next: NotificationPrefs) {
    const before = prefs
    setPrefs(next)
    setBusy(true)
    setMsg(null)
    try {
      await setNotificationPrefs(uid, next)
      setMsg({ ok: true, text: 'Preferencias guardadas.' })
    } catch {
      setPrefs(before)
      setMsg({ ok: false, text: 'No se pudo guardar. Intenta de nuevo.' })
    } finally {
      setBusy(false)
    }
  }
  if (!prefs) return <Note msg={msg} />
  const toggleKind = (kind: string, on: boolean) =>
    change({ ...prefs, mutedKinds: on ? prefs.mutedKinds.filter((k) => k !== kind) : [...prefs.mutedKinds, kind] })
  return (
    <div>
      <p className="muted">Los avisos siempre aparecen en la campana de la app. Aquí eliges si además te llegan por correo o al dispositivo.</p>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input type="checkbox" checked={prefs.emailEnabled} disabled={busy} onChange={(e) => void change({ ...prefs, emailEnabled: e.target.checked })} />
        Recibir avisos por correo
      </label>
      <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
        <input type="checkbox" checked={prefs.pushEnabled} disabled={busy} onChange={(e) => void change({ ...prefs, pushEnabled: e.target.checked })} />
        Recibir avisos en este dispositivo (push)
      </label>
      <h3>Qué avisos quiero recibir por correo y push</h3>
      {NOTIFICATION_KINDS.map((k) => (
        <label key={k.value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input type="checkbox" checked={!prefs.mutedKinds.includes(k.value)} disabled={busy} onChange={(e) => void toggleKind(k.value, e.target.checked)} />
          {k.label}
        </label>
      ))}
      <Note msg={msg} />
    </div>
  )
}

function SecurityTab() {
  const { signOut } = useAuth()
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [pwMsg, setPwMsg] = useState<Msg>(null)
  const [sessMsg, setSessMsg] = useState<Msg>(null)
  const [busy, setBusy] = useState(false)
  const [asked, setAsked] = useState<string | null | undefined>(undefined) // undefined = cargando
  const [reason, setReason] = useState('')
  const [delMsg, setDelMsg] = useState<Msg>(null)
  const [confirming, setConfirming] = useState(false)

  useEffect(() => {
    let alive = true
    myDeletionRequest().then((d) => alive && setAsked(d)).catch(() => { if (alive) { setAsked(null); setDelMsg({ ok: false, text: 'No se pudo consultar tu solicitud de baja.' }) } })
    return () => { alive = false }
  }, [])

  async function savePassword(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setPwMsg(null)
    try {
      await changePassword(pw, pw2)
      setPw('')
      setPw2('')
      setPwMsg({ ok: true, text: 'Contraseña actualizada.' })
    } catch (err) {
      setPwMsg({ ok: false, text: err instanceof Error ? err.message : 'No se pudo cambiar la contraseña.' })
    } finally {
      setBusy(false)
    }
  }
  async function everywhere() {
    setBusy(true)
    setSessMsg(null)
    try {
      await signOutEverywhere()
      await signOut()
    } catch (err) {
      setSessMsg({ ok: false, text: err instanceof Error ? err.message : 'No se pudieron cerrar las sesiones.' })
      setBusy(false)
    }
  }
  async function askDeletion() {
    setBusy(true)
    setDelMsg(null)
    try {
      await requestAccountDeletion(reason)
      setAsked(await myDeletionRequest())
      setConfirming(false)
      setDelMsg({ ok: true, text: 'Solicitud enviada. Un operador la revisará.' })
    } catch (err) {
      setDelMsg({ ok: false, text: err instanceof Error ? err.message : 'No se pudo enviar la solicitud.' })
    } finally {
      setBusy(false)
    }
  }
  async function cancelDeletion() {
    setBusy(true)
    setDelMsg(null)
    try {
      await cancelAccountDeletion()
      setAsked(null)
      setDelMsg({ ok: true, text: 'Solicitud retirada.' })
    } catch {
      setDelMsg({ ok: false, text: 'No se pudo retirar la solicitud.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>Cambiar contraseña</h3>
      <form onSubmit={(e) => void savePassword(e)}>
        <label>
          Nueva contraseña
          <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </label>
        <label>
          Repite la nueva contraseña
          <input type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
        </label>
        <p className="muted">Mínimo {PASSWORD_MIN} caracteres, con letras y números.</p>
        <Note msg={pwMsg} />
        <button className="btn" disabled={busy || !pw}>Cambiar contraseña</button>
      </form>

      <MfaSettings />

      <h3>Sesiones</h3>
      <p className="muted">Cierra la sesión en todos tus dispositivos, también en este. Úsalo si perdiste un teléfono o crees que alguien entró a tu cuenta.</p>
      <Note msg={sessMsg} />
      <button type="button" className="btn ghost" disabled={busy} onClick={() => void everywhere()}>Cerrar sesión en todos los dispositivos</button>

      <h3>Eliminar mi cuenta</h3>
      {asked === undefined ? (
        <p className="muted">Cargando…</p>
      ) : asked ? (
        <>
          <p>Pediste la baja el {new Date(asked).toLocaleDateString()}. Un operador la revisará; mientras tanto tu cuenta sigue activa.</p>
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void cancelDeletion()}>Retirar la solicitud</button>
        </>
      ) : confirming ? (
        <>
          <p className="muted">Se borrarán tu perfil y tu acceso. Los registros de trabajo y documentos de las empresas pueden conservarse por obligaciones legales.</p>
          <label>
            Motivo (opcional)
            <input value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </label>
          <button type="button" className="btn danger" disabled={busy} onClick={() => void askDeletion()}>Sí, pedir la baja</button>{' '}
          <button type="button" className="btn ghost" disabled={busy} onClick={() => setConfirming(false)}>No, volver</button>
        </>
      ) : (
        <button type="button" className="btn ghost" onClick={() => setConfirming(true)}>Pedir la baja de mi cuenta</button>
      )}
      <Note msg={delMsg} />
    </div>
  )
}

function OrganizationsTab() {
  const { session } = useAuth()
  const uid = session?.user.id ?? ''
  const ctx = useAsync(() => loadContext(uid), [uid])
  if (ctx.error) return <p className="error" role="alert">No se pudieron cargar tus organizaciones.</p>
  if (!ctx.data) return <p className="muted">Cargando…</p>
  const { tenants, externals } = ctx.data
  if (tenants.length === 0 && externals.length === 0) return <p className="muted">Todavía no perteneces a ninguna organización.</p>
  return (
    <ul className="list">
      {tenants.map((t) => (
        <li key={`t-${t.tenant.id}`}>
          <span><strong>{t.tenant.name}</strong> <span className="muted">Empresa</span></span>
          <span className="badge">{TENANT_ROLE_LABEL[t.role]}</span>
        </li>
      ))}
      {externals.map((x) => (
        <li key={`e-${x.id}`}>
          <span><strong>{x.company.name}</strong> <span className="muted">Proveedor de {x.tenant.name}</span></span>
          <span className="badge">{EXT_ROLE_LABEL[x.role]}</span>
        </li>
      ))}
    </ul>
  )
}

export function ProfilePanel({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<'datos' | 'organizaciones' | 'avisos' | 'seguridad'>('datos')
  const wide = useWide()
  return (
    <section className="card" aria-label="Mi perfil">
      <h2>Mi perfil</h2>
      {!wide && <div className="profile-theme"><ThemeSwitch /></div>}
      <nav className="tabs">
        <button type="button" className={tab === 'datos' ? 'active' : ''} onClick={() => setTab('datos')}>Mis datos</button>
        <button type="button" className={tab === 'organizaciones' ? 'active' : ''} onClick={() => setTab('organizaciones')}>Mis organizaciones</button>
        <button type="button" className={tab === 'avisos' ? 'active' : ''} onClick={() => setTab('avisos')}>Avisos</button>
        <button type="button" className={tab === 'seguridad' ? 'active' : ''} onClick={() => setTab('seguridad')}>Seguridad</button>
      </nav>
      {tab === 'datos' ? <DataTab /> : tab === 'organizaciones' ? <OrganizationsTab /> : tab === 'avisos' ? <NoticesTab /> : <SecurityTab />}
      <p><button type="button" className="btn ghost" onClick={onClose}>Cerrar</button></p>
    </section>
  )
}
