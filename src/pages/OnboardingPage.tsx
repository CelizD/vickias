import { useState, type FormEvent } from 'react'
import { ErrorNote, Shell } from '../components/Shell'
import { createContractor, createTenant } from '../lib/api'
import { slugify } from '../lib/invitations'

export function OnboardingPage({ onDone }: { onDone: () => void }) {
  const [kind, setKind] = useState<'tenant' | 'contractor'>('tenant')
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
      const create = kind === 'contractor' ? createContractor : createTenant
      try {
        await create(name.trim(), base)
      } catch (err) {
        if (err instanceof Error && /duplicate|unique|already/i.test(err.message)) {
          await create(name.trim(), `${base}-${Math.random().toString(36).slice(2, 6)}`)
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
    <Shell title={kind === 'contractor' ? 'Crea tu cuenta de contratista' : 'Crea tu empresa'}>
      <div className="onboard">
        <div>
          <div className="tabs" role="tablist" aria-label="Tipo de cuenta">
            <button type="button" role="tab" aria-selected={kind === 'tenant'} className={kind === 'tenant' ? 'active' : ''} onClick={() => setKind('tenant')}>
              Empresa cliente (uso QSS)
            </button>
            <button type="button" role="tab" aria-selected={kind === 'contractor'} className={kind === 'contractor' ? 'active' : ''} onClick={() => setKind('contractor')}>
              Contratista / técnico externo
            </button>
          </div>
          <p>
            {kind === 'contractor'
              ? 'Registra tu empresa de mantenimiento o cuenta de técnico independiente con plan contratista para recibir órdenes de varias empresas cliente.'
              : 'Registra la empresa que va a comunicarse con sus proveedores y técnicos externos. Si te invitaron, abre el enlace de tu invitación en lugar de crear una empresa.'}
          </p>
          <form className="card form" onSubmit={submit}>
            <label>
              {kind === 'contractor' ? 'Nombre de tu empresa o técnico' : 'Nombre de la empresa'}
              <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} />
            </label>
            <ErrorNote message={error} />
            <button className="btn" disabled={busy}>
              {busy ? 'Creando…' : kind === 'contractor' ? 'Crear cuenta contratista' : 'Crear empresa'}
            </button>
          </form>
        </div>
        <aside className="card steps">
          <h2>Después podrás</h2>
          {kind === 'contractor' ? (
            <ol>
              <li><strong>Atender a varias empresas</strong><span>Un solo inicio de sesión y un plan contratista más accesible.</span></li>
              <li><strong>Recibir y aceptar órdenes</strong><span>Mantenimiento preventivo y correctivo directo desde QSS.</span></li>
              <li><strong>Reportar y cotizar</strong><span>Evidencia, firma de cierre, chat y facturación en un solo lugar.</span></li>
            </ol>
          ) : (
            <ol>
              <li><strong>Invitar a tus proveedores</strong><span>Crea sus empresas y manda invitaciones por correo.</span></li>
              <li><strong>Pedir trabajos y documentos</strong><span>Asigna trabajos, turnos y revisa su cumplimiento.</span></li>
              <li><strong>Conectar QSS (opcional)</strong><span>Ofrece órdenes de trabajo de QSS a tus proveedores.</span></li>
            </ol>
          )}
        </aside>
      </div>
    </Shell>
  )
}
