# Primer despliegue de prueba

Hazlo con **un proyecto de prueba** (no el de producción). Orden recomendado; cada paso tiene su comprobación.

1. **Supabase (proyecto nuevo, plan gratuito basta).**
   - `npm i -g supabase` · `supabase login` · `supabase link --project-ref <ref>` · `supabase db push`.
   - Comprobar: en SQL Editor, `select count(*) from pg_tables where schemaname='public' and not rowsecurity;` → 0.
   - Auth → URL Configuration: *Site URL* = la URL de Vercel (se conoce tras el paso 2; vuelve a ponerla).
   - Copiar **URL**, **anon key** y **service_role key** (esta última solo irá a Vercel, nunca al chat ni al repo).
2. **Vercel.** Importar `CelizD/vickias`, rama `claude/practical-volta-i3yd03` (framework Vite, ya detectado). Variables (Production y Preview):
   `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `CRON_SECRET` (`openssl rand -hex 24`), `INTEGRATION_ENCRYPTION_KEY` (`openssl rand -hex 32`), `APP_URL`.
   Opcionales para ir por partes: Stripe (`STRIPE_*`), Resend (`RESEND_API_KEY`, `MAIL_FROM`), push (`VAPID_*`, `VITE_VAPID_PUBLIC_KEY`).
   En plan Hobby, Vercel rechaza los crons de menos de un día: para la prueba quita temporalmente de `vercel.json` los de `*/15` y `* * * * *` (o usa Pro).
3. **Prueba de humo:** `node scripts/smoke.mjs https://TU-APP.vercel.app TU_CRON_SECRET` → todo «OK». Lo de Stripe saldrá FALLA hasta configurarlo (esperado).
4. **Recorrido manual** (dos navegadores): registrar empresa → invitar a un externo (copiar enlace) → aceptar → subir documento → aprobarlo → crear trabajo, asignar, entrada/salida con foto → revisar. Después poner el teléfono en modo avión, hacer una entrada y volver a conectar.
5. **Servicios, de uno en uno:** Resend → Stripe (tarjeta de prueba `4242…`) → push → QSS.
6. Anotar todo lo que falle; eso es la lista de correcciones.

Nunca pegues claves en el chat: ponlas directamente en Vercel/Supabase.
