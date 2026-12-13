# QSS Communication

Portal para **proveedores, técnicos y mecánicos externos** de las empresas: comunicados con acuse de lectura,
mensajes, control de documentos con vencimiento y, más adelante, trabajo en campo.

Es un **producto independiente de QSS**: tiene su propia base de datos, su propio cobro y su propio despliegue.
Se vende como extra a clientes de QSS y también a empresas que no usan QSS. La conexión con QSS es opcional y
va por API y webhooks (ver `docs/ARCHITECTURE.md`).

## Stack
React + Vite + TypeScript · Supabase (Postgres, Auth, Storage, RLS) · Vercel (hosting y funciones) · Stripe.

## Empezar
```bash
npm install
cp .env.example .env     # completa VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY
npm run dev
npm test                 # aplica las migraciones sobre Postgres (PGlite) y prueba el aislamiento RLS
npm run build
```

## Base de datos
Las migraciones están en `supabase/migrations/` y se aplican en orden. Cada tabla nueva debe tener `tenant_id`,
RLS habilitado y pruebas en `tests/`. Para aplicarlas a un proyecto Supabase: `supabase db push`.

## Estado
Fases 0, 1, 2 y 3 completadas. Ver `docs/ROADMAP.md`.

## Conectar con Supabase
1. Crea un proyecto en Supabase y aplica las migraciones: `supabase link` y `supabase db push`.
2. Copia la URL y la clave `anon` del proyecto a `.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`).
3. En Authentication → URL Configuration agrega la URL de la app como *Site URL* y `…/invitar/*` como redirección permitida.
4. Recomendado: exigir contraseñas de 10+ caracteres y activar la protección contra contraseñas filtradas.
Sin esas variables la app solo muestra una pantalla de estado.

## Correo y tareas programadas
- **Correo (Resend):** define `RESEND_API_KEY`, `MAIL_FROM` (dominio verificado en Resend) y `APP_URL` (https). Sin ellas la app
  funciona igual: el enlace de invitación se muestra para copiarlo y las notificaciones quedan solo dentro de la app.
- **Tareas programadas** (`vercel.json`): `/api/cron/document-alerts` (diaria) y `/api/cron/send-notifications` (diaria en `vercel.json`; cada ~10 min desde GitHub Actions, ver abajo).
  Ambas exigen `CRON_SECRET` (mínimo 16 caracteres). **En Vercel Hobby solo se permiten crons diarios**: las tareas frecuentes las ejecuta `.github/workflows/cron.yml` (secretos `APP_URL` y `CRON_SECRET` en GitHub); con Pro puedes ponerlas en `vercel.json`;
  en el plan Hobby cambia `*/15 * * * *` por una frecuencia diaria (`0 14 * * *`) o el despliegue será rechazado.
- `SUPABASE_SERVICE_ROLE_KEY` solo va en variables de entorno del servidor (Vercel), nunca en el navegador ni con prefijo `VITE_`.

## Cobro con Stripe
1. En Stripe crea un producto por plan (Starter, Growth, Scale) con su precio mensual y copia cada `price_…`.
2. Variables de servidor en Vercel: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`.
3. Webhook en Stripe → `https://TU-DOMINIO/api/stripe-webhook` con los eventos `checkout.session.completed`,
   `customer.subscription.created|updated|deleted`, `invoice.paid`, `invoice.payment_succeeded`, `invoice.payment_failed`.
4. Activa y configura el *Customer portal* de Stripe (método de pago, cancelar, cambiar de plan).
5. Hazte operador (`insert into platform_operators(user_id) values ('<tu uuid>');`), entra a `/operador`, y en **Planes** pega el
   `price_…` de cada plan y ajusta los límites de externos. Hasta entonces nadie puede contratar.
6. Cada empresa nueva recibe 14 días de prueba. Al terminar sin pagar queda en solo lectura (no se borra nada).
Los límites actuales (25/25/100/500 externos) son provisionales: edítalos en la consola.

## Conectar con QSS
Requisitos: `INTEGRATION_ENCRYPTION_KEY` (32 bytes en hexadecimal: `openssl rand -hex 32`), `APP_URL` (https) y `CRON_SECRET`.
1. En QSS → Integraciones crea una **clave API** (solo lectura basta para recibir OT; de **escritura** si quieres que QSS Communication avise el avance) y un **webhook** con los eventos «OT creada» y «OT completada» (copia su secreto `whsec_…`).
2. En QSS Communication → pestaña **QSS** (administrador): pega la dirección de QSS, la clave y el secreto. La conexión se prueba antes de guardarse y muestra la dirección del webhook; ponla en el webhook de QSS.
3. Las OT llegan a la lista; el coordinador **ofrece** las que quiera a una empresa externa. Nada sale automáticamente.
4. El cron `/api/cron/qss-sync` (cada ~10 min desde GitHub Actions, o cada 15 min en `vercel.json` con Vercel Pro) hace el barrido de respaldo y envía lo pendiente.
Nota: según el plan de QSS, la API y los webhooks pueden requerir el plan Enterprise de QSS; si QSS rechaza la clave, la pestaña lo mostrará.

## Sin conexión y push

1. Genera claves VAPID: `npx web-push generate-vapid-keys`.
2. Define `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (mailto: de contacto) y `VITE_VAPID_PUBLIC_KEY` (la misma pública).
3. `/api/cron/send-push` corre cada minuto con Vercel Pro; en Hobby lo llama cada ~10 min `.github/workflows/cron.yml`; alternativa: un Database Webhook de Supabase (INSERT en `notifications`) que llame a ese endpoint con `Authorization: Bearer CRON_SECRET`.
4. En iPhone el push solo funciona con la app instalada en pantalla de inicio.

Sin las claves, la app funciona igual y el push queda desactivado. Pendiente de probar en dispositivos reales.

## Lanzamiento
Ver `docs/LAUNCH.md` (lista de pasos, operación y límites conocidos).

> Nota de despliegue: las 5 tareas programadas viven en una sola función (`api/cron/[task].ts`) porque el plan Hobby de Vercel admite máximo 12 funciones; hay 9. Un test falla si se pasa del límite.
