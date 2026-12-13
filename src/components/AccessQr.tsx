import { useEffect, useState } from 'react'

/** Dibuja un QR en el navegador (no se envía a ningún servicio). */
export function AccessQr({ text, label }: { text: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    import('qrcode')
      .then((m) => m.default.toDataURL(text, { margin: 1, width: 240, errorCorrectionLevel: 'M' }))
      .then((url) => alive && setSrc(url))
      .catch(() => alive && setSrc(null))
    return () => {
      alive = false
    }
  }, [text])
  return src ? <img src={src} alt={label} width={240} height={240} /> : <p className="muted">Generando código…</p>
}
