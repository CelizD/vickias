# Hoja de ruta

- [x] **Fase 0 · Cimientos:** repo, esquema base con RLS (`profiles`, `tenants`, `tenant_members`, `audit_logs`), pruebas de aislamiento, CI, configuración de Vercel.
- [x] **Fase 1 · Cuentas y acceso:** registro y login, alta de empresa, empresas externas y sus técnicos, invitaciones con token de un solo uso (7 días), panel de la empresa y portal del externo. Pendiente: envío automático del correo de invitación (hoy se copia el enlace o se abre el correo del usuario); llega con las notificaciones de la Fase 3.
- [x] **Fase 2 · Cumplimiento:** catálogo de documentos requeridos (de la empresa o de cada persona), carga privada de PDF/JPG/PNG (≤10 MB), revisión con motivo de rechazo, estado de cumplimiento (Apto / No apto), alertas de vencimiento a 30, 15 y 7 días y vencidos (cron diario). Pendiente: enviar esas alertas por correo/push (Fase 3).
- [x] **Fase 3 · Comunicación:** conversaciones entre la empresa y sus externos (con audiencia: solo responsables o todo el equipo), comunicados con acuse de lectura («Enterado») y seguimiento de quién falta, notificaciones dentro de la app y por correo agrupado (Resend), correo de invitación automático, aviso al aprobar/rechazar documentos y al vencer. Pendiente: notificaciones push (comparten *service worker* con el modo sin conexión de la Fase 5) y adjuntos en mensajes.
- [x] **Fase 4 · Cobro:** Stripe (planes por externos activos), límites, prueba gratis de 14 días, consola del operador. Precios y límites son datos editables (`plans`), pendientes de definir.
- [x] **Fase 5 · Trabajo en campo:** solicitudes de trabajo (prioridad, lista de revisión, fecha límite), asignación solo a personas «Apto» (se revalida al registrar entrada), entrada/salida con ubicación opcional, evidencias privadas (JPG/PNG/PDF ≤10 MB), reporte con lista marcada y firma de quien recibe, revisión (aprobar o pedir correcciones con reenvío), cancelación, historial y avisos.
- [ ] **Fase 5b · Modo sin conexión y push:** PWA con *service worker*, cola de acciones/fotos sin señal y notificaciones push (comparten el *service worker*). Hoy el trabajo en campo requiere conexión.
- [x] **Fase 6 · Integración con QSS (camino A, sin cambios en QSS):** conexión con clave API y secreto de webhook (cifrados), webhooks firmados `X-QSS-Signature` (OT creada/completada), barrido de respaldo cada 15 min, el coordinador ofrece OT elegidas a una empresa externa, escritura de vuelta opcional (iniciar / completar) con reintentos. Pendiente por validar contra un QSS real (formato exacto de la lista de OT y permisos de la clave).
- [ ] **Fase 7 · Endurecimiento y lanzamiento.**

## Pendiente por definir
Precio por externos activos (tramos), dominio, y si se entrega hasta la Fase 3 o con cobro.
