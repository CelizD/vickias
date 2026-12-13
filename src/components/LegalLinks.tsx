/** Enlaces a los documentos legales (pie de página). Son <a> normales: funcionan dentro y fuera del router. */
export function LegalLinks() {
  return (
    <p className="muted legal-links">
      <a href="/privacidad" target="_blank" rel="noopener">Aviso de privacidad</a> · <a href="/terminos" target="_blank" rel="noopener">Términos de uso</a>
    </p>
  )
}
