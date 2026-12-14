/** Copia local de lo último que se vio, para consultar sin señal. Aislada por usuario y borrada al cerrar sesión. */
const PREFIX = 'qsscomm.cache.'
let activeScope: string | null = null

const scoped = (key: string) => `${PREFIX}${activeScope ? `${activeScope}.` : ''}${key}`

export function cacheSetScope(userId: string | null): void {
  if (activeScope !== userId) {
    cacheClear()
    activeScope = userId
  }
}

export function cacheSet(key: string, value: unknown): void {
  try {
    localStorage.setItem(scoped(key), JSON.stringify(value))
  } catch {
    /* sin espacio o bloqueado: no es crítico */
  }
}

export function cacheGet<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(scoped(key))
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

export function cacheClear(): void {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k)
  } catch {
    /* ignorar */
  }
}
