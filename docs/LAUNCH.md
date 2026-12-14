# Lista de lanzamiento y operación

## Antes de salir (en orden)
1. **Supabase:** crear proyecto, aplicar `supabase/migrations/*` en orden (CLI `supabase db push`). Activar *Point-in-Time Recovery* (plan Pro) o, como mínimo, copias diarias. Confirmar en *Auth → Providers* el correo y la confirmación de correo; en *Auth → URL* poner la URL pública.
2. **Revisar RLS en el proyecto real:** correr `select tablename from pg_tables where schemaname='public' and not rowsecurity;` (debe salir vacío) y el *Security Advisor* de Supabase.
3. **Vercel (Pro recomendado; Hobby funciona con el flujo de GitHub Actions de `.github/workflows/cron.yml`):** variables de `.env.example`; `CRON_SECRET` aleatorio (≥ 32 caracteres); `INTEGRATION_ENCRYPTION_KEY` con `openssl rand -hex 32` (guardarla fuera de Vercel también: si se pierde, hay que reconectar QSS en cada empresa).
4. **Stripe:** productos/precios finales, cargar sus IDs en la tabla `plans`, webhook a `/api/stripe-webhook`, probar con tarjeta de prueba y cancelación.
5. **Resend:** dominio verificado (SPF, DKIM) y `MAIL_FROM` de ese dominio.
6. **Push:** claves VAPID; probar en un Android y en un iPhone con la app instalada.
7. **QSS real:** conectar una empresa de prueba y validar el formato de la lista de OT y los permisos de la clave API.
8. **Legal:** las páginas `/privacidad` y `/terminos` existen como BORRADOR: llena `VITE_LEGAL_ENTITY`, `VITE_LEGAL_ADDRESS` y `VITE_LEGAL_EMAIL` en Vercel, y que un abogado revise y complete los textos marcados con `[…]` antes de abrir al público (el botón «Descargar mis datos» ya existe). Definir quién es responsable del tratamiento de los datos de los técnicos externos (la empresa contratante).
9. **Verificación en dos pasos (2FA):** en Supabase → *Authentication → Sign In / Providers → Multi-Factor* debe estar activo **TOTP** (inscripción y verificación). La migración 19 intenta activar el control en el servidor (`pgrst.db_pre_request`); confirma con la consulta 6 de `supabase/verificar.sql` y, si sale vacía, ejecuta la línea que ahí se indica. Sin ese control, el bloqueo solo llega a lo que protegen las políticas de acceso. **Recuperación:** TOTP no tiene códigos de respaldo; si alguien pierde su teléfono, un operador borra su factor en Supabase → *Authentication → Users → (persona) → Factors*; la persona entra con su contraseña y registra uno nuevo. Pide que cada administrador registre dos dispositivos. **Emergencia** (si el control bloquea a todos por error): `alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';`.
10. **Prueba en campo:** un técnico real, sin señal, con fotos y firma (ver «Sin conexión» en ARCHITECTURE).

## Qué protege la app (resumen)
- Aislamiento por empresa con RLS forzada; escrituras solo por funciones; claves de servicio solo en servidor.
- Límite de peticiones en webhook de QSS, conexión de QSS, cobro y envío de invitaciones (`rate_limits`, 429 con `Retry-After`).
- Cabeceras: CSP estricta, HSTS, sin *frames*, `nosniff`.
- Retención semanal (`/api/cron/retention`): notificaciones leídas > 180 días (o cualquiera > 365), eventos y envíos de QSS > 90 días, invitaciones sin usar > 90 días. La bitácora de auditoría y los trabajos no se borran.

## Operación
- **Salud:** `GET /api/health` (sin secretos). Monitorizarlo con un servicio externo (UptimeRobot o similar).
- **Registros:** errores en los registros de Vercel con prefijos fijos: `qss-webhook failed`, `rate-limit failed`, `send-push`, `retention failed`, `ui-error`. Ningún registro incluye claves ni cuerpos de mensajes.
- **Cron atascado:** `notifications.push_state='sending'` se recupera tras 5 minutos, `qss_outbox.state='sending'` tras 10 minutos y `notifications.email_state='sending'` tras 15 minutos; `failed` en la bandeja de salida se reintenta con espera creciente.
- **Rotar `CRON_SECRET`:** cambiarlo en Vercel y volver a desplegar.
- **Rotar `INTEGRATION_ENCRYPTION_KEY`:** no hay rotación automática; reconectar QSS en cada empresa tras el cambio.
- **Solicitud de acceso y borrado de datos:** la propia persona usa «Descargar mis datos» o solicita la baja desde su perfil (el operador la procesa desde `/operador` y elimina el usuario en Supabase Auth → cascada segura incluso si era administrador único; la bitácora conserva el hecho sin el nombre porque `actor_id` pasa a nulo).
- **Restaurar:** restaurar copia en un proyecto nuevo, aplicar migraciones faltantes, apuntar las variables y probar `/api/health`.

## Límites conocidos al lanzar
- Nada se ha probado contra Supabase, Stripe, Resend, QSS ni push reales: el primer despliegue de prueba es parte del lanzamiento.
- Límite de peticiones por IP: detrás de una red compartida (oficina) varios usuarios comparten el cupo.
- TOTP 2FA sin códigos de respaldo: si alguien pierde su dispositivo, un operador borra el factor en Supabase Auth.
- La baja final del usuario en Auth la ejecuta un operador tras la solicitud del usuario.

## Seguridad e inducciones (Fase 8)
- Antes de exigir un curso a todo el mundo, crea el curso y registra las inducciones presenciales ya hechas; si no, todos quedan «No apto» al marcarlo obligatorio.
- El QR del pase abre `/?verify=<código>` y solo funciona con sesión del personal de la empresa; el código no sirve para nada más. Si alguien lo comparte, que genere uno nuevo desde su portal.
- Pendiente de decidir con tu asesor: tiempo de conservación de la bitácora de accesos y aviso de privacidad para este dato.
