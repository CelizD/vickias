import type { VercelRequest, VercelResponse } from './_lib/http-types.js'
import { parseKey } from './_lib/crypto.js'
import { resolveAppUrl } from './_lib/mail.js'

/** La clave de servicio no puede ser la publicable/anon: con esa, RLS esconde todo y los permisos fallan. */
function serviceRoleKind(k: string | undefined): string {
  if (!k) return 'missing'
  if (k.startsWith('sb_secret_')) return 'secret'
  if (k.startsWith('sb_publishable_')) return 'publishable (incorrecta)'
  try {
    const role = JSON.parse(Buffer.from(k.split('.')[1] ?? '', 'base64url').toString('utf8')).role
    return role === 'service_role' ? 'service_role' : `${String(role)} (incorrecta)`
  } catch {
    return 'desconocida'
  }
}

/** Verificación de salud para el despliegue. No expone secretos, solo si están definidos. */
export default function handler(_req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.status(200).json({
    ok: true,
    service: 'qss-communication',
    config: {
      supabaseUrl: Boolean(process.env.VITE_SUPABASE_URL),
      serviceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
      serviceRoleKind: serviceRoleKind(process.env.SUPABASE_SERVICE_ROLE_KEY),
      stripe: Boolean(process.env.STRIPE_SECRET_KEY),
      // Válidas (no solo definidas): las que hacen falta para conectar QSS.
      encryptionKeyValid: parseKey(process.env.INTEGRATION_ENCRYPTION_KEY) !== null,
      appUrlValid: resolveAppUrl(process.env.APP_URL) !== null,
      cronSecret: Boolean(process.env.CRON_SECRET),
    },
  })
}
