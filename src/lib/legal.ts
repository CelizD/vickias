/**
 * BORRADOR de aviso de privacidad y términos. Describe lo que el sistema hace hoy, pero NO es asesoría legal:
 * un abogado debe revisarlo y completarlo antes de publicarlo. Los datos de la empresa operadora salen de
 * variables VITE_LEGAL_* (públicas); si faltan, se muestran marcadores visibles.
 */
export const LEGAL_VERSION = '2026-12-13'

export interface LegalSection { heading: string; body: string[] }
export interface LegalDoc { title: string; sections: LegalSection[] }
export interface LegalEntity { name: string; address: string; email: string }

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env ?? {}

export function legalEntity(e: Record<string, string | undefined> = env): LegalEntity {
  const pick = (v: string | undefined, placeholder: string) => (v && v.trim() ? v.trim() : placeholder)
  return {
    name: pick(e.VITE_LEGAL_ENTITY, '[RAZÓN SOCIAL POR DEFINIR]'),
    address: pick(e.VITE_LEGAL_ADDRESS, '[DOMICILIO POR DEFINIR]'),
    email: pick(e.VITE_LEGAL_EMAIL, '[CORREO DE CONTACTO POR DEFINIR]'),
  }
}
/** Verdadero si falta algún dato de la empresa operadora (el documento no debe publicarse así). */
export const hasPlaceholders = (e: LegalEntity) => [e.name, e.address, e.email].some((v) => v.startsWith('['))

export function privacyDoc(e: LegalEntity): LegalDoc {
  return {
    title: 'Aviso de privacidad',
    sections: [
      { heading: 'Quién es responsable', body: [
        `${e.name}, con domicilio en ${e.address}, opera QSS Communication («la plataforma») y es responsable de los datos de cuenta y de facturación de la plataforma.`,
        'Respecto de los datos de los proveedores, técnicos y mecánicos que una empresa contrata, la responsable es la empresa contratante que los invitó; la plataforma los trata por cuenta de ella.',
      ] },
      { heading: 'Qué datos tratamos', body: [
        'Cuenta: correo, nombre y contraseña (la contraseña se guarda cifrada y nunca la vemos).',
        'Perfil (opcional): teléfono, puesto, especialidades, años de experiencia, foto y contacto de emergencia. El contacto de emergencia solo lo ve su titular.',
        'Cumplimiento y trabajo: documentos y cursos de seguridad, evaluaciones, incidentes, evidencia fotográfica, firmas, permisos de trabajo, contratos, órdenes de compra, cotizaciones y facturas.',
        'Ubicación: solo si lo autorizas en tu dispositivo, al registrar la entrada o salida de un trabajo.',
        'Uso: bitácora de accesos a instalaciones y de acciones sensibles, notificaciones y, si lo activas, suscripción a avisos push.',
      ] },
      { heading: 'Para qué los usamos', body: [
        'Permitir la comunicación y el cumplimiento entre una empresa y sus proveedores: validar documentos y aptitud, asignar y documentar trabajos, avisar vencimientos y gestionar contratos y pagos.',
        'Operar, proteger y dar soporte a la plataforma. No vendemos datos personales ni los usamos para publicidad.',
      ] },
      { heading: 'Con quién los compartimos', body: [
        'Con la empresa contratante y, dentro de ella, solo con el personal autorizado. Un proveedor ve únicamente lo suyo.',
        'Con proveedores de infraestructura que los tratan por nuestra cuenta: alojamiento y base de datos (Supabase, Vercel), pagos (Stripe) y correo (Resend). Pueden estar fuera de tu país.',
        'Con autoridades cuando una ley o una orden válida lo exija.',
      ] },
      { heading: 'Cuánto tiempo los conservamos', body: [
        'Las notificaciones leídas se borran a los 180 días (y cualquiera a los 365); los eventos técnicos de integración a los 90 días; las invitaciones sin usar a los 90 días.',
        'Los registros de trabajo, documentos, bitácora de auditoría y datos financieros se conservan mientras la empresa contratante los necesite o la ley lo exija. [PLAZOS POR CONFIRMAR CON EL ASESOR LEGAL]',
      ] },
      { heading: 'Tus derechos', body: [
        'Puedes acceder, rectificar, cancelar u oponerte al tratamiento de tus datos. En la plataforma: «Descargar mis datos» (copia en JSON), «Mi perfil» (corregir tus datos) y «Seguridad» → solicitud de baja de cuenta, que un operador procesa.',
        `Para ejercer otros derechos escribe a ${e.email}. La baja de cuenta no borra los registros que las empresas deben conservar por obligaciones legales.`,
      ] },
      { heading: 'Cookies y almacenamiento local', body: [
        'Usamos almacenamiento local del navegador solo para mantener tu sesión y tus preferencias. No usamos cookies de publicidad ni de seguimiento.',
      ] },
      { heading: 'Cambios a este aviso', body: [
        `Publicaremos aquí los cambios. Versión: ${LEGAL_VERSION}.`,
      ] },
    ],
  }
}

export function termsDoc(e: LegalEntity): LegalDoc {
  return {
    title: 'Términos de uso',
    sections: [
      { heading: 'Aceptación', body: [
        `Al crear una cuenta o usar QSS Communication aceptas estos términos y el aviso de privacidad. El servicio lo presta ${e.name}.`,
      ] },
      { heading: 'Qué es el servicio', body: [
        'Una plataforma para que empresas se comuniquen con proveedores, técnicos y mecánicos externos, verifiquen su cumplimiento y gestionen trabajos, contratos y facturas. Puede conectarse con QSS mediante su API.',
      ] },
      { heading: 'Tu cuenta', body: [
        'Eres responsable de mantener tu contraseña en secreto y de lo que ocurra con tu cuenta. Avísanos si sospechas un acceso no autorizado.',
        'Los administradores de una empresa deciden quién tiene acceso y con qué rol; pueden suspender o retirar a una persona.',
      ] },
      { heading: 'Uso aceptable', body: [
        'No subas información falsa, documentos ajenos o contenido ilícito; no intentes acceder a datos de otras empresas ni afectar el servicio.',
        'Los documentos, firmas y evidencias que cargues deben ser tuyos o contar con autorización para usarlos.',
      ] },
      { heading: 'Información y decisiones', body: [
        'La plataforma ayuda a organizar y verificar información, pero la decisión de permitir el acceso o la realización de un trabajo es de la empresa contratante. No sustituye la revisión de seguridad ni el cumplimiento de la normativa aplicable.',
      ] },
      { heading: 'Planes y pagos', body: [
        'Las empresas contratan un plan según sus proveedores activos. Los cobros se procesan con Stripe; puedes cancelar desde el portal de facturación. [CONDICIONES COMERCIALES POR DEFINIR]',
      ] },
      { heading: 'Disponibilidad y responsabilidad', body: [
        'Buscamos que el servicio esté disponible, pero no garantizamos que sea ininterrumpido ni libre de errores. En la medida que la ley lo permita, no respondemos por daños indirectos. [LÍMITES POR CONFIRMAR CON EL ASESOR LEGAL]',
      ] },
      { heading: 'Baja y cambios', body: [
        'Puedes solicitar la baja de tu cuenta desde «Mi perfil». Podemos suspender cuentas que incumplan estos términos.',
        `Podemos actualizar estos términos; los cambios se publican aquí. Versión: ${LEGAL_VERSION}. Contacto: ${e.email}.`,
      ] },
      { heading: 'Ley aplicable', body: ['[LEY Y JURISDICCIÓN APLICABLES POR DEFINIR]'] },
    ],
  }
}
