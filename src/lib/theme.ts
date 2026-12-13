import { useCallback, useEffect, useState } from 'react'

export type Theme = 'light' | 'dark' | 'high-contrast' | 'system'
const KEY = 'qssc_theme'

export const THEME_LABEL: Record<Theme, string> = { light: 'Claro', dark: 'Oscuro', 'high-contrast': 'Alto contraste', system: 'Según el dispositivo' }

export function storedTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'light' || v === 'dark' || v === 'high-contrast' || v === 'system') return v
  } catch { /* sin almacenamiento */ }
  return 'light'
}

function resolve(t: Theme): 'light' | 'dark' | 'high-contrast' {
  if (t !== 'system') return t
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export function applyTheme(t: Theme): void {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = resolve(t)
}

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setThemeState] = useState<Theme>(storedTheme)
  useEffect(() => {
    applyTheme(theme)
    if (theme !== 'system' || typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const on = () => applyTheme('system')
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [theme])
  const setTheme = useCallback((t: Theme) => {
    setThemeState(t)
    try { localStorage.setItem(KEY, t) } catch { /* sin almacenamiento */ }
  }, [])
  return [theme, setTheme]
}
