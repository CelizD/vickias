# Arquitectura

## Principios
1. **Aislamiento por empresa (tenant):** toda tabla de negocio lleva `tenant_id` y RLS forzado. El navegador solo
   usa la clave `anon`; la seguridad la aplica Postgres, no la interfaz.
2. **Mínimo privilegio:** `anon` no tiene acceso a nada. `authenticated` recibe solo los privilegios necesarios.
3. **Operaciones sensibles en SECURITY DEFINER o en el servidor:** alta de empresa, cobro, claves de integración.
4. **Bitácora inmutable:** `audit_logs` solo admite INSERT y SELECT.
5. **Independiente de QSS:** funciona sin QSS; la integración es un módulo opcional.

## Actores
| Actor | Tabla / mecanismo |
|---|---|
| Equipo de la empresa cliente (admin, coordinador, viewer) | `tenant_members` |
| Empresa externa y sus técnicos | `external_companies`, `external_members` (Fase 1) |
| Operador del producto | consola `/operador`: funciones SQL que exigen estar en `platform_operators`; no da acceso a datos de las empresas |

## Integración con QSS (camino A, Fase 6)
- **QSS → Communication:** webhook firmado (`X-QSS-Signature: t=<ts>,v1=<hmac-sha256>`) con
  `work_order.created`, `work_order.completed` y `work_order.commented` (comentarios del personal de QSS en órdenes con contratista externo; para recibirlos, suscribe el webhook también a ese evento). Se valida la firma y la antigüedad (5 min) y se procesa de forma idempotente.
- **Comentarios:** los de Communication viajan a QSS como comentario de la orden (con el autor en el texto) y los de QSS llegan al historial del trabajo. Los que vienen de la otra parte no se devuelven, para no hacer un ciclo.
- **Communication → QSS:** API de QSS con una API key `qss_live_…` con permiso de escritura, guardada cifrada (AES-256-GCM)
  y solo accesible desde funciones del servidor.
- **Respaldo:** consulta periódica a la API de QSS por órdenes nuevas o cambiadas.
- El coordinador elige en Communication qué órdenes de QSS ofrecer a un externo (sin cambios en QSS).
- Pendiente de verificar: si API keys y webhooks de QSS están restringidos a un plan concreto.

## Invitaciones (Fase 1)
- Todas las escrituras de invitaciones pasan por funciones `SECURITY DEFINER` (`create_invitation`, `accept_invitation`,
  `revoke_invitation`, `set_external_member_status`) que validan el rol de quien llama. No hay INSERT directo.
- El token (≈244 bits aleatorios) se devuelve **una sola vez** y en base de datos solo se guarda su hash SHA-256;
  la columna `token_hash` no es legible desde el cliente.
- Una invitación se acepta únicamente con la cuenta cuyo correo coincide, es de un solo uso y vence a los 7 días.
- Un responsable externo (`ext_admin`) solo puede invitar técnicos o lectores de su propia empresa externa.
- Si una empresa externa se suspende o una persona se deshabilita, pierde el acceso de inmediato (lo evalúa RLS en cada consulta).

## Documentos y cumplimiento (Fase 2)
- **Requisitos:** `document_types` define qué documentos pide cada empresa cliente. Cada uno es *de la empresa externa*
  (una vez) o *de cada persona*, puede exigir vencimiento, ser obligatorio y aplicar solo a ciertos tipos de empresa externa.
- **Archivos:** bucket privado `documents` (solo PDF, JPG, PNG; máximo 10 MB). Ruta obligatoria `<tenant>/<empresa externa>/<archivo>`,
  validada por la política de subida. El cliente verifica además los primeros bytes del archivo (no solo la extensión).
- **Lectura de archivos:** solo quien puede ver el registro del documento (o quien lo subió). Un técnico no puede ver ni listar
  los archivos de un colega. Se abren con URL firmada de 60 segundos.
- **Registro:** `external_documents` no admite escritura directa; todo pasa por `submit_document` (valida rol, tipo, ruta, que el
  archivo exista, vigencia, tamaño y tipo) y `review_document` (solo personal de la empresa; rechazar exige motivo).
  Lo que sube el personal queda aprobado; lo que sube un externo queda *en revisión*.
- **Historial:** cada carga es una fila; vigente = la última aprobada por cada (tipo, empresa externa, persona).
- **Estados** (`compliance_items`): `missing`, `pending`, `rejected`, `valid`, `expiring` (≤30 días), `expired`.
  `compliance_summary` marca la empresa externa como **Apto** solo si todo lo obligatorio está `valid` o `expiring`.
  Se calculan al consultar, así que nunca quedan desactualizados. Son funciones *invoker*: respetan RLS.
- **Alertas:** `generate_document_alerts()` (solo `service_role`) crea un aviso por documento y nivel (`d30`, `d15`, `d7`, `expired`),
  idempotente. La invoca el cron diario `/api/cron/document-alerts`, protegido con `CRON_SECRET`. La Fase 3 las envía por correo/push.
- **Pendiente para fases posteriores:** que `Apto` bloquee el check-in y la asignación de trabajos (Fase 5).

## Comunicación (Fase 3)
- **Conversaciones** (`threads`, `messages`): cada una pertenece a una empresa externa. La *audiencia* decide quién la ve del lado externo:
  `leads` (responsables) o `all` (todo el equipo activo). Siempre la ve quien la creó y todo el equipo de la empresa cliente.
  Los técnicos solo pueden abrir hilos para responsables. Los lectores (externos o del personal) leen pero no escriben.
- **Mensajes inalterables:** no hay UPDATE ni DELETE; se escribe solo con `create_thread` / `post_message`, que guardan el nombre del autor
  en ese momento (`sender_name`) para no depender de perfiles que otro lado no puede ver. Máximo 4000 caracteres. Sin adjuntos por ahora.
- **Sin leer:** `thread_reads` + `thread_unread_counts()` (invoker). Hay una sola notificación sin leer por conversación para no inundar de correos.
- **Comunicados** (`announcements`): los publica el personal con `publish_announcement` (a todas las empresas externas o a algunas).
  Los ven responsables, técnicos y lectores; **firman el acuse** («Enterado») solo responsables y técnicos. `announcement_ack_rows` muestra
  quién firmó y quién falta. Archivar los oculta a los externos; el personal conserva el historial.
- **Notificaciones** (`notifications`): las crean únicamente funciones internas (`notify`, no expuesta al cliente); cada persona solo ve
  y marca como leídas las suyas. Eventos: mensaje nuevo, comunicado, documento aprobado/rechazado, documento por vencer/vencido.
- **Correo:** `/api/cron/send-notifications` envía **un correo por persona** con sus novedades pendientes (espera 1 minuto para agrupar,
  omite lo ya leído en la app y respeta la preferencia «Recibir también por correo»; hasta 5 reintentos). El correo de invitación lo envía
  `/api/send-invitation`: solo quien creó la invitación puede pedirlo, una sola vez; el destinatario y el contenido salen de la base de datos,
  nunca del cliente, así que no sirve como relé de correo. Todo el contenido de usuario se escapa en el HTML.
- **Pendiente:** push (Fase 5, junto con el *service worker* de modo sin conexión) y adjuntos en mensajes.

## Cobro (Fase 4)
- **Fuente de verdad:** la tabla `subscriptions` en Postgres; Stripe solo la actualiza mediante el webhook `/api/stripe-webhook`
  (firma verificada, evento idempotente en `stripe_events`, eventos viejos descartados, nunca se mezclan clientes entre empresas).
- **Unidad de cobro:** "externo activo" = fila activa en `external_members`. Cada plan tiene `max_externals`; las invitaciones
  pendientes reservan lugar. El límite y el modo restringido se aplican con *triggers* en la base de datos, no solo en la interfaz.
- **Acceso:** `tenant_access()` → `full` (prueba vigente, activo, pago pendiente dentro de 7 días de gracia, cancelada hasta fin de periodo)
  o `restricted` (solo lectura: se puede consultar todo, no crear ni enviar). Nunca se borran datos por impago.
- **Operador:** `platform_operators` + funciones `operator_*` (cambios con motivo obligatorio y bitácora). Ser operador no concede acceso a datos de empresas.
- **Alta de un operador:** `insert into platform_operators(user_id) values ('<uuid del usuario>');` desde el editor SQL de Supabase.

## Trabajo en campo (Fase 5)
- **Flujo:** `open` → `assigned` → `in_progress` (entrada; la salida queda en `check_out_at`) → `submitted` → `completed`, o `rework` si se piden correcciones (se reenvía un nuevo reporte; los intentos anteriores se conservan). `canceled` desde cualquier estado abierto.
- **Todo por funciones:** las tablas `work_*` son de solo lectura para el cliente; cada acción valida rol, estado y pertenencia (solo la persona asignada ejecuta; solo admin/coordinador revisa y cancela).
- **«Apto»:** `member_is_apt()` exige que la empresa externa y la persona tengan todos sus documentos obligatorios vigentes, tanto al asignar como al registrar la entrada.
- **Visibilidad:** personal ve todo; responsable y lector externos, lo de su empresa; un técnico, solo lo asignado a él. Las evidencias y reportes siguen la visibilidad de la solicitud (bucket privado `evidence`, URL firmadas de 60 s).
- **Cobro:** crear solicitudes se bloquea con la cuenta restringida; el trabajo ya iniciado se puede terminar.
- **Límites:** la firma es una imagen PNG (≤150 KB) guardada con el reporte; la ubicación es opcional y solo se registra en entrada/salida.

## Integración con QSS (Fase 6, camino A)
- **Entrada:** QSS envía webhooks (`work_order.created|completed`) a `/api/qss/webhook?c=<id de conexión>`. Se verifica la firma HMAC-SHA256 (`t=…,v1=…`, tolerancia de 5 min) con el secreto de esa conexión **antes** de leer el cuerpo; cada entrega es idempotente por `X-QSS-Delivery`. Si un webhook se pierde, el cron de 15 min hace un barrido de `GET /api/work-orders` (entregas `poll:<orden>:<estado>`, también idempotentes).
- **Qué se guarda:** solo un resumen de cada OT (`qss_orders`): folio, título, tipo, prioridad, equipo y estado. Los externos nunca ven la tabla; el personal solo ve las de su empresa.
- **Elegir qué sale:** el coordinador ofrece una OT abierta a una empresa externa (`offer_qss_order`), lo que crea una solicitud de trabajo ligada (folio en `external_ref`). No se comparte nada automáticamente.
- **Salida (opcional):** con «escritura de vuelta» activa, al iniciar el trabajo y al aprobarlo se encola un `PUT /api/work-orders/:id {status}` (tabla `qss_outbox`, reclamo con `SKIP LOCKED`, hasta 5 intentos con espera creciente). El estado «completada» solo lo pone QSS Communication cuando el personal aprobó el reporte.
- **Secretos:** la clave `qss_live_…` y el secreto `whsec_…` se cifran con AES-256-GCM (`INTEGRATION_ENCRYPTION_KEY`) en el servidor; las columnas cifradas no tienen `GRANT` para ningún rol del navegador.
- **SSRF:** solo `https` al dominio de QSS (sin rutas, credenciales, `localhost`, `.local`, IP privadas); se resuelve el DNS y se rechazan direcciones no públicas; sin redirecciones; 10 s de tiempo máximo; respuesta limitada a 2 MB. Limitación conocida: entre la resolución de DNS y la conexión podría cambiar la IP (*DNS rebinding*); la mitigación completa requeriría un *proxy* de salida con IP fija.

## Sin conexión y push (Fase 5b)

- **Cola local** (`lib/offlineQueue.ts`): cada acción se guarda primero en IndexedDB (por usuario) y luego se intenta enviar. Un error de red detiene el envío y conserva todo; un rechazo del servidor marca solo esa acción como fallida (reintentar/descartar) y bloquea únicamente ese trabajo. Un candado evita envíos dobles.
- **Idempotencia en SQL:** check-in/out ignoran repeticiones; la evidencia se deduplica por (trabajo, ruta); el informe por `client_id`. Reenviar nunca duplica.
- **Horas:** el cliente manda `client_at`, pero el servidor lo acota (no futuro, máx. 7 días atrás, nunca antes de la asignación ni del check-in). `created_at` siempre es del servidor. La condición de Apto se revalida al sincronizar: un check-in offline puede rechazarse después.
- **Service worker** (`public/sw.js`): nunca intercepta `/api`, otros orígenes ni no-GET; navegación red primero con copia de `/index.html`; `/assets/*` cache-first. Los datos privados no se guardan en la caché del SW (solo un caché local que se borra al cerrar sesión).
- **Push:** `push_subscriptions` solo acepta endpoints de servicios push conocidos; `notify()` marca `push_state='pending'` solo si hay suscripción; `/api/cron/send-push` reclama, envía con VAPID y descarta suscripciones 404/410. El mensaje solo lleva título y un enlace `/?open=<destino>`, sin contenido.

## Seguridad e inducciones (Fase 8)

- **Cursos:** `safety_courses` + `safety_questions` + `safety_completions`. Las respuestas correctas nunca salen: las preguntas se leen con `course_questions_to_take` (sin la correcta) y el examen lo califica `submit_course_attempt` en el servidor (máx. 6 intentos por día; devuelve solo calificación). Cada intento queda registrado.
- **Apto:** `member_is_apt` ahora exige además los cursos obligatorios y activos vigentes (`member_course_gaps`). Se revalida al asignar y al registrar la entrada. El lector externo no necesita cursos.
- **Permisos de trabajo:** `work_requests.permit_kinds` define qué se exige. El técnico pide (`request_work_permit`), el personal aprueba con vigencia de 1 a 168 h o rechaza con motivo; `work_check_in` exige un permiso aprobado y vigente por cada tipo; `work_check_out` cierra los permisos.
- **Pase de acceso:** `access_passes` guarda un código de 16 hex por persona (se puede rotar). `verify_access_pass` solo lo usa personal de la empresa; consultar es para cualquier miembro, registrar entrada/salida solo admin/coordinador. Rechaza tras 10 códigos inválidos en 10 minutos. Un código válido de otra empresa responde igual que uno inexistente.
- **Retención:** accesos 1 año; intentos inválidos 30 días. Los cursos completados y la bitácora de auditoría se conservan.
