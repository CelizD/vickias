/** Logotipo de QSS Communication (misma identidad visual que QSS). */
export function BrandLogo({ height = 36, className = '' }: { height?: number; className?: string }) {
  return <img src="/logo/qss-communication.png" alt="QSS Communication" style={{ height }} className={`brand-logo ${className}`} />
}
