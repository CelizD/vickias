export const PASSWORD_MIN = 10
const PASSWORD_MAX = 72 // límite de bcrypt: más allá se ignora en silencio

export function checkNewPassword(password: string, confirm: string): string | null {
  if (password.length < PASSWORD_MIN) return `La contraseña debe tener al menos ${PASSWORD_MIN} caracteres.`
  if (new TextEncoder().encode(password).length > PASSWORD_MAX) return `La contraseña admite hasta ${PASSWORD_MAX} caracteres.`
  if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return 'Usa letras y números.'
  if (password !== confirm) return 'Las contraseñas no coinciden.'
  return null
}
