import { useEffect, useState } from 'react'
import { BrandLogo } from './BrandLogo'

export type GuideKind = 'staff' | 'external'

export const GUIDE_STEPS: Record<GuideKind, { title: string; steps: string[] }> = {
  staff: {
    title: 'Bienvenido a QSS Communication',
    steps: [
      'Externos: invita a tus proveedores y técnicos con un enlace; ellos crean su cuenta y quedan ligados a tu empresa.',
      'Documentos: define qué documentos exiges y revisa lo que suben; el sistema avisa antes de que venzan.',
      'Trabajos: crea trabajos, asígnalos y revisa la evidencia y los reportes firmados.',
      'Seguridad: administra cursos y permisos de trabajo; el código QR indica si una persona es apta.',
      'Contratos, cotizaciones y facturas: da seguimiento a la relación comercial con cada proveedor.',
      'Reportes: descarga en CSV el cumplimiento, los incidentes, las evaluaciones y los pagos.',
      'Plan y QSS: revisa tu plan y conecta tu QSS para recibir las órdenes de trabajo.',
    ],
  },
  external: {
    title: 'Bienvenido a tu portal',
    steps: [
      'Documentos: sube lo que tu cliente te pide y vigila los vencimientos; sin documentos vigentes no podrás entrar a trabajar.',
      'Seguridad: completa los cursos y consulta tu código QR de acceso.',
      'Trabajos: revisa lo asignado, registra tu entrada y salida, sube evidencia y envía el reporte con tu firma.',
      'Mensajes y comunicados: aquí te escribe tu cliente; confirma los comunicados importantes.',
      'Mi perfil: completa tus datos y tus especialidades, y elige qué avisos quieres recibir.',
      'Si eres responsable de tu empresa: gestiona a tu equipo, tus cotizaciones y facturas.',
    ],
  },
}

const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1)
const key = (userId: string, kind: GuideKind) => `qssc:welcome:${userId}:${kind}`
export const guideSeen = (userId: string, kind: GuideKind): boolean => {
  try { return localStorage.getItem(key(userId, kind)) === '1' } catch { return true }
}
const markSeen = (userId: string, kind: GuideKind) => { try { localStorage.setItem(key(userId, kind), '1') } catch { /* sin almacenamiento */ } }

/** Guía corta de primeros pasos: se muestra sola la primera vez y se reabre con el botón «Guía». */
export function WelcomeGuide({ userId, kind, open, onClose }: { userId: string; kind: GuideKind; open: boolean; onClose: () => void }) {
  const close = () => { markSeen(userId, kind); onClose() }
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { markSeen(userId, kind); onClose() } }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, userId, kind, onClose])
  if (!open) return null
  const g = GUIDE_STEPS[kind]
  return (
    <div className="guide-backdrop">
      <section className="guide" role="dialog" aria-modal="true" aria-label={g.title}>
        <BrandLogo height={44} />
        <h2>{g.title}</h2>
        <p className="muted">Estos son los pasos principales. Puedes volver a verlos con el botón «Guía».</p>
        <ol className="guide-steps">
          {g.steps.map((s) => {
            const i = s.indexOf(':')
            return (
              <li key={s}>
                {i > 0 ? <><strong>{s.slice(0, i)}</strong><span>{cap(s.slice(i + 1).trim())}</span></> : <span>{s}</span>}
              </li>
            )
          })}
        </ol>
        <button className="btn" onClick={close}>Entendido</button>
      </section>
    </div>
  )
}

/** Estado de apertura: abierta si nunca se vio; `reopen` la muestra de nuevo. */
export function useGuide(userId: string | undefined, kind: GuideKind | undefined) {
  const [open, setOpen] = useState(() => Boolean(userId && kind && !guideSeen(userId, kind)))
  return { open, reopen: () => setOpen(true), close: () => setOpen(false) }
}
