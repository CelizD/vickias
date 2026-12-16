export type TenantRole = 'admin' | 'coordinator' | 'viewer'
export type ExtRole = 'ext_admin' | 'ext_technician' | 'ext_viewer'
export type CompanyKind = 'supplier' | 'contractor' | 'technician' | 'mechanic'

export const TENANT_ROLE_LABEL: Record<TenantRole, string> = {
  admin: 'Administrador',
  coordinator: 'Coordinador',
  viewer: 'Solo lectura',
}
export const EXT_ROLE_LABEL: Record<ExtRole, string> = {
  ext_admin: 'Responsable',
  ext_technician: 'Técnico',
  ext_viewer: 'Solo lectura',
}
export const KIND_LABEL: Record<CompanyKind, string> = {
  supplier: 'Proveedor',
  contractor: 'Contratista',
  technician: 'Técnico independiente',
  mechanic: 'Mecánico / taller',
}

export interface TenantMembership {
  role: TenantRole
  tenant: { id: string; name: string }
}
export interface ExternalMembership {
  id: string
  role: ExtRole
  tenant: { id: string; name: string }
  company: { id: string; name: string }
}
export interface ContractorMembership {
  id: string
  role: ExtRole
  contractor: { id: string; name: string; slug: string; tax_id: string }
}
export interface ContractorLink {
  id: string
  tenant_id: string
  contractor_id: string
  external_company_id: string | null
  status: 'invited' | 'active' | 'paused' | 'revoked'
  tenant_name?: string
  company_name?: string
}
export interface UserContext {
  tenants: TenantMembership[]
  externals: ExternalMembership[]
  contractors?: ContractorMembership[]
}

export interface ExternalCompany {
  id: string
  name: string
  kind: CompanyKind
  tax_id: string
  contact_name: string
  contact_email: string
  contact_phone: string
  status: 'active' | 'suspended'
}
export interface ExternalPerson {
  id: string
  user_id: string
  external_company_id: string
  role: ExtRole
  status: 'active' | 'disabled'
  name: string
  email: string
}
export interface InvitationRow {
  id: string
  kind: 'member' | 'external'
  role: string
  external_company_id: string | null
  email: string
  expires_at: string
  accepted_at: string | null
  revoked_at: string | null
}
export interface TeamPerson {
  id: string
  user_id: string
  role: TenantRole
  name: string
  email: string
}

export type { ComplianceState } from './documents'

export interface DocumentType {
  id: string
  name: string
  description: string
  scope: 'company' | 'person'
  requires_expiry: boolean
  required: boolean
  applies_to: CompanyKind[]
  active: boolean
}
export interface ComplianceItem {
  company_id: string
  member_id: string | null
  type_id: string
  type_name: string
  scope: 'company' | 'person'
  state: import('./documents').ComplianceState
  document_id: string | null
  expires_on: string | null
  review_note: string
}
export interface ComplianceSummary {
  company_id: string
  total: number
  ok: number
  expiring: number
  expired: number
  missing: number
  pending: number
  rejected: number
  compliant: boolean
}
export interface PendingDocument {
  id: string
  external_company_id: string
  member_id: string | null
  file_path: string
  file_name: string
  created_at: string
  expires_on: string | null
  issued_on: string | null
  document_types: { name: string } | null
}
export interface DocumentAlert {
  id: string
  external_company_id: string
  document_id: string
  kind: 'd30' | 'd15' | 'd7' | 'expired'
  created_at: string
}

export interface Thread {
  id: string
  external_company_id: string
  subject: string
  audience: 'leads' | 'all'
  created_by: string | null
  closed_at: string | null
  last_message_at: string
}
export interface ChatMessage {
  id: string
  sender_id: string | null
  sender_name: string
  sender_side: 'staff' | 'external'
  body: string
  created_at: string
}
export type Severity = 'info' | 'important' | 'safety'
export interface Announcement {
  id: string
  title: string
  body: string
  severity: Severity
  target: 'all' | 'companies'
  requires_ack: boolean
  ack_due_on: string | null
  published_at: string
  archived_at: string | null
}
export interface AckRow {
  announcement_id: string
  user_id: string
  external_company_id: string
  role: ExtRole
  acknowledged_at: string | null
}
export interface AppNotification {
  id: string
  kind: 'message' | 'announcement' | 'document_review' | 'document_alert' | 'work'
  title: string
  body: string
  target: 'messages' | 'announcements' | 'documents' | 'work'
  read_at: string | null
  created_at: string
}

export interface BillingOverview {
  plan_code: string
  plan_name: string
  status: 'trialing' | 'active' | 'past_due' | 'canceled' | 'suspended'
  access: 'full' | 'restricted'
  trial_ends_at: string | null
  current_period_end: string | null
  grace_ends_at: string | null
  cancel_at_period_end: boolean
  max_externals: number
  used_externals: number
  can_manage: boolean
  has_billing: boolean
}

export interface ContractorBillingOverview {
  plan_code: string
  plan_name: string
  status: 'trialing' | 'active' | 'past_due' | 'canceled' | 'suspended'
  access: 'full' | 'restricted'
  trial_ends_at: string | null
  current_period_end: string | null
  grace_ends_at: string | null
  cancel_at_period_end: boolean
  max_technicians: number
  used_technicians: number
  max_clients: number
  used_clients: number
  can_manage: boolean
  has_billing: boolean
}

export interface PlanInfo {
  code: string
  name: string
  max_externals: number
  purchasable: boolean
  audience?: 'tenant' | 'contractor'
  max_clients?: number | null
}

export interface OperatorTenant {
  tenant_id: string
  name: string
  slug: string
  created_at: string
  plan_code: string
  status: string
  access: string
  trial_ends_at: string | null
  current_period_end: string | null
  externals_active: number
  companies: number
  staff: number
}

export interface OperatorPlan {
  code: string
  name: string
  max_externals: number
  purchasable: boolean
  stripe_price_id: string | null
}

export type WorkStatus = 'open' | 'assigned' | 'in_progress' | 'submitted' | 'rework' | 'completed' | 'canceled'
export type WorkPriority = 'low' | 'normal' | 'high' | 'urgent'
export type MaintenanceKind = 'general' | 'corrective' | 'preventive'
export type OfferStatus = 'pending' | 'accepted' | 'declined'

export const WORK_STATUS_LABEL: Record<WorkStatus, string> = {
  open: 'Sin asignar',
  assigned: 'Asignado',
  in_progress: 'En curso',
  submitted: 'Por revisar',
  rework: 'Corregir',
  completed: 'Completado',
  canceled: 'Cancelado',
}
export const WORK_PRIORITY_LABEL: Record<WorkPriority, string> = { low: 'Baja', normal: 'Normal', high: 'Alta', urgent: 'Urgente' }
export const MAINTENANCE_KIND_LABEL: Record<MaintenanceKind, string> = {
  general: 'General',
  corrective: 'Correctivo',
  preventive: 'Preventivo',
}
export const OFFER_STATUS_LABEL: Record<OfferStatus, string> = {
  pending: 'Por aceptar',
  accepted: 'Aceptada',
  declined: 'Rechazada',
}

export interface WorkRequest {
  id: string
  external_company_id: string
  company_name: string
  title: string
  description: string
  location: string
  priority: WorkPriority
  due_on: string | null
  checklist: string[]
  requires_evidence: boolean
  external_ref: string | null
  status: WorkStatus
  assigned_member_id: string | null
  assignee_name: string | null
  check_in_at: string | null
  check_out_at: string | null
  /** Tipos de permiso de trabajo que se exigen antes de la entrada. */
  permit_kinds: PermitKind[]
  created_at: string
  offer_status?: OfferStatus
  declined_reason?: string
  maintenance_kind?: MaintenanceKind
  equipment_label?: string
  tenant_id?: string
  tenant_name?: string
}

export interface WorkDetailData {
  events: Array<{ id: string; kind: string; lat: number | null; lng: number | null; note: string; created_at: string }>
  evidence: Array<{ id: string; file_path: string; file_name: string; mime_type: string; caption: string }>
  reports: Array<{
    id: string; attempt: number; summary: string; checklist: Array<{ text: string; done: boolean }>; signer_name: string
    signature_png: string; submitted_at: string; decision: 'approved' | 'rejected' | null; review_note: string
  }>
}

export interface Assignee {
  member_id: string
  name: string
  role: ExtRole
  apt: boolean
}

export interface QssConnection {
  id: string
  base_url: string
  writeback: boolean
  status: 'active' | 'error' | 'paused'
  last_event_at: string | null
  last_poll_at: string | null
  last_error: string | null
}

export interface QssOrder {
  id: string
  qss_order_id: string
  folio: string
  title: string
  order_type: string
  priority: string
  equipment_code: string
  equipment_name: string
  state: 'open' | 'completed' | 'closed'
  work_request_id: string | null
  first_seen_at: string
}

export interface QssOutboxItem {
  id: string
  action: 'offered' | 'accepted' | 'declined' | 'start' | 'complete' | `comment:${string}` | `evidence:${string}`
  state: 'pending' | 'sending' | 'sent' | 'failed'
  attempts: number
  last_error: string | null
}

// --- Seguridad e inducciones (Fase 8) ---
export type PermitKind = 'height' | 'confined_space' | 'hot_work' | 'electrical' | 'excavation' | 'other'
export const PERMIT_KIND_LABEL: Record<PermitKind, string> = {
  height: 'Trabajo en altura', confined_space: 'Espacio confinado', hot_work: 'Trabajo en caliente',
  electrical: 'Trabajo eléctrico', excavation: 'Excavación', other: 'Otro',
}
export type PermitStatus = 'requested' | 'approved' | 'rejected' | 'closed' | 'canceled'
export const PERMIT_STATUS_LABEL: Record<PermitStatus, string> = {
  requested: 'Por revisar', approved: 'Aprobado', rejected: 'Rechazado', closed: 'Cerrado', canceled: 'Cancelado',
}
export interface WorkPermit {
  id: string; request_id: string; kind: PermitKind; hazards: string; measures: string; status: PermitStatus
  requested_at: string; review_note: string; valid_from: string | null; valid_until: string | null
}
export interface PendingPermit extends WorkPermit { work_title: string }

export interface SafetyCourse {
  id: string; title: string; description: string; material: string; validity_months: number | null
  pass_score: number | null; required: boolean; active: boolean
}
export interface CourseQuestionInput { question: string; options: string[]; correct: number }
export type CourseState = 'valid' | 'expiring' | 'expired' | 'missing'
export const COURSE_STATE_LABEL: Record<CourseState, string> = { valid: 'Vigente', expiring: 'Por vencer', expired: 'Vencido', missing: 'Pendiente' }
export interface MyCourse {
  course_id: string; title: string; description: string; required: boolean; validity_months: number | null; has_quiz: boolean
  state: CourseState; completed_at: string | null; expires_at: string | null; attempts_today: number
}
export interface SafetyOverviewRow {
  company_id: string; company_name: string; member_id: string; member_name: string; course_id: string; course_title: string
  required: boolean; state: CourseState; expires_at: string | null
}
export interface AccessCheck {
  found: boolean; member_id?: string; name?: string; company?: string; role?: string; apt?: boolean; allowed?: boolean
  action?: 'check' | 'entry' | 'exit'; issues?: Array<{ kind: 'document' | 'course'; name: string; state: string }>
}
export interface AccessEvent { id: string; kind: 'entry' | 'exit' | 'denied'; person: string | null; company: string | null; created_at: string }
