import { useState, type FormEvent } from 'react'
import { ErrorNote, Shell } from '../components/Shell'
import { createTenant } from '../lib/api'
import { slugify } from '../lib/invitations'

export function OnboardingPage({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      // Si el slug ya existe se reintenta con un sufijo corto.
      const base = slugify(name)
      try {
        await createTenant(name.trim(), base)
      } catch (err) {
        if (err instanceof Error && /duplicate|unique|already/i.test(err.message)) {
          await createTenant(name.trim(), `${base}-${Math.random().toString(36).slice(2, 6)}`)
        } else {
          throw err
        }
      }
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo crear la empresa.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Crea tu empresa">
      <div className="onboard">
        <div>
          <p>
            Registra la empresa que va a comunicarse con sus proveedores y técnicos externos. Si te invitaron, abre el enlace
            de tu invitación en lugar de crear una empresa.
          </p>
          <form className="card form" onSubmit={submit}>
            <label>
              Nombre de la empresa
              <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
            </label>
            <ErrorNote message={error} />
            <button className="btn" disabled={busy}>
              {busy ? 'Creando…' : 'Crear empresa'}
            </button>
          </form>
        </div>
        <aside className="card steps">
          <h2>Después podrás</h2>
          <ol>
            <li><strong>Invitar a tus proveedores</strong><span>Crea sus empresas y manda invitaciones por correo.</span></li>
            <li><strong>Pedir trabajos y documentos</strong><span>Asigna trabajos, turnos y revisa su cumplimiento.</span></li>
            <li><strong>Conectar QSS (opcional)</strong><span>Ofrece órdenes de trabajo de QSS a tus proveedores.</span></li>
          </ol>
        </aside>
      </div>
    </Shell>
  )
}
