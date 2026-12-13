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
Fase 0 (cimientos) completada. Ver `docs/ROADMAP.md`.
