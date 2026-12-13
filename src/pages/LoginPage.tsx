import { AuthForm } from '../components/AuthForm'
import { BrandLogo } from '../components/BrandLogo'
import { LegalLinks } from '../components/LegalLinks'

export function LoginPage() {
  return (
    <main className="auth-page">
      <section className="auth-card">
        <BrandLogo height={72} className="auth-logo" />
        <h1>Comunicación con tus proveedores</h1>
        <p className="muted">Trabajos, documentos, turnos y mensajes con proveedores y técnicos externos, en un solo lugar.</p>
        <AuthForm />
        <LegalLinks />
      </section>
    </main>
  )
}
