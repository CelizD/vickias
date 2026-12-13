/** Primera letra o número de un nombre, en mayúscula, para el círculo de inicial. */
export function initialOf(name: string): string {
  return (name.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase()
}
