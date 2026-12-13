import { Link } from 'react-router-dom'
import { hasPlaceholders, legalEntity, privacyDoc, termsDoc, LEGAL_VERSION } from '../lib/legal'

/** Páginas públicas /privacidad y /terminos. Son un borrador hasta que un abogado las revise. */
export function LegalPage({ kind }: { kind: 'privacy' | 'terms' }) {
  const entity = legalEntity()
  const doc = kind === 'privacy' ? privacyDoc(entity) : termsDoc(entity)
  return (
    <main className="content legal">
      <p><Link className="back-link" to="/">← Volver</Link></p>
      <h1>{doc.title}</h1>
      <p className="muted">Versión {LEGAL_VERSION}</p>
      {hasPlaceholders(entity) && (
        <p role="alert" className="error">
          Borrador: faltan datos de la empresa operadora (VITE_LEGAL_ENTITY, VITE_LEGAL_ADDRESS, VITE_LEGAL_EMAIL). No publicar así.
        </p>
      )}
      {doc.sections.map((s) => (
        <section key={s.heading}>
          <h2>{s.heading}</h2>
          {s.body.map((p, i) => <p key={i}>{p}</p>)}
        </section>
      ))}
      <p className="muted">
        <Link to={kind === 'privacy' ? '/terminos' : '/privacidad'}>{kind === 'privacy' ? 'Términos de uso' : 'Aviso de privacidad'}</Link>
      </p>
    </main>
  )
}
