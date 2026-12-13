import { isSupabaseConfigured, supabaseConfigProblem } from '../lib/supabase'

/** Pantalla de estado: aparece cuando falta o está mal la configuración de Supabase. */
export function StatusPage() {
  return (
    <main className="status">
      <h1>QSS Communication</h1>
      <p>Portal para proveedores y técnicos externos.</p>
      <ul>
        <li>Aplicación: en línea</li>
        <li>Supabase: {isSupabaseConfigured ? 'configurado' : 'sin configurar'}</li>
      </ul>
      {supabaseConfigProblem && (
        <p className="error" role="alert">
          {supabaseConfigProblem}
        </p>
      )}
    </main>
  )
}
