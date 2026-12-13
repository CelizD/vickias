import { timingSafeEqual } from 'node:crypto'

/** Valida `Authorization: Bearer <CRON_SECRET>` (Vercel Cron lo envía solo si CRON_SECRET está definido). */
export function isAuthorizedCron(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || secret.length < 16 || !header) return false
  const match = /^Bearer (.+)$/.exec(header)
  if (!match) return false
  const given = Buffer.from(match[1])
  const expected = Buffer.from(secret)
  return given.length === expected.length && timingSafeEqual(given, expected)
}
