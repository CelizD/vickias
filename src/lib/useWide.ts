import { useEffect, useState } from 'react'

/** true en pantallas anchas (≥ 1024 px). Sin `matchMedia` (pruebas, navegadores viejos) se asume pantalla angosta. */
export function useWide(): boolean {
  const q = '(min-width: 1024px)'
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(q).matches)
  useEffect(() => {
    if (!window.matchMedia) return
    const mq = window.matchMedia(q)
    const on = () => setWide(mq.matches)
    on()
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  return wide
}
