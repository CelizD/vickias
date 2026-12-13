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
| Operador del producto | consola interna con service role (Fase 4) |

## Integración con QSS (camino A, Fase 6)
- **QSS → Communication:** webhook firmado (`X-QSS-Signature: t=<ts>,v1=<hmac-sha256>`) con
  `work_order.created` y `work_order.completed`. Se valida la firma y la antigüedad (5 min) y se procesa de forma idempotente.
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
