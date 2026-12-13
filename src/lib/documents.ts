export const MAX_FILE_BYTES = 10 * 1024 * 1024
export type AllowedMime = 'application/pdf' | 'image/jpeg' | 'image/png'

export type ComplianceState = 'missing' | 'pending' | 'rejected' | 'valid' | 'expiring' | 'expired'

export const STATE_LABEL: Record<ComplianceState, string> = {
  missing: 'Falta',
  pending: 'En revisión',
  rejected: 'Rechazado',
  valid: 'Vigente',
  expiring: 'Por vencer',
  expired: 'Vencido',
}

/** ok = cuenta como cumplido; warn = atención; bad = incumple. */
export const STATE_TONE: Record<ComplianceState, 'ok' | 'warn' | 'bad'> = {
  valid: 'ok',
  expiring: 'warn',
  pending: 'warn',
  missing: 'bad',
  rejected: 'bad',
  expired: 'bad',
}

export const ALERT_LABEL: Record<string, string> = {
  d30: 'vence en 30 días o menos',
  d15: 'vence en 15 días o menos',
  d7: 'vence en 7 días o menos',
  expired: 'ya venció',
}

/** Detecta el tipo real por los primeros bytes (no se confía en la extensión ni en el tipo que declara el navegador). */
export function sniffMime(b: Uint8Array): AllowedMime | null {
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) return 'application/pdf'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (
    b.length >= 8 &&
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)
  ) {
    return 'image/png'
  }
  return null
}

export async function validateFile(file: File): Promise<{ ok: true; mime: AllowedMime } | { ok: false; error: string }> {
  if (file.size < 1) return { ok: false, error: 'El archivo está vacío.' }
  if (file.size > MAX_FILE_BYTES) return { ok: false, error: 'El archivo debe pesar hasta 10 MB.' }
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const mime = sniffMime(head)
  if (!mime) return { ok: false, error: 'Solo se aceptan archivos PDF, JPG o PNG.' }
  return { ok: true, mime }
}

/** Nombre seguro para la ruta de almacenamiento (solo A-Z a-z 0-9 . _ -), conservando la extensión. */
export function safeFileName(name: string): string {
  const cleaned = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '')
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 ? cleaned.slice(dot).slice(0, 8) : ''
  const base = (dot > 0 ? cleaned.slice(0, dot) : cleaned).slice(0, 80) || 'archivo'
  return `${base}${ext}`
}

export function buildStoragePath(tenantId: string, companyId: string, fileName: string, uniqueId: string): string {
  return `${tenantId}/${companyId}/${uniqueId}-${safeFileName(fileName)}`
}

/** Días hasta una fecha (YYYY-MM-DD), contados en días calendario locales. Negativo si ya pasó. */
export function daysUntil(isoDate: string, today: Date = new Date()): number {
  const [y, m, d] = isoDate.split('-').map(Number)
  const target = Date.UTC(y, m - 1, d)
  const start = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())
  return Math.round((target - start) / 86400000)
}

export function describeExpiry(isoDate: string | null, today: Date = new Date()): string {
  if (!isoDate) return 'Sin vencimiento'
  const days = daysUntil(isoDate, today)
  if (days < 0) return `Venció hace ${-days} día(s)`
  if (days === 0) return 'Vence hoy'
  return `Vence en ${days} día(s)`
}

export type AttachmentMime = AllowedMime | 'application/xml'
export type AvatarMime = 'image/jpeg' | 'image/png' | 'image/webp'

/** Detecta el tipo real de imagen para avatares (JPG, PNG o WebP) por sus bytes iniciales. */
export function sniffAvatarMime(b: Uint8Array): AvatarMime | null {
  const base = sniffMime(b)
  if (base === 'image/jpeg' || base === 'image/png') return base
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

/** XML (factura electrónica): empieza con "<?xml" y rechaza SVG/XHTML/DOCTYPE/ENTITY. */
export function looksLikeXml(b: Uint8Array): boolean {
  let i = 0
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) i = 3
  while (i < b.length && (b[i] === 0x20 || b[i] === 0x09 || b[i] === 0x0a || b[i] === 0x0d)) i++
  if (![0x3c, 0x3f, 0x78, 0x6d, 0x6c].every((v, k) => b[i + k] === v)) return false
  const preview = new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(i))
  return !/<(?:!doctype|!entity|svg\b|html\b|script\b)|xmlns[^>]*xhtml/i.test(preview)
}

/** Como validateFile, pero también acepta XML (por ejemplo, el CFDI de una factura). */
export async function validateAttachment(file: File): Promise<{ ok: true; mime: AttachmentMime } | { ok: false; error: string }> {
  if (file.size < 1) return { ok: false, error: 'El archivo está vacío.' }
  if (file.size > MAX_FILE_BYTES) return { ok: false, error: 'El archivo debe pesar hasta 10 MB.' }
  const head = new Uint8Array(await file.slice(0, 512).arrayBuffer())
  const mime = sniffMime(head)
  if (mime) return { ok: true, mime }
  if (looksLikeXml(head)) return { ok: true, mime: 'application/xml' }
  return { ok: false, error: 'Solo se aceptan archivos PDF, JPG, PNG o XML.' }
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}
