import { useEffect, useState } from 'react'
import { avatarUrl, technicianCard, type TechnicianCardData } from '../lib/api'
import { EXT_ROLE_LABEL } from '../lib/types'
import { useAsync } from '../lib/useAsync'

const STATE_LABEL: Record<string, { text: string; cls: string }> = {
  valid: { text: 'Vigente', cls: 'ok' },
  expiring: { text: 'Por vencer', cls: 'warn' },
  expired: { text: 'Vencido', cls: 'bad' },
  missing: { text: 'Falta', cls: 'bad' },
  pending: { text: 'En revisión', cls: 'warn' },
  rejected: { text: 'Rechazado', cls: 'bad' },
}
const stateBadge = (s: string) => {
  const b = STATE_LABEL[s] ?? { text: s, cls: '' }
  return <span className={`badge ${b.cls}`}>{b.text}</span>
}
const fmt = (d: string | null) => (d ? new Date(d + (d.length === 10 ? 'T00:00:00' : '')).toLocaleDateString() : '')

/** Ficha en solo lectura de una persona de un proveedor. No incluye el contacto de emergencia. */
export function TechnicianCard({ tenantId, memberId, onClose }: { tenantId: string; memberId: string; onClose: () => void }) {
  const card = useAsync<TechnicianCardData>(() => technicianCard(tenantId, memberId), [tenantId, memberId])
  const [photo, setPhoto] = useState<string | null>(null)
  const path = card.data?.profile?.avatar_path ?? ''
  useEffect(() => {
    let alive = true
    if (!path) { setPhoto(null); return }
    avatarUrl(path).then((u) => alive && setPhoto(u)).catch(() => alive && setPhoto(null))
    return () => { alive = false }
  }, [path])

  if (card.error) return <p className="error" role="alert">No se pudo cargar la ficha.</p>
  if (!card.data) return <p className="muted">Cargando ficha…</p>
  const { member, profile, apt, documents, courses } = card.data
  const name = profile?.full_name || profile?.email || '(sin nombre)'
  return (
    <section className={`card tech-card${apt === true ? ' is-apt' : apt === false ? ' not-apt' : ''}`} aria-label={`Ficha de ${name}`}>
      <div className="tech-head">
        {photo ? (
          <img src={photo} alt={`Foto de ${name}`} width={72} height={72} className="tech-photo" />
        ) : (
          <span aria-hidden="true" className="tech-photo tech-initial">{name.trim()[0]?.toUpperCase() ?? '?'}</span>
        )}
        <div>
          <h3>{name}</h3>
          <div className="muted">{profile?.job_title || 'Sin puesto indicado'} · {member.company_name}</div>
          <div>
            <span className="badge">{EXT_ROLE_LABEL[member.role]}</span>{' '}
            {member.status === 'disabled' && <span className="badge bad">Deshabilitado</span>}{' '}
            {apt === true && <span className="badge ok">Apto para trabajar</span>}
            {apt === false && <span className="badge bad">No apto</span>}
          </div>
        </div>
      </div>
      <dl className="tech-info">
        <dt>Correo</dt><dd>{profile?.email || '—'}</dd>
        <dt>Teléfono</dt><dd>{profile?.phone || '—'}</dd>
        <dt>Experiencia</dt><dd>{profile?.years_experience == null ? '—' : `${profile.years_experience} año(s)`}</dd>
        <dt>Especialidades</dt>
        <dd>{profile && profile.skills.length > 0 ? profile.skills.map((s) => <span key={s} className="badge">{s}</span>) : '—'}</dd>
      </dl>
      {documents.length > 0 && (
        <>
          <h4>Documentos personales <span className="muted">({documents.filter((d) => d.state === 'valid').length} de {documents.length} vigentes)</span></h4>
          <ul className="list">
            {documents.map((d) => (
              <li key={d.type_name}>
                <span>{d.type_name}{d.expires_on ? <span className="muted"> · vence {fmt(d.expires_on)}</span> : null}</span>
                {stateBadge(d.state)}
              </li>
            ))}
          </ul>
        </>
      )}
      {courses.length > 0 && (
        <>
          <h4>Cursos de seguridad <span className="muted">({courses.filter((c) => c.state === 'valid').length} de {courses.length} vigentes)</span></h4>
          <ul className="list">
            {courses.map((c) => (
              <li key={c.title}>
                <span>{c.title}{c.required ? <span className="muted"> · obligatorio</span> : null}{c.expires_at ? <span className="muted"> · vence {fmt(c.expires_at)}</span> : null}</span>
                {stateBadge(c.state)}
              </li>
            ))}
          </ul>
        </>
      )}
      {documents.length === 0 && courses.length === 0 && <p className="muted">Todavía no hay documentos ni cursos registrados.</p>}
      <button type="button" className="btn ghost" onClick={onClose}>Cerrar ficha</button>
    </section>
  )
}
