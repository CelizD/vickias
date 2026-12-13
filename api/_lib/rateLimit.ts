import type { SupabaseClient } from '@supabase/supabase-js'

/** Dirección del cliente tras el proxy de Vercel (primer valor de x-forwarded-for). */
export function clientIp(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers['x-forwarded-for']
  const first = (Array.isArray(raw) ? raw[0] : raw)?.split(',')[0]?.trim()
  const real = headers['x-real-ip']
  const value = first || (Array.isArray(real) ? real[0] : real) || 'unknown'
  return value.slice(0, 64)
}

export interface LimitRule {
  /** Nombre corto de la ruta, p. ej. `qss-webhook`. */
  name: string
  limit: number
  windowSeconds: number
}

/**
 * true = puede continuar. Si la base de datos falla se deja pasar (el límite es una defensa extra, no debe
 * tumbar el servicio) y se registra el error.
 */
export async function allow(admin: Pick<SupabaseClient, 'rpc'>, rule: LimitRule, subject: string): Promise<boolean> {
  const { data, error } = await admin.rpc('rate_limit_hit', {
    p_key: `${rule.name}:${subject}`.slice(0, 200),
    p_limit: rule.limit,
    p_window_seconds: rule.windowSeconds,
  })
  if (error) {
    console.error('rate-limit failed', error.message)
    return true
  }
  return data === true
}

export const LIMITS = {
  webhook: { name: 'qss-webhook', limit: 120, windowSeconds: 60 },
  invitation: { name: 'send-invitation', limit: 20, windowSeconds: 3600 },
  connect: { name: 'qss-connect', limit: 10, windowSeconds: 600 },
  billing: { name: 'billing', limit: 20, windowSeconds: 600 },
  sync: { name: 'qss-sync', limit: 12, windowSeconds: 600 },
  support: { name: 'support', limit: 60, windowSeconds: 600 },
} satisfies Record<string, LimitRule>
