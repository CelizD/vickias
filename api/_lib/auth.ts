import type { SupabaseClient } from '@supabase/supabase-js'

export type AuthCheck =
  | { ok: true; userId: string }
  | { ok: false; status: 401 | 403; error: string }

/** Extrae el Bearer token de la cabecera Authorization. */
export function extractBearer(authHeader: string | undefined): string | null {
  return /^Bearer (.+)$/.exec(authHeader ?? '')?.[1] ?? null
}

/** Lee el claim `aal` del payload de un JWT ya verificado por Supabase Auth. */
export function jwtAal(jwt: string): string | null {
  const parts = jwt.split('.')
  if (parts.length !== 3) return null
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { aal?: unknown }
    return typeof payload.aal === 'string' ? payload.aal : null
  } catch {
    return null
  }
}

/**
 * Valida la sesión con Supabase Auth y exige `aal2` si la persona tiene 2FA activo
 * o pertenece a una empresa que exige 2FA (equivalente en servidor a `mfa_ok()`).
 */
export async function verifyUserWithMfa(admin: SupabaseClient, authHeader: string | undefined): Promise<AuthCheck> {
  const jwt = extractBearer(authHeader)
  if (!jwt) return { ok: false, status: 401, error: 'No autorizado' }
  const { data, error } = await admin.auth.getUser(jwt)
  if (error || !data.user) return { ok: false, status: 401, error: 'No autorizado' }
  if (jwtAal(jwt) !== 'aal2') {
    const { data: required, error: mfaErr } = await admin.rpc('user_requires_mfa', { p_user: data.user.id })
    if (mfaErr) {
      console.error('mfa verification failed', mfaErr.code ?? 'unknown')
      return { ok: false, status: 403, error: 'Se requiere verificación en dos pasos' }
    }
    if (required) return { ok: false, status: 403, error: 'Se requiere verificación en dos pasos' }
  }
  return { ok: true, userId: data.user.id }
}
