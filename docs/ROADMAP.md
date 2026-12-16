# Hoja de ruta

- [x] **Fase 0 · Cimientos:** repo, esquema base con RLS (`profiles`, `tenants`, `tenant_members`, `audit_logs`), pruebas de aislamiento, CI, configuración de Vercel.
- [x] **Fase 1 · Cuentas y acceso:** registro y login, alta de empresa, empresas externas y sus técnicos, invitaciones con token de un solo uso (7 días), panel de la empresa y portal del externo. Pendiente: envío automático del correo de invitación (hoy se copia el enlace o se abre el correo del usuario); llega con las notificaciones de la Fase 3.
- [x] **Fase 2 · Cumplimiento:** catálogo de documentos requeridos (de la empresa o de cada persona), carga privada de PDF/JPG/PNG (≤10 MB), revisión con motivo de rechazo, estado de cumplimiento (Apto / No apto), alertas de vencimiento a 30, 15 y 7 días y vencidos (cron diario). Pendiente: enviar esas alertas por correo/push (Fase 3).
- [x] **Fase 3 · Comunicación:** conversaciones entre la empresa y sus externos (con audiencia: solo responsables o todo el equipo), comunicados con acuse de lectura («Enterado») y seguimiento de quién falta, notificaciones dentro de la app y por correo agrupado (Resend), correo de invitación automático, aviso al aprobar/rechazar documentos y al vencer. Pendiente: notificaciones push (comparten *service worker* con el modo sin conexión de la Fase 5) y adjuntos en mensajes.
- [x] **Fase 4 · Cobro:** Stripe (planes por externos activos), límites, prueba gratis de 14 días, consola del operador. Precios y límites son datos editables (`plans`), pendientes de definir.
- [x] **Fase 5 · Trabajo en campo:** solicitudes de trabajo (prioridad, lista de revisión, fecha límite), asignación solo a personas «Apto» (se revalida al registrar entrada), entrada/salida con ubicación opcional, evidencias privadas (JPG/PNG/PDF ≤10 MB), reporte con lista marcada y firma de quien recibe, revisión (aprobar o pedir correcciones con reenvío), cancelación, historial y avisos.
- [x] **Fase 5b · Modo sin conexión y push:** PWA instalable, cola local (IndexedDB) de check-in/out, fotos e informe con envío idempotente, y push web. Límites: sin *Background Sync* (se envía al abrir la app o al volver la señal); fotos sin comprimir; no probado en dispositivos reales ni con servicios push reales.
- [x] **Fase 6 · Integración con QSS (camino A, sin cambios en QSS):** conexión con clave API y secreto de webhook (cifrados), webhooks firmados `X-QSS-Signature` (OT creada/completada), barrido de respaldo cada 15 min, el coordinador ofrece OT elegidas a una empresa externa, escritura de vuelta opcional (iniciar / completar) con reintentos. Pendiente por validar contra un QSS real (formato exacto de la lista de OT y permisos de la clave).
- [x] **Fase 7 · Endurecimiento y lanzamiento (parte de código):** límite de peticiones en rutas públicas/costosas, retención semanal, descarga de datos personales, pantalla de error, pruebas de configuración de despliegue y lista de lanzamiento (`docs/LAUNCH.md`). Lo que falta es operativo y necesita tus cuentas: desplegar, probar con servicios reales y cumplir la lista.

- [x] **Fase 8 · Seguridad e inducciones:** cursos con examen calificado en el servidor (o solo lectura), vigencia y obligatorios que cuentan para «Apto»; inducción presencial registrada por el personal; permisos de trabajo (altura, espacio confinado, caliente, eléctrico, excavación) que se exigen y aprueban antes de la entrada; pase de acceso con QR, verificación en puerta y bitácora de entradas/salidas. Límites: sin alertas automáticas de vencimiento de cursos; el permiso se valida con la hora del servidor (una entrada guardada sin señal puede rechazarse al sincronizar); el QR se escanea con la cámara del teléfono (sin lector dentro de la app).

- [x] **Fase 9 · Perfil (entregas A, B y C hechas):** datos personales (nombre, puesto, teléfono), contacto de emergencia visible solo para el propio usuario, foto privada (2 MB, JPG/PNG/WebP) y lista de organizaciones con rol. El correo ya no se edita desde el cliente. Entrega B hecha: cambio de contraseña, cerrar sesión en todos los dispositivos y solicitud de baja (la atiende un operador; no se borra nada automáticamente). Verificación en dos pasos (2FA) NO incluida a propósito: sin exigirla en el servidor sería una falsa seguridad. Entrega C hecha: especialidades y años de experiencia, ficha del técnico (la ven el personal y el responsable de su proveedor: datos, aptitud, documentos personales y cursos; nunca el contacto de emergencia) y preferencias de aviso (correo, push y categorías silenciadas; la campana siempre recibe). Pendiente de la fase: 2FA con exigencia en el servidor, disponibilidad del técnico. Idioma y zona horaria quedaron fuera a propósito: la app aún no está traducida y no tendrían efecto.

- [x] **Fase 10 · Evaluación de proveedores:** el personal (admin/coordinador) califica cada trabajo completado de 1 a 5 en calidad, puntualidad y seguridad con comentario; promedios por proveedor e historial; el responsable del proveedor ve solo lo suyo y recibe un aviso la primera vez. Sin acceso directo a la tabla.

- [x] **Fase 10 · Alertas de vencimiento de cursos:** avisos a 30 días, 7 días y vencido, para la persona y el responsable de su proveedor, generados por el cron diario (el mismo de los documentos). Usan la categoría «Documentos por vencer» de las preferencias de aviso. Límite: el aviso abre la pestaña Documentos, no Seguridad.
- [x] **Fase 10 · Incidentes y accidentes:** el personal (admin/coordinador) y las personas del proveedor (responsable/técnico) reportan lesiones, casi accidentes, daños o eventos ambientales con gravedad; el personal recibe aviso (destacado si es alta/crítica), da seguimiento con notas y cierra con una nota de resolución (se puede reabrir). El proveedor ve solo lo suyo. Límite: sin fotos adjuntas todavía.
- [x] **Fase 10 · Contratos y órdenes de compra:** contratos por proveedor con vigencia, monto y moneda (renovar = mover la fecha de fin; terminar/reactivar) y órdenes de compra con número único, vinculables a un contrato activo del mismo proveedor y moneda (abierta → cumplida/cancelada). Avisos a 30 días, 7 días y vencido para el personal que gestiona y el responsable del proveedor (cron diario). El lector del personal y el responsable del proveedor solo leen lo suyo. Límites: sin archivo adjunto del contrato; el monto de un contrato no limita las órdenes.
- [x] **Fase 10 · Cotizaciones y facturas:** el responsable del proveedor envía cotizaciones (retirables mientras estén enviadas) y facturas (con orden de compra y/o cotización aprobada del mismo proveedor y moneda; número único por proveedor); el personal (admin/coordinador) aprueba o rechaza con motivo y marca las facturas aprobadas como pagadas, con aviso al responsable. Se marca «Vencida» una factura aprobada pasada de su fecha. El lector del personal y el responsable ven lo suyo. Límites: sin archivo adjunto (PDF/XML), sin validación fiscal de la factura, sin conciliación de montos contra la orden.
- [x] **Fase 10 · Reportes y exportación a CSV:** pestaña «Reportes» del panel de la empresa con 8 descargas (cumplimiento documental, trabajos y horas en sitio, incidentes, evaluaciones, contratos, órdenes, cotizaciones y facturas) y filtro por rango de fechas. Se arman en el navegador con los mismos datos y permisos que ya tiene cada pantalla (no hay migración). El CSV lleva BOM para Excel y neutraliza fórmulas (=, +, -, @) en el texto. Límites: sin PDF, sin reportes para el proveedor, sin gráficas; las horas salen de la entrada/salida registradas en cada trabajo.
- [x] **Fase 10 · Legales, bienvenida y bundle:** páginas públicas `/privacidad` y `/terminos` (BORRADOR basado en lo que el sistema hace hoy; un abogado debe revisarlo y completar los marcadores `[…]`), enlaces en el pie y en el login, casilla obligatoria al registrarse (se guarda `terms_version` y `terms_accepted_at` en los metadatos de la cuenta; es un registro, no una prueba legal fuerte), guía de bienvenida por rol (sale sola la primera vez y se reabre con «Guía») y carga diferida de páginas (bundle principal de 624 kB a 482 kB). Datos de la empresa operadora: `VITE_LEGAL_ENTITY`, `VITE_LEGAL_ADDRESS`, `VITE_LEGAL_EMAIL`.
- [x] **Fase 11 · Verificación en dos pasos (2FA):** TOTP con app de autenticación (QR + clave manual) desde «Mi perfil» → Seguridad, varios dispositivos y pantalla de código al entrar. El servidor lo hace cumplir: quien tiene un factor verificado, o pertenece a una empresa que lo exige (interruptor del admin en la pestaña Equipo, con conteo de quién ya lo activó y bitácora), solo accede a datos con sesión verificada (nivel aal2). Dos capas: los ayudantes de pertenencia que usan las políticas RLS y un pre-request de PostgREST que rechaza toda petición sin verificar (salvo la consulta de estado). Además se cerró un hueco: un admin ya no puede actualizar columnas de su empresa distintas del nombre con una petición directa. Límites: sin códigos de respaldo (la recuperación la hace un operador desde Supabase); el pre-request no cubre Realtime ni el endpoint de Storage por sí mismo (Storage queda cubierto por sus políticas, que consultan tablas con RLS); el operador de plataforma solo queda obligado si activa su propio factor.

## Pendiente por definir
Precio por externos activos (tramos), dominio, y si se entrega hasta la Fase 3 o con cobro.

## Fase 12: Diseño responsive

- [x] Pestañas con desplazamiento horizontal en celular (y varias filas en tablet/escritorio); la pestaña activa se centra sola.
- [x] Objetivos táctiles de al menos 44 px, campos de 16 px (sin zoom en iOS), zonas seguras (`viewport-fit=cover`), campana a todo ancho.
- [x] `scripts/visual-check.mjs`: construye la app contra un Supabase simulado, recorre todas las pantallas en 4 tamaños (360, 390, 768, 1280 px), toma capturas y falla si hay desbordes horizontales. Uso: `node scripts/visual-check.mjs /ruta/capturas`. Antes: 100 pantallas con desborde; ahora: 0.
- Límite: verificado solo en Chromium con datos simulados; falta probar en teléfonos reales.

## Fase 13: Archivos adjuntos

- [x] Migración 20: tabla `attachments` (sin acceso directo), bucket privado `attachments` (PDF, JPG, PNG o XML de factura electrónica, hasta 10 MB, máximo 10 por registro).
- [x] Contratos y órdenes de compra: adjunta solo el personal (admin/coordinador). Cotizaciones y facturas: el personal siempre; el responsable del proveedor solo en las suyas mientras estén en revisión. Incidentes: quien puede escribir notas, mientras no estén cerrados.
- [x] Ve y descarga quien ya puede ver el registro (mismas reglas de finanzas e incidentes); descarga con URL temporal de 60 s y nombre original.
- [x] Auditoría de altas y bajas (`attachment.added` / `attachment.removed`).
- Límite: si el personal quita un adjunto ajeno, el archivo queda en el almacenamiento sin ser accesible (Supabase no permite borrarlo desde SQL); si lo quita quien lo subió, el cliente lo borra.
- Pendiente: no hay vista previa dentro de la app ni antivirus; los archivos se descargan.

## Fase 14: Reportes en PDF

- [x] Cada reporte se descarga también en PDF (A4, horizontal si tiene más de 6 columnas): título, empresa, rango de fechas, fecha de generación, total de filas, encabezado repetido en cada página y numeración "Página X de Y".
- [x] Se genera en el navegador (jsPDF + autotable), cargados solo al pedir el PDF; el paquete principal no crece.
- Límite: la fuente estándar cubre español y Latin-1; otros alfabetos o emojis salen como "?". Sin gráficas ni logotipo todavía.

## Fase 15: Turnos y disponibilidad

- [x] Migración 21: turnos (entrada/salida en hora local del sitio, hasta 16 h, pueden cruzar la medianoche) y periodos "no disponible" (vacaciones, incapacidad, capacitación, otro).
- [x] Turnos: los programa y cancela el personal (admin/coordinador) o el responsable del proveedor; no se cruzan entre sí ni caen en días no disponibles; la persona recibe aviso.
- [x] No disponible: lo registra la propia persona o su responsable. Si ya tiene turnos en esas fechas se avisa al personal (sin decir el motivo) y se marca el conflicto.
- [x] Privacidad: el personal de la empresa cliente ve solo "no disponible" y fechas; el motivo y la nota (p. ej. incapacidad) los ven solo la persona y su responsable.
- [x] Pestaña "Turnos" con agenda semanal para el personal, el responsable, el técnico y el lector. Incluido en la exportación de datos personales y en la retención (turnos 2 años, periodos 1 año).
- Pendiente: avisar al asignar un trabajo a alguien no disponible, turnos recurrentes, intercambio de turnos.

## Fase 16: Auditoría integral y preparación para producción (sin módulos nuevos)

- [x] F16.01 Dependencias: `npm audit` de 17 vulnerabilidades (3 críticas) a 0; se retiró `@vercel/node` (solo tipos) y se actualizaron vite, vitest y jsdom.
- [x] F16.02 Recuperación de contraseña: "¿Olvidaste tu contraseña?", pantalla para elegir la nueva (con 2FA primero si aplica), cierre de las demás sesiones. Respuesta genérica (no revela si el correo existe). Requiere configurar Redirect URLs en Supabase.
- [x] F16.03 (estático) Prueba de auditoría de RLS: toda tabla con RLS forzado, `anon` sin permisos, funciones SECURITY DEFINER con `search_path` fijo, listas de permisos fijadas con snapshot, buckets privados con tipos permitidos.
- [x] F16.03 (dinámico) Barrido entre empresas: se siembra una empresa con datos de todos los módulos y se llama cada función pública (más de 100) desde otra empresa, desde un técnico externo ajeno y desde un usuario sin membresía, con los identificadores reales; nada debe volver ni cambiar. Probado con mutaciones.
- [x] F16.04 Archivos: migración 22 (`orphan_storage_objects`, solo clave de servicio) y limpieza semanal en el cron `retention` de archivos subidos sin registro con más de 3 días (documentos, evidencias, adjuntos, fotos). Nunca toca archivos de menos de un día ni con registro.
- [x] F16.05 APIs: `qss/sync` ahora limita la frecuencia (era la única ruta con sesión sin límite); prueba automática de que toda ruta valida método, limita frecuencia, verifica firma/secreto, no registra secretos, no incrusta claves y mantiene las cabeceras (CSP sin `unsafe-inline` en scripts).
- [x] F16.06 Revisión de errores e interfaz: sin TODO/console.log en el código; 1000 pruebas; revisión visual sin desbordes.
- [x] F16.07 Identidad: se decidió mantener «QSS Communication» por ahora.
- [x] F16.08 Preparado (no ejecutable desde el entorno): `docs/PRODUCCION.md` con la lista de pruebas con servicios reales y `scripts/smoke.mjs`.
- [x] F16.09 Cierre: informe en `docs/PRODUCCION.md`. Pendiente del dueño: ejecutar esa lista.

## Fase 17: Soporte unificado (puente provisional hacia QSS Staff)

- [x] Migración 23: reportes de soporte (`support_requests`), solo visibles para quien los hizo; máximo 10 al día; incluidos en la exportación personal y retenidos 2 años.
- [x] Pestaña «Soporte» (panel y portal): formulario, folio, estado y respuestas del staff. Si el envío falla, el reporte queda guardado y se puede reintentar.
- [x] `/api/support/send` y `/api/support/sync`: con sesión, límite de frecuencia, firma HMAC hacia QSS, sin seguir redirecciones, solo https.
- [x] Lado QSS (rama `claude/communication-support-bridge` del repositorio de QSS): ruta firmada `/api/public/communication/*`, empresa central «QSS Communication», usuario puente sin acceso, origen `communication` y consulta de respuestas públicas (nunca notas internas).
- Pendiente: unir la rama de QSS, configurar los dos secretos (ver `docs/PRODUCCION.md`) y, más adelante, mover el destino al Service Desk de OPSENTIS (basta cambiar `QSS_SUPPORT_URL`).

- [x] Aviso de invitación pendiente: migración 25 (`my_pending_invitations`, `accept_my_invitation`; exige correo confirmado) y banner «Aceptar invitación» en el panel, portal y onboarding.
- [x] Rediseño del frontend: barra lateral con secciones agrupadas (escritorio), pestañas deslizables (celular), tarjetas, botones y colores unificados.
- [x] Paneles, tablas y formularios: rejilla de campos, tablas con encabezado, sub-pestañas en cápsula, acciones discretas.
- [x] Pantallas de Trabajos y Mensajes: estado por color, detalle en tarjeta, chat con burbujas y caja de respuesta; la revisión visual ahora incluye datos de ejemplo de ambas.
- [x] Comunicados y Documentos: tarjetas por importancia, texto legible, barra de avance de cumplimiento.
- [x] Externos y Equipo: círculo con inicial, personas en filas con acciones agrupadas, bloque de invitación y tarjeta de verificación en dos pasos.
- [x] Incidentes y Contratos: color por gravedad y vigencia, detalle de incidente en tarjeta, acciones agrupadas.
- [x] Identidad QSS: logotipo de QSS Communication, tipografía Inter, paleta azul QSS con acento naranja, barra superior clara, botones en píldora e inicio de sesión como el de QSS; íconos de la app con el logotipo.
- [x] Estilo QSS completo: barra lateral a pantalla completa con logotipo (escritorio), modos oscuro y alto contraste con selector «Apariencia», favicon con el logotipo.
- [x] Cotizaciones y facturas: resumen con contadores, tarjetas con monto destacado y franja de color por estado.
- [x] Reportes y Evaluaciones rediseñados; logotipo con fondo transparente (versión clara y versión para tema oscuro).
- [x] Soporte y Plan y facturación rediseñados (formulario, reportes con respuesta de soporte, plan con barra de uso y opciones de plan).
- [x] Turnos y Seguridad: semana con navegación en píldora, hoy resaltado, turnos como etiquetas, columna de personas fija; veredicto de acceso en verde/rojo.
- [x] Mensajes del proveedor: separadores por día, Ctrl+Enter para enviar y contador, etiqueta Cerrada.
- [x] Pantalla de operador: resumen con cifras, búsqueda y filtro por estado, insignias por color, edición en cuadrícula.
- [x] Legal y Estado: logo, índice por secciones y tarjetas en Legal; tarjeta con indicadores de color en Estado.
- [x] Recuperar contraseña e invitación: tarjeta con logo estilo acceso, resumen de la invitación destacado.
- [x] Bienvenida y guía: ventana modal con logo, pasos numerados con título, cierra con Escape.
- [x] Portal del proveedor: menú agrupado (Mi trabajo, Documentos y pagos, Comunicación, Mi empresa), tarjeta de cliente y rol, equipo con avatares.
- [x] Ficha del técnico: cabecera con estado de aptitud, datos en cuadrícula, conteo de vigentes y estado vacío.
- [x] Directorio de proveedores para QSS: migración 31 (foto de proveedores) y envío a QSS cada 15 min con la API Key de la empresa.
- [x] Comentarios de trabajos sincronizados con las órdenes de QSS (migración 32, evento work_order.commented).
- [x] Evidencias de trabajos enviadas a QSS como comentario (migración 33): foto JPG/PNG ≤ 1,8 MB va adjunta; PDF o archivos grandes van como aviso de texto. QSS → Communication no incluido.
- [x] Cierre desde QSS (migración 34, evento work_order.reviewed): si el supervisor aprueba o devuelve el cierre en QSS y el proveedor ya entregó el reporte, el trabajo pasa a completado o a corrección sin regresar a QSS.
- [x] Envíos fallidos a QSS (migración 35): aviso único al personal al agotar los 5 intentos y botón «Reintentar envíos fallidos» para el administrador, con la lista de qué falló.
