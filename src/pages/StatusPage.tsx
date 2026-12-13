import { isSupabaseConfigured } from '../lib/supabase'

/** Pantalla provisional de la Fase 0: confirma que el despliegue y la configuración funcionan. */
export function StatusPage() {
  return (
    <main className="status">
      <h1>QSS Communication</h1>
      <p>Portal para proveedores y técnicos externos.</p>
      <ul>
        <li>Aplicación: en línea</li>
        <li>Supabase: {isSupabaseConfigured ? 'configurado' : 'sin configurar (ver .env.example)'}</li>
      </ul>
    </main>
  )
}
