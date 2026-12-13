/** Enlace que recibe la persona invitada. El token solo vive en el enlace; en base de datos solo hay su hash. */
export function buildInviteLink(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/invitar/${encodeURIComponent(token)}`
}

export function buildInviteMailto(email: string, link: string, tenantName: string): string {
  const subject = `Invitación a QSS Communication · ${tenantName}`
  const body = `${tenantName} te invitó a QSS Communication.\n\nCrea tu cuenta o inicia sesión con este correo y acepta la invitación (vigente 7 días):\n${link}`
  return `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
}

/** Convierte un nombre en un slug válido para la base de datos (a-z, 0-9, guiones; 3 a 50 caracteres). */
export function slugify(name: string): string {
  const base = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '')
  return base.length >= 3 ? base : `${base}-co`.replace(/^-/, 'co-')
}

export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
}
