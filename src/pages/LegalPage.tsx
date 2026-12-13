import { BrandLogo } from '../components/BrandLogo'
import { Link } from 'react-router-dom'
import { hasPlaceholders, legalEntity, privacyDoc, termsDoc, LEGAL_VERSION } from '../lib/legal'

/** Páginas públicas /privacidad y /terminos. Son un borrador hasta que un abogado las revise. */
export function LegalPage({ kind }: { kind: 'privacy' | 'terms' }) {
  const entity = legalEntity()
  const doc = kind === 'privacy' ? privacyDoc(entity) : termsDoc(entity)
  return (
    <main className="content legal">
      <header className="legal-top">
        <BrandLogo height={34} />
        <Link className="back-link" to="/">← Volver</Link>
      </header>
      <h1>{doc.title}</h1>
      <p className="muted">Versión {LEGAL_VERSION}</p>
      <nav className="legal-toc" aria-label="Contenido">
        {doc.sections.map((s, i) => <a key={s.heading} href={`#sec-${i}`}>{s.heading}</a>)}
      </nav>
      {hasPlaceholders(entity) && (
        <p role="alert" className="error">
          Borrador: faltan datos de la empresa operadora (VITE_LEGAL_ENTITY, VITE_LEGAL_ADDRESS, VITE_LEGAL_EMAIL). No publicar así.
        </p>
      )}
      {doc.sections.map((s, i) => (
        <section key={s.heading} id={`sec-${i}`}>
          <h2>{s.heading}</h2>
          {s.body.map((p, j) => <p key={j}>{p}</p>)}
        </section>
      ))}
      <p className="muted legal-switch">
        <Link to={kind === 'privacy' ? '/terminos' : '/privacidad'}>{kind === 'privacy' ? 'Términos de uso' : 'Aviso de privacidad'}</Link>
      </p>
    </main>
  )
}
