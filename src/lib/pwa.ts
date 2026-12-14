/** Registra el service worker (solo en producción; en desarrollo estorba al recargar). */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => undefined)
  })
}

/** Lee `?open=<destino>` (de un aviso push) y lo quita de la barra de direcciones. */
export function consumeOpenParam<T extends string>(allowed: readonly T[]): T | null {
  if (typeof window === 'undefined') return null
  const p = new URLSearchParams(window.location.search)
  const v = p.get('open')
  if (v === null) return null
  p.delete('open')
  const qs = p.toString()
  window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash)
  return (allowed as readonly string[]).includes(v) ? (v as T) : null
}

/** Lee `?verify=<código>` (del QR de un pase de acceso) y lo quita de la barra de direcciones. */
export function consumeVerifyParam(): string | null {
  if (typeof window === 'undefined') return null
  const p = new URLSearchParams(window.location.search)
  const v = p.get('verify')
  if (v === null) return null
  p.delete('verify')
  const qs = p.toString()
  window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash)
  return /^[0-9A-Fa-f]{16}$/.test(v) ? v.toUpperCase() : null
}

/** Lee `?billing=success|cancel` (al regresar de Stripe) y lo quita de la barra de direcciones. */
export function consumeBillingParam(): 'success' | 'cancel' | null {
  if (typeof window === 'undefined') return null
  const p = new URLSearchParams(window.location.search)
  const v = p.get('billing')
  if (v === null) return null
  p.delete('billing')
  const qs = p.toString()
  window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash)
  return v === 'success' || v === 'cancel' ? v : null
}
