import { useRef, useState } from 'react'

/** Firma a mano sobre un lienzo (ratón, dedo o lápiz). Entrega un PNG pequeño o null si está vacío. */
export function SignaturePad({ onChange }: { onChange: (png: string | null) => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drawing = useRef(false)
  const drew = useRef(false)
  const [empty, setEmpty] = useState(true)

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = ref.current!
    const r = c.getBoundingClientRect()
    return { x: ((e.clientX - r.left) * c.width) / (r.width || c.width), y: ((e.clientY - r.top) * c.height) / (r.height || c.height) }
  }
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    drawing.current = true
    drew.current = false
    ref.current!.setPointerCapture?.(e.pointerId)
    ctx.lineWidth = 2.5
    ctx.lineCap = 'round'
    ctx.strokeStyle = '#111'
    const p = point(e)
    ctx.beginPath()
    ctx.moveTo(p.x, p.y)
  }
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    const p = point(e)
    ctx.lineTo(p.x, p.y)
    ctx.stroke()
    drew.current = true
  }
  const up = () => {
    if (!drawing.current) return
    drawing.current = false
    if (!drew.current) return
    setEmpty(false)
    onChange(ref.current!.toDataURL('image/png'))
  }
  const clear = () => {
    const c = ref.current!
    c.getContext('2d')?.clearRect(0, 0, c.width, c.height)
    drew.current = false
    setEmpty(true)
    onChange(null)
  }
  return (
    <div>
      <canvas
        ref={ref}
        width={480}
        height={160}
        className="signature"
        aria-label="Firma"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={up}
      />
      <div>
        <button type="button" className="btn ghost" onClick={clear} disabled={empty}>
          Borrar firma
        </button>
      </div>
    </div>
  )
}
