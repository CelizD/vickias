import { AuthForm } from '../components/AuthForm'
import { LegalLinks } from '../components/LegalLinks'

const POINTS: Array<[string, string]> = [
  ['Un solo lugar', 'Trabajos, turnos, mensajes y comunicados con tus proveedores.'],
  ['Cumplimiento al día', 'Documentos, cursos y vencimientos con avisos automáticos.'],
  ['Acceso seguro', 'Cada empresa ve solo lo suyo, con verificación en dos pasos.'],
]

export function LoginPage() {
  return (
    <main className="auth-page">
      <section className="auth-hero">
        <p className="auth-brand">QSS Communication</p>
        <h1>Comunicación y cumplimiento con tus proveedores y técnicos externos</h1>
        <ul className="auth-points">
          {POINTS.map(([t, d]) => (
            <li key={t}>
              <strong>{t}</strong>
              <span>{d}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="auth-card">
        <AuthForm />
        <LegalLinks />
      </section>
    </main>
  )
}
