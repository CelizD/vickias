/** Logotipo de QSS Communication, con fondo transparente. Hay una versión para fondo claro y otra para oscuro (se elige por tema). */
export function BrandLogo({ height = 36, className = '' }: { height?: number; className?: string }) {
  return (
    <>
      <img src="/logo/qss-communication.png" alt="QSS Communication" style={{ height }} className={`brand-logo logo-light ${className}`} />
      <img src="/logo/qss-communication-dark.png" alt="" aria-hidden="true" style={{ height }} className={`brand-logo logo-dark ${className}`} />
    </>
  )
}
