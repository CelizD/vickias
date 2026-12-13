# Cierre de producción (F16.08 / F16.09)

Lo que el código ya verifica solo (1000 pruebas, `npm audit` en 0, barrido entre empresas, auditoría de RLS, pruebas de /api) **no sustituye** las pruebas con servicios reales de abajo. Estas no se pudieron ejecutar desde el entorno de desarrollo (sin acceso a Supabase, Stripe, Resend ni QSS reales).

## 1. Base de datos (Supabase)
- [ ] Ejecutar todas las migraciones en orden (1 a 28, o `supabase/setup_completo.sql` en un proyecto nuevo) y `notify pgrst, 'reload schema';`.
- [ ] `supabase/verificar.sql`: 52 tablas, 4 buckets privados, solo las 6 funciones anónimas esperadas, y la comprobación 6 (pre-request `enforce_mfa`) devuelve 1 fila.
- [ ] Auth: activar TOTP (MFA); Site URL y Redirect URLs = dominio real (necesario para recuperar contraseña); plantilla de correo de recuperación; política de contraseña ≥ 10; activar protección contra contraseñas filtradas si el plan lo permite.
- [ ] Backups automáticos activos (probar una restauración).

## 2. Vercel
- [ ] Variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (públicas); `SUPABASE_SERVICE_ROLE_KEY`, `INTEGRATION_ENCRYPTION_KEY` (64 hex, sin comillas ni espacios), `CRON_SECRET`, `APP_URL`, Stripe y Resend (solo aquí, nunca en el chat ni en `VITE_`).
- [ ] `node scripts/smoke.mjs https://TU-DOMINIO` sin fallas (solo lectura; para probar los crons pasa `CRON_SECRET=... node scripts/smoke.mjs https://TU-DOMINIO --run-crons`); `/api/health` responde `200` con todo en verde.

## 2b. Soporte unificado con QSS (puente)
- [ ] Unir en QSS la rama `claude/communication-support-bridge` y ejecutar su migración `1731700000042_communication_support_bridge.sql`.
- [ ] En QSS (backend) y en Communication (Vercel) la **misma** variable `COMMUNICATION_BRIDGE_SECRET`: mínimo 32 caracteres aleatorios, solo en esos formularios, nunca en el chat.
- [ ] En Communication: `QSS_SUPPORT_URL` = dirección https de la API de QSS (sin barra final).
- [ ] Ejecutar las migraciones 23 a 28 de Communication.
- [ ] Prueba: pedir soporte desde Communication → aparece en la bandeja de QSS Staff con origen «communication»; responder desde Staff → la respuesta aparece en la pestaña «Soporte».

## 3. Pruebas manuales con servicios reales
| Prueba | Resultado esperado |
|---|---|
| Registro + correo de confirmación | Llega y permite entrar |
| Olvidé mi contraseña | Correo → pantalla de nueva contraseña → entra; las otras sesiones se cierran |
| Activar 2FA y entrar de nuevo | Pide código; sin él no se ven datos |
| Dos empresas con datos distintos | Cada una ve solo lo suyo (técnico externo y personal) |
| Subir PDF/foto/XML a documento, evidencia y adjunto | Se sube, se descarga con enlace firmado; >10 MB y tipos no permitidos se rechazan |
| Checkout y portal de Stripe en modo prueba + webhook | El plan cambia; firma inválida da 400 |
| Invitación por Resend | Correo con enlace correcto |
| Conectar QSS (clave API + webhook) y «Sincronizar ahora» | Órdenes aparecen; 12 sincronizaciones/10 min máximo |
| Notificaciones push | Llegan en celular con la app instalada |
| Cron semanal `retention` | Responde `ok` y `files` con conteos |
| Celular real (iOS y Android) | Sin desbordes, QR y cámara funcionan |

## 4. Legal y negocio
- [ ] `VITE_LEGAL_ENTITY`, `VITE_LEGAL_ADDRESS`, `VITE_LEGAL_EMAIL` y revisión legal de términos y privacidad.
- [ ] Dominio propio, Stripe en modo real, plan de precios por «externos activos».

## 5. Límites conocidos
- Sin códigos de respaldo de 2FA: un operador elimina el factor para recuperar la cuenta.
- Sin antivirus en archivos: solo tipo, tamaño y extensión validados.
- Nombre del producto sin cambiar («QSS Communication»); decisión del dueño.
- Limitación de frecuencia depende de la base de datos; si falla, deja pasar y registra.
