/**
 * ¿Se abrió la app desde un enlace de recuperación de contraseña? Se lee al cargar, antes de que el cliente de Supabase
 * limpie la dirección, para no perder el aviso si el evento llega antes de que la pantalla lo escuche.
 */
export const RECOVERY_HINT: boolean = typeof window !== 'undefined' && /(^|[#&?])type=recovery(&|$)/.test(`${window.location.hash}${window.location.search}`)
