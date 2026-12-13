import { createClient, type SupabaseClient } from '@supabase/supabase-js'

/** Revisa la configuración y devuelve qué está mal (sin mostrar nunca el valor de las claves). */
export function configProblem(url: string | undefined, key: string | undefined): string | null {
  if (!url && !key) return 'Faltan VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY (se definen en Vercel y requieren volver a desplegar).'
  if (!url) return 'Falta VITE_SUPABASE_URL.'
  if (!key) return 'Falta VITE_SUPABASE_ANON_KEY.'
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') return 'VITE_SUPABASE_URL debe empezar con https://'
    if (u.pathname !== '/' && u.pathname !== '') return 'VITE_SUPABASE_URL debe ser solo la dirección del proyecto (sin /rest/v1 ni nada después).'
  } catch {
    return 'VITE_SUPABASE_URL no es una dirección válida (debe verse como https://xxxx.supabase.co, sin comillas ni espacios).'
  }
  if (/\s/.test(key) || key.startsWith('"') || key.startsWith("'")) return 'VITE_SUPABASE_ANON_KEY tiene espacios o comillas.'
  if (key.startsWith('sb_secret_')) return 'VITE_SUPABASE_ANON_KEY lleva la clave SECRETA. Usa la publishable (sb_publishable_…) y cambia la secreta: quedó expuesta.'
  return null
}

const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim()
const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim()

export const supabaseConfigProblem = configProblem(url, anonKey)
export const isSupabaseConfigured = supabaseConfigProblem === null

function build(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null
  try {
    // Solo la clave pública: la seguridad real la aplica RLS.
    return createClient(url as string, anonKey as string, { auth: { persistSession: true, autoRefreshToken: true } })
  } catch {
    return null
  }
}

/** Cliente del navegador. Si la configuración es inválida no se rompe la página: queda en null y se explica el motivo. */
export const supabase = build()
