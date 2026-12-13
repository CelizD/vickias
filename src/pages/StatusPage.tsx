import { BrandLogo } from '../components/BrandLogo'
import { isSupabaseConfigured, supabaseConfigProblem } from '../lib/supabase'

/** Pantalla de estado: aparece cuando falta o está mal la configuración de Supabase. */
export function StatusPage() {
  return (
    <main className="status">
      <BrandLogo height={48} />
      <h1>QSS Communication</h1>
      <p className="muted">Portal para proveedores y técnicos externos.</p>
      <ul className="status-list">
        <li><span className="dot ok" aria-hidden="true" />Aplicación: en línea</li>
        <li><span className={`dot ${isSupabaseConfigured ? 'ok' : 'bad'}`} aria-hidden="true" />Supabase: {isSupabaseConfigured ? 'configurado' : 'sin configurar'}</li>
      </ul>
      {supabaseConfigProblem && (
        <p className="error" role="alert">
          {supabaseConfigProblem}
        </p>
      )}
    </main>
  )
}
