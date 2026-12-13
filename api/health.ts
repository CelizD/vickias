import type { VercelRequest, VercelResponse } from '@vercel/node'
import { parseKey } from './_lib/crypto.js'
import { resolveAppUrl } from './_lib/mail.js'

/** Verificación de salud para el despliegue. No expone secretos, solo si están definidos. */
export default function handler(_req: VercelRequest, res: VercelResponse) {
  res.setHeader('Cache-Control', 'no-store')
  res.status(200).json({
    ok: true,
    service: 'qss-communication',
    config: {
      supabaseUrl: Boolean(process.env.VITE_SUPABASE_URL),
      serviceRole: Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY),
      stripe: Boolean(process.env.STRIPE_SECRET_KEY),
      // Válidas (no solo definidas): las que hacen falta para conectar QSS.
      encryptionKeyValid: parseKey(process.env.INTEGRATION_ENCRYPTION_KEY) !== null,
      appUrlValid: resolveAppUrl(process.env.APP_URL) !== null,
      cronSecret: Boolean(process.env.CRON_SECRET),
    },
  })
}
