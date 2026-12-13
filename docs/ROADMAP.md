# Hoja de ruta

- [x] **Fase 0 · Cimientos:** repo, esquema base con RLS (`profiles`, `tenants`, `tenant_members`, `audit_logs`), pruebas de aislamiento, CI, configuración de Vercel.
- [x] **Fase 1 · Cuentas y acceso:** registro y login, alta de empresa, empresas externas y sus técnicos, invitaciones con token de un solo uso (7 días), panel de la empresa y portal del externo. Pendiente: envío automático del correo de invitación (hoy se copia el enlace o se abre el correo del usuario); llega con las notificaciones de la Fase 3.
- [x] **Fase 2 · Cumplimiento:** catálogo de documentos requeridos (de la empresa o de cada persona), carga privada de PDF/JPG/PNG (≤10 MB), revisión con motivo de rechazo, estado de cumplimiento (Apto / No apto), alertas de vencimiento a 30, 15 y 7 días y vencidos (cron diario). Pendiente: enviar esas alertas por correo/push (Fase 3).
- [ ] **Fase 3 · Comunicación:** mensajes, comunicados con acuse, notificaciones.
- [ ] **Fase 4 · Cobro:** Stripe (planes por externos activos), límites, prueba gratis, consola del operador.
- [ ] **Fase 5 · Trabajo en campo:** solicitudes de trabajo, reportes, evidencias, firma, check-in/out, modo offline.
- [ ] **Fase 6 · Integración con QSS (camino A):** conector, webhooks, escritura de vuelta, consulta de respaldo.
- [ ] **Fase 7 · Endurecimiento y lanzamiento.**

## Pendiente por definir
Precio por externos activos (tramos), dominio, y si se entrega hasta la Fase 3 o con cobro.
