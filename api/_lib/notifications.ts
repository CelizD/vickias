import { digestEmail } from './templates.js'

export interface PendingRow {
  id: string
  user_id: string
  title: string
  body: string
  email_attempts: number
}

export interface Recipient {
  email: string
  name: string
}

export const MAX_ATTEMPTS = 5

export interface DigestDeps {
  fetchPending(): Promise<PendingRow[]>
  recipients(userIds: string[]): Promise<Map<string, Recipient>>
  send(to: string, email: { subject: string; html: string; text: string }): Promise<void>
  markSent(ids: string[]): Promise<void>
  markSkipped(ids: string[]): Promise<void>
  markFailed(rows: Array<{ id: string; attempts: number; final: boolean }>): Promise<void>
  appUrl: string
}

export function groupByUser(rows: PendingRow[]): Map<string, PendingRow[]> {
  const out = new Map<string, PendingRow[]>()
  for (const r of rows) {
    const list = out.get(r.user_id) ?? []
    list.push(r)
    out.set(r.user_id, list)
  }
  return out
}

/** Envía UN correo por persona con todas sus novedades pendientes. Un fallo de una persona no detiene a las demás. */
export async function sendDigests(deps: DigestDeps): Promise<{ sent: number; failed: number; skipped: number }> {
  const rows = await deps.fetchPending()
  if (rows.length === 0) return { sent: 0, failed: 0, skipped: 0 }
  const groups = groupByUser(rows)
  const recipients = await deps.recipients([...groups.keys()])
  let sent = 0
  let failed = 0
  let skipped = 0

  for (const [userId, items] of groups) {
    const to = recipients.get(userId)
    if (!to?.email) {
      await deps.markSkipped(items.map((i) => i.id))
      skipped += items.length
      continue
    }
    try {
      await deps.send(to.email, digestEmail({ name: to.name, items, appUrl: deps.appUrl }))
      await deps.markSent(items.map((i) => i.id))
      sent += items.length
    } catch {
      await deps.markFailed(items.map((i) => ({ id: i.id, attempts: i.email_attempts + 1, final: i.email_attempts + 1 >= MAX_ATTEMPTS })))
      failed += items.length
    }
  }
  return { sent, failed, skipped }
}
