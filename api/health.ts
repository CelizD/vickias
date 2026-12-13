import type { VercelRequest, VercelResponse } from '@vercel/node'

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
    },
  })
}
