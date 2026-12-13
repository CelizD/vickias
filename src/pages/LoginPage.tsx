import { AuthForm } from '../components/AuthForm'

export function LoginPage() {
  return (
    <main className="center">
      <h1>QSS Communication</h1>
      <p className="muted">Comunicación y cumplimiento con proveedores y técnicos externos.</p>
      <AuthForm />
    </main>
  )
}
