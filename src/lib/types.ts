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
export interface UserContext {
  tenants: TenantMembership[]
  externals: ExternalMembership[]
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
  kind: 'message' | 'announcement' | 'document_review' | 'document_alert'
  title: string
  body: string
  target: 'messages' | 'announcements' | 'documents'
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

export interface PlanInfo {
  code: string
  name: string
  max_externals: number
  purchasable: boolean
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
