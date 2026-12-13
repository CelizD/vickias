import { THEME_LABEL, useTheme, type Theme } from '../lib/theme'

/** Selector de apariencia (claro, oscuro, alto contraste o el del dispositivo). */
export function ThemeSwitch() {
  const [theme, setTheme] = useTheme()
  return (
    <label className="theme-switch">
      Apariencia
      <select value={theme} onChange={(e) => setTheme(e.target.value as Theme)}>
        {(Object.keys(THEME_LABEL) as Theme[]).map((t) => (
          <option key={t} value={t}>{THEME_LABEL[t]}</option>
        ))}
      </select>
    </label>
  )
}
