import type { ChangeEvent, FormEvent } from 'react'
import { useEffect, useRef, useState } from 'react'
import { avatarUrl, getMyProfile, loadContext, removeAvatar, updateMyProfile, uploadAvatar, type ProfileFields } from '../lib/api'
import { useAuth } from '../lib/auth'
import { EXT_ROLE_LABEL, TENANT_ROLE_LABEL } from '../lib/types'
import { useAsync } from '../lib/useAsync'

type Msg = { ok: boolean; text: string } | null
const EMPTY: ProfileFields = { fullName: '', phone: '', jobTitle: '', emergencyName: '', emergencyPhone: '' }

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
        setForm({ fullName: p.fullName, phone: p.phone, jobTitle: p.jobTitle, emergencyName: p.emergencyName, emergencyPhone: p.emergencyPhone })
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

  const set = (k: keyof ProfileFields) => (e: ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }))

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setMsg(null)
    try {
      await updateMyProfile(form)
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
  const [tab, setTab] = useState<'datos' | 'organizaciones'>('datos')
  return (
    <section className="card" aria-label="Mi perfil">
      <h2>Mi perfil</h2>
      <nav className="tabs">
        <button type="button" className={tab === 'datos' ? 'active' : ''} onClick={() => setTab('datos')}>Mis datos</button>
        <button type="button" className={tab === 'organizaciones' ? 'active' : ''} onClick={() => setTab('organizaciones')}>Mis organizaciones</button>
      </nav>
      {tab === 'datos' ? <DataTab /> : <OrganizationsTab />}
      <p><button type="button" className="btn ghost" onClick={onClose}>Cerrar</button></p>
    </section>
  )
}
