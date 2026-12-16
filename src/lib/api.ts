import { cacheClear, cacheGet, cacheSet, cacheSetScope } from './cache'
import { buildStoragePath, safeFileName, sniffAvatarMime, validateAttachment, validateFile } from './documents'
import { isNetworkError } from './offlineQueue'
import { PASSWORD_MIN, checkNewPassword } from './password'
import { checkAvailability, checkShift, type AvailabilityKind, type ScheduleEntry } from './schedule'
import { supabase } from './supabase'
import type {
  AccessCheck,
  AccessEvent,
  CourseQuestionInput,
  MyCourse,
  PendingPermit,
  PermitKind,
  SafetyCourse,
  SafetyOverviewRow,
  WorkPermit,
  AckRow,
  BillingOverview,
  ContractorBillingOverview,
  ContractorLink,
  ContractorMembership,
  MaintenanceKind,
  OperatorPlan,
  OperatorTenant,
  PlanInfo,
  Announcement,
  Assignee,
  QssConnection,
  QssOrder,
  QssOutboxItem,
  WorkDetailData,
  WorkPriority,
  WorkRequest,
  AppNotification,
  ChatMessage,
  CompanyKind,
  ComplianceItem,
  ComplianceSummary,
  DocumentAlert,
  DocumentType,
  PendingDocument,
  Severity,
  Thread,
  ExtRole,
  ExternalCompany,
  ExternalPerson,
  InvitationRow,
  TeamPerson,
  TenantRole,
  UserContext,
} from './types'

function db() {
  if (!supabase) throw new Error('Supabase no está configurado.')
  return supabase
}

export const MFA_REQUIRED_EVENT = 'qssc:mfa-required'

function fail(error: { message: string } | null): void {
  if (error) {
    // Si el servidor pide verificación en dos pasos a mitad de sesión, la app muestra la pantalla del código.
    if (/verificación en dos pasos/i.test(error.message) && typeof window !== 'undefined') window.dispatchEvent(new Event(MFA_REQUIRED_EVENT))
    throw new Error(error.message)
  }
}

type Profile = { id: string; full_name: string; email: string }

async function profilesById(ids: string[]): Promise<Map<string, Profile>> {
  if (ids.length === 0) return new Map()
  const { data, error } = await db().from('profiles').select('id, full_name, email').in('id', ids)
  fail(error)
  return new Map((data as Profile[]).map((p) => [p.id, p]))
}

export async function loadContext(userId: string): Promise<UserContext> {
  const [tm, em, cm] = await Promise.all([
    db().from('tenant_members').select('role, tenants(id, name)').eq('user_id', userId),
    db()
      .from('external_members')
      .select('id, role, tenants(id, name), external_companies(id, name)')
      .eq('user_id', userId)
      .eq('status', 'active'),
    db()
      .from('contractor_members')
      .select('id, role, contractors(id, name, slug, tax_id)')
      .eq('user_id', userId)
      .eq('status', 'active'),
  ])
  fail(tm.error)
  fail(em.error)
  const contractors: ContractorMembership[] = cm.error
    ? []
    : (cm.data ?? [])
        .map((r) => {
          const row = r as unknown as {
            id: string
            role: ExtRole
            contractors: { id: string; name: string; slug: string; tax_id: string } | null
          }
          return { id: row.id, role: row.role, contractor: row.contractors }
        })
        .filter((r): r is ContractorMembership => Boolean(r.contractor))
  return {
    tenants: (tm.data ?? []).map((r) => {
      const row = r as unknown as { role: TenantRole; tenants: { id: string; name: string } }
      return { role: row.role, tenant: row.tenants }
    }),
    externals: (em.data ?? [])
      .map((r) => {
        const row = r as unknown as {
          id: string
          role: ExtRole
          tenants: { id: string; name: string } | null
          external_companies: { id: string; name: string } | null
        }
        return { id: row.id, role: row.role, tenant: row.tenants, company: row.external_companies }
      })
      .filter((r): r is typeof r & { tenant: { id: string; name: string }; company: { id: string; name: string } } =>
        Boolean(r.tenant && r.company),
      ),
    contractors,
  }
}

export async function createTenant(name: string, slug: string): Promise<string> {
  const { data, error } = await db().rpc('create_tenant', { p_name: name, p_slug: slug })
  fail(error)
  return data as string
}

export async function createContractor(name: string, slug: string, taxId = ''): Promise<string> {
  const { data, error } = await db().rpc('create_contractor', { p_name: name, p_slug: slug, p_tax_id: taxId })
  fail(error)
  return data as string
}

export async function linkContractorCompany(contractorId: string, companyId: string): Promise<string> {
  const { data, error } = await db().rpc('link_contractor_company', { p_contractor: contractorId, p_company: companyId })
  fail(error)
  return data as string
}

export async function listContractorLinks(contractorId: string): Promise<ContractorLink[]> {
  const { data, error } = await db()
    .from('contractor_links')
    .select('id, tenant_id, contractor_id, external_company_id, status, tenants(name), external_companies(name)')
    .eq('contractor_id', contractorId)
    .order('created_at', { ascending: false })
  fail(error)
  return (data ?? []).map((r) => {
    const row = r as unknown as ContractorLink & { tenants: { name: string } | null; external_companies: { name: string } | null }
    return {
      id: row.id,
      tenant_id: row.tenant_id,
      contractor_id: row.contractor_id,
      external_company_id: row.external_company_id,
      status: row.status,
      tenant_name: row.tenants?.name ?? '',
      company_name: row.external_companies?.name ?? '',
    }
  })
}

export async function setContractorLinkStatus(linkId: string, status: 'active' | 'paused' | 'revoked'): Promise<void> {
  const { error } = await db().rpc('set_contractor_link_status', { p_link: linkId, p_status: status })
  fail(error)
}

export async function listCompanies(tenantId: string): Promise<ExternalCompany[]> {
  const { data, error } = await db()
    .from('external_companies')
    .select('id, name, kind, tax_id, contact_name, contact_email, contact_phone, status')
    .eq('tenant_id', tenantId)
    .order('name')
  fail(error)
  return data as ExternalCompany[]
}

export async function createCompany(
  tenantId: string,
  input: { name: string; kind: CompanyKind; tax_id: string; contact_name: string; contact_email: string; contact_phone: string },
): Promise<void> {
  const { error } = await db().from('external_companies').insert({ tenant_id: tenantId, ...input })
  fail(error)
}

export async function setCompanyStatus(companyId: string, status: 'active' | 'suspended'): Promise<void> {
  const { error } = await db().from('external_companies').update({ status }).eq('id', companyId)
  fail(error)
}

export async function listExternalPeople(tenantId: string): Promise<ExternalPerson[]> {
  const { data, error } = await db()
    .from('external_members')
    .select('id, user_id, external_company_id, role, status')
    .eq('tenant_id', tenantId)
  fail(error)
  const rows = data as Array<Omit<ExternalPerson, 'name' | 'email'>>
  const profiles = await profilesById(rows.map((r) => r.user_id))
  return rows.map((r) => ({
    ...r,
    name: profiles.get(r.user_id)?.full_name || '(sin nombre)',
    email: profiles.get(r.user_id)?.email ?? '',
  }))
}

export async function listTeam(tenantId: string): Promise<TeamPerson[]> {
  const { data, error } = await db().from('tenant_members').select('id, user_id, role').eq('tenant_id', tenantId)
  fail(error)
  const rows = data as Array<Omit<TeamPerson, 'name' | 'email'>>
  const profiles = await profilesById(rows.map((r) => r.user_id))
  return rows.map((r) => ({
    ...r,
    name: profiles.get(r.user_id)?.full_name || '(sin nombre)',
    email: profiles.get(r.user_id)?.email ?? '',
  }))
}

export async function listInvitations(tenantId: string): Promise<InvitationRow[]> {
  const { data, error } = await db()
    .from('invitations')
    .select('id, kind, role, external_company_id, email, expires_at, accepted_at, revoked_at')
    .eq('tenant_id', tenantId)
    .is('accepted_at', null)
    .is('revoked_at', null)
    .order('created_at', { ascending: false })
  fail(error)
  return data as InvitationRow[]
}

/** Devuelve el token en claro (solo se muestra una vez). */
export async function createInvitation(input: {
  tenantId: string
  kind: 'member' | 'external'
  role: string
  email: string
  companyId?: string | null
}): Promise<string> {
  const { data, error } = await db().rpc('create_invitation', {
    p_tenant: input.tenantId,
    p_kind: input.kind,
    p_role: input.role,
    p_email: input.email,
    p_company: input.companyId ?? null,
  })
  fail(error)
  return data as string
}

export async function revokeInvitation(id: string): Promise<void> {
  const { error } = await db().rpc('revoke_invitation', { p_invitation: id })
  fail(error)
}

export async function setExternalMemberStatus(memberId: string, status: 'active' | 'disabled'): Promise<void> {
  const { error } = await db().rpc('set_external_member_status', { p_member: memberId, p_status: status })
  fail(error)
}

export interface InvitationPreview {
  tenant_name: string
  kind: 'member' | 'external'
  role: string
  company_name: string | null
  email: string
}

export async function previewInvitation(token: string): Promise<InvitationPreview | null> {
  const { data, error } = await db().rpc('invitation_preview', { p_token: token })
  fail(error)
  const rows = data as InvitationPreview[] | null
  return rows && rows.length > 0 ? rows[0] : null
}

export async function acceptInvitation(token: string): Promise<void> {
  const { error } = await db().rpc('accept_invitation', { p_token: token })
  fail(error)
}

export interface PendingInvitation { id: string; tenant_name: string; kind: 'member' | 'external'; role: string; company_name: string | null; expires_at: string }
/** Invitaciones dirigidas a mi correo (solo si está confirmado). */
export async function listMyInvitations(): Promise<PendingInvitation[]> {
  const { data, error } = await db().rpc('my_pending_invitations')
  fail(error)
  return (data ?? []) as PendingInvitation[]
}
export async function acceptMyInvitation(id: string): Promise<void> {
  const { error } = await db().rpc('accept_my_invitation', { p_invitation: id })
  fail(error)
}

// ---------------------------------------------------------------------------
// Documentos y cumplimiento (Fase 2)
// ---------------------------------------------------------------------------
const DOCS_BUCKET = 'documents'

export async function listDocumentTypes(tenantId: string): Promise<DocumentType[]> {
  const { data, error } = await db()
    .from('document_types')
    .select('id, name, description, scope, requires_expiry, required, applies_to, active')
    .eq('tenant_id', tenantId)
    .order('name')
  fail(error)
  return data as DocumentType[]
}

export async function createDocumentType(
  tenantId: string,
  input: Pick<DocumentType, 'name' | 'description' | 'scope' | 'requires_expiry' | 'required' | 'applies_to'>,
): Promise<void> {
  const { error } = await db().from('document_types').insert({ tenant_id: tenantId, ...input })
  fail(error)
}

export async function updateDocumentType(
  id: string,
  patch: Partial<Pick<DocumentType, 'required' | 'active' | 'requires_expiry'>>,
): Promise<void> {
  const { error } = await db().from('document_types').update(patch).eq('id', id)
  fail(error)
}

export async function complianceItems(tenantId: string): Promise<ComplianceItem[]> {
  const { data, error } = await db().rpc('compliance_items', { p_tenant: tenantId })
  fail(error)
  return (data ?? []) as ComplianceItem[]
}

export async function complianceSummary(tenantId: string): Promise<ComplianceSummary[]> {
  const { data, error } = await db().rpc('compliance_summary', { p_tenant: tenantId })
  fail(error)
  return (data ?? []) as ComplianceSummary[]
}

export async function listPendingDocuments(tenantId: string): Promise<PendingDocument[]> {
  const { data, error } = await db()
    .from('external_documents')
    .select('id, external_company_id, member_id, file_path, file_name, created_at, expires_on, issued_on, document_types(name)')
    .eq('tenant_id', tenantId)
    .eq('status', 'pending')
    .order('created_at')
  fail(error)
  return data as unknown as PendingDocument[]
}

export async function listAlerts(tenantId: string): Promise<DocumentAlert[]> {
  const { data, error } = await db()
    .from('document_alerts')
    .select('id, external_company_id, document_id, kind, created_at')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
    .limit(50)
  fail(error)
  return data as DocumentAlert[]
}

export async function reviewDocument(id: string, decision: 'approved' | 'rejected', note: string): Promise<void> {
  const { error } = await db().rpc('review_document', { p_document: id, p_decision: decision, p_note: note })
  fail(error)
}

/** URL temporal (60 s) para abrir un archivo. El bucket es privado. */
export async function documentUrl(path: string): Promise<string> {
  const { data, error } = await db().storage.from(DOCS_BUCKET).createSignedUrl(path, 60)
  if (error || !data) throw new Error('No se pudo abrir el archivo.')
  return data.signedUrl
}

export async function uploadDocument(input: {
  tenantId: string
  companyId: string
  memberId: string | null
  typeId: string
  file: File
  issuedOn: string | null
  expiresOn: string | null
}): Promise<void> {
  const check = await validateFile(input.file)
  if (!check.ok) throw new Error(check.error)
  const path = buildStoragePath(input.tenantId, input.companyId, input.file.name, crypto.randomUUID())
  const up = await db().storage.from(DOCS_BUCKET).upload(path, input.file, { contentType: check.mime, upsert: false })
  if (up.error) throw new Error('No se pudo subir el archivo. Intenta de nuevo.')
  const { error } = await db().rpc('submit_document', {
    p_company: input.companyId,
    p_member: input.memberId,
    p_type: input.typeId,
    p_path: path,
    p_file_name: input.file.name,
    p_mime: check.mime,
    p_size: input.file.size,
    p_issued_on: input.issuedOn,
    p_expires_on: input.expiresOn,
  })
  if (error) {
    // No dejar archivos huérfanos si el registro falló.
    await db().storage.from(DOCS_BUCKET).remove([path])
    fail(error)
  }
}

// ---------------------------------------------------------------------------
// Mensajes, comunicados y notificaciones (Fase 3)
// ---------------------------------------------------------------------------
export async function listThreads(tenantId: string): Promise<Thread[]> {
  const { data, error } = await db()
    .from('threads')
    .select('id, external_company_id, subject, audience, created_by, closed_at, last_message_at')
    .eq('tenant_id', tenantId)
    .order('last_message_at', { ascending: false })
    .limit(100)
  fail(error)
  return data as Thread[]
}

export async function threadUnreadCounts(): Promise<Map<string, number>> {
  const { data, error } = await db().rpc('thread_unread_counts')
  fail(error)
  return new Map(((data ?? []) as Array<{ thread_id: string; unread: number }>).map((r) => [r.thread_id, r.unread]))
}

export async function listMessages(threadId: string): Promise<ChatMessage[]> {
  const { data, error } = await db()
    .from('messages')
    .select('id, sender_id, sender_name, sender_side, body, created_at')
    .eq('thread_id', threadId)
    .order('created_at')
    .limit(500)
  fail(error)
  return data as ChatMessage[]
}

export async function createThread(companyId: string, subject: string, audience: 'leads' | 'all', body: string): Promise<string> {
  const { data, error } = await db().rpc('create_thread', { p_company: companyId, p_subject: subject, p_audience: audience, p_body: body })
  fail(error)
  return data as string
}

export async function postMessage(threadId: string, body: string): Promise<void> {
  const { error } = await db().rpc('post_message', { p_thread: threadId, p_body: body })
  fail(error)
}

export async function markThreadRead(threadId: string): Promise<void> {
  const { error } = await db().rpc('mark_thread_read', { p_thread: threadId })
  fail(error)
}

export async function setThreadClosed(threadId: string, closed: boolean): Promise<void> {
  const { error } = await db().rpc('set_thread_closed', { p_thread: threadId, p_closed: closed })
  fail(error)
}

export async function listAnnouncements(tenantId: string): Promise<Announcement[]> {
  const { data, error } = await db()
    .from('announcements')
    .select('id, title, body, severity, target, requires_ack, ack_due_on, published_at, archived_at')
    .eq('tenant_id', tenantId)
    .order('published_at', { ascending: false })
    .limit(100)
  fail(error)
  return data as Announcement[]
}

export async function myAcknowledgedIds(userId: string): Promise<Set<string>> {
  const { data, error } = await db().from('announcement_acks').select('announcement_id').eq('user_id', userId)
  fail(error)
  return new Set((data as Array<{ announcement_id: string }>).map((r) => r.announcement_id))
}

export async function announcementAckRows(tenantId: string): Promise<AckRow[]> {
  const { data, error } = await db().rpc('announcement_ack_rows', { p_tenant: tenantId })
  fail(error)
  return (data ?? []) as AckRow[]
}

export async function publishAnnouncement(input: {
  tenantId: string
  title: string
  body: string
  severity: Severity
  requiresAck: boolean
  ackDueOn: string | null
  companyIds: string[]
}): Promise<void> {
  const { error } = await db().rpc('publish_announcement', {
    p_tenant: input.tenantId,
    p_title: input.title,
    p_body: input.body,
    p_severity: input.severity,
    p_requires_ack: input.requiresAck,
    p_ack_due: input.ackDueOn,
    p_companies: input.companyIds.length > 0 ? input.companyIds : null,
  })
  fail(error)
}

export async function acknowledgeAnnouncement(id: string): Promise<void> {
  const { error } = await db().rpc('acknowledge_announcement', { p_announcement: id })
  fail(error)
}

export async function archiveAnnouncement(id: string): Promise<void> {
  const { error } = await db().rpc('archive_announcement', { p_announcement: id })
  fail(error)
}

export async function listNotifications(): Promise<AppNotification[]> {
  const { data, error } = await db()
    .from('notifications')
    .select('id, kind, title, body, target, read_at, created_at')
    .order('created_at', { ascending: false })
    .limit(30)
  fail(error)
  return data as AppNotification[]
}

export async function markNotificationsRead(ids: string[]): Promise<void> {
  if (ids.length === 0) return
  const { error } = await db().from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids)
  fail(error)
}

export async function getEmailEnabled(userId: string): Promise<boolean> {
  const { data, error } = await db().from('notification_preferences').select('email_enabled').eq('user_id', userId).maybeSingle()
  fail(error)
  return (data as { email_enabled: boolean } | null)?.email_enabled ?? true
}

export async function setEmailEnabled(userId: string, enabled: boolean): Promise<void> {
  const { error } = await db().from('notification_preferences').upsert({ user_id: userId, email_enabled: enabled, updated_at: new Date().toISOString() })
  fail(error)
}

/** Pide al servidor enviar el correo de una invitación recién creada. Falla en silencio: el enlace siempre se muestra. */
export async function sendInvitationEmail(token: string): Promise<boolean> {
  try {
    const { data } = await db().auth.getSession()
    const jwt = data.session?.access_token
    if (!jwt) return false
    const res = await fetch('/api/send-invitation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ token }),
    })
    if (!res.ok) return false
    return ((await res.json()) as { sent?: boolean }).sent === true
  } catch {
    return false
  }
}

// ---------- Facturación ----------

export async function billingOverview(tenantId: string): Promise<BillingOverview | null> {
  const { data, error } = await db().rpc('billing_overview', { p_tenant: tenantId })
  fail(error)
  return ((data as BillingOverview[] | null) ?? [])[0] ?? null
}

export async function listPlans(): Promise<PlanInfo[]> {
  const { data, error } = await db().from('plans').select('code, name, max_externals, purchasable, audience, max_clients').order('sort_order')
  fail(error)
  return (data as PlanInfo[]).filter((p) => p.audience !== 'contractor')
}

export async function listContractorPlans(): Promise<PlanInfo[]> {
  const { data, error } = await db()
    .from('plans')
    .select('code, name, max_externals, purchasable, audience, max_clients')
    .eq('audience', 'contractor')
    .order('sort_order')
  fail(error)
  return data as PlanInfo[]
}

export async function contractorBillingOverview(contractorId: string): Promise<ContractorBillingOverview | null> {
  const { data, error } = await db().rpc('contractor_billing_overview', { p_contractor: contractorId })
  fail(error)
  return ((data as ContractorBillingOverview[] | null) ?? [])[0] ?? null
}

async function billingPost(path: string, body: Record<string, unknown>): Promise<string> {
  const { data } = await db().auth.getSession()
  const jwt = data.session?.access_token
  if (!jwt) throw new Error('Sesión expirada.')
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
  if (!res.ok || !json.url) throw new Error(json.error ?? 'No se pudo abrir el pago.')
  return json.url
}

export const startCheckout = (tenantId: string, planCode: string) => billingPost('/api/billing/checkout', { tenantId, planCode })
export const openPortal = (tenantId: string) => billingPost('/api/billing/portal', { tenantId })
export const startContractorCheckout = (contractorId: string, planCode: string) => billingPost('/api/billing/checkout', { contractorId, planCode })
export const openContractorPortal = (contractorId: string) => billingPost('/api/billing/portal', { contractorId })

export async function isPlatformOperator(): Promise<boolean> {
  const { data, error } = await db().rpc('is_platform_operator')
  fail(error)
  return data === true
}

export async function operatorOverview(): Promise<OperatorTenant[]> {
  const { data, error } = await db().rpc('operator_overview')
  fail(error)
  return data as OperatorTenant[]
}

export async function operatorPlans(): Promise<OperatorPlan[]> {
  const { data, error } = await db().rpc('operator_list_plans')
  fail(error)
  return data as OperatorPlan[]
}

export async function operatorUpdateSubscription(input: { tenantId: string; plan: string | null; status: string | null; trialEnds: string | null; note: string }): Promise<void> {
  const { error } = await db().rpc('operator_update_subscription', {
    p_tenant: input.tenantId,
    p_plan: input.plan,
    p_status: input.status,
    p_trial_ends: input.trialEnds,
    p_note: input.note,
  })
  fail(error)
}

export async function operatorUpdatePlan(code: string, maxExternals: number | null, priceId: string | null): Promise<void> {
  const { error } = await db().rpc('operator_update_plan', { p_code: code, p_max_externals: maxExternals, p_price_id: priceId })
  fail(error)
}

// ---------- Trabajo en campo ----------

const EVIDENCE_BUCKET = 'evidence'

async function fetchWorkRequests(tenantId: string): Promise<WorkRequest[]> {
  const { data, error } = await db()
    .from('work_requests')
    .select('id, tenant_id, external_company_id, title, description, location, priority, due_on, checklist, requires_evidence, external_ref, status, assigned_member_id, check_in_at, check_out_at, permit_kinds, offer_status, declined_reason, maintenance_kind, equipment_label, created_at, external_companies(name)')
    .eq('tenant_id', tenantId)
    .order('created_at', { ascending: false })
  fail(error)
  const rows = data as unknown as Array<Omit<WorkRequest, 'company_name' | 'assignee_name'> & { external_companies: { name: string } | null }>
  const memberIds = [...new Set(rows.map((r) => r.assigned_member_id).filter((x): x is string => !!x))]
  const names = new Map<string, string>()
  if (memberIds.length) {
    const { data: ms, error: e2 } = await db().from('external_members').select('id, user_id').in('id', memberIds)
    fail(e2)
    const profiles = await profilesById((ms ?? []).map((m) => m.user_id as string))
    for (const m of ms ?? []) names.set(m.id as string, profiles.get(m.user_id as string)?.full_name || profiles.get(m.user_id as string)?.email || '—')
  }
  return rows.map((r) => ({ ...r, company_name: r.external_companies?.name ?? '', assignee_name: r.assigned_member_id ? (names.get(r.assigned_member_id) ?? null) : null }))
}

/** Vista combinada de trabajos de todos los clientes A de un contratista. */
export async function listMultiTenantWorkRequests(tenants: Array<{ id: string; name: string }>): Promise<WorkRequest[]> {
  const unique = [...new Map(tenants.map((t) => [t.id, t])).values()]
  const lists = await Promise.all(
    unique.map(async (t) => {
      const rows = await listWorkRequests(t.id)
      return rows.map((r) => ({ ...r, tenant_id: t.id, tenant_name: t.name }))
    }),
  )
  return lists.flat().sort((a, b) => b.created_at.localeCompare(a.created_at))
}

/** Sin señal devuelve la última copia vista (solo lectura) en lugar de fallar. */
export async function listWorkRequests(tenantId: string): Promise<WorkRequest[]> {
  try {
    const rows = await fetchWorkRequests(tenantId)
    cacheSet(`work.${tenantId}`, rows)
    return rows
  } catch (e) {
    const cached = isNetworkError(e) ? cacheGet<WorkRequest[]>(`work.${tenantId}`) : null
    if (cached) return cached
    throw e
  }
}

export async function workDetail(id: string): Promise<WorkDetailData> {
  try {
    const d = await fetchWorkDetail(id)
    cacheSet(`work.detail.${id}`, d)
    return d
  } catch (e) {
    const cached = isNetworkError(e) ? cacheGet<WorkDetailData>(`work.detail.${id}`) : null
    if (cached) return cached
    throw e
  }
}

async function fetchWorkDetail(id: string): Promise<WorkDetailData> {
  const [ev, evi, rep] = await Promise.all([
    db().from('work_events').select('id, kind, lat, lng, note, created_at').eq('request_id', id).order('created_at'),
    db().from('work_evidence').select('id, file_path, file_name, mime_type, caption').eq('request_id', id).order('created_at'),
    db().from('work_reports').select('id, attempt, summary, checklist, signer_name, signature_png, submitted_at, decision, review_note').eq('request_id', id).order('attempt'),
  ])
  fail(ev.error)
  fail(evi.error)
  fail(rep.error)
  return { events: ev.data as WorkDetailData['events'], evidence: evi.data as WorkDetailData['evidence'], reports: rep.data as WorkDetailData['reports'] }
}

/** Comentario en el historial del trabajo; si el trabajo está ligado a una OT de QSS, también se envía a QSS. */
export async function addWorkComment(requestId: string, body: string): Promise<void> {
  const { error } = await db().rpc('add_work_comment', { p_request: requestId, p_body: body })
  fail(error)
}

export async function createWorkRequest(input: {
  companyId: string; title: string; description: string; location: string; priority: WorkPriority; dueOn: string | null; checklist: string[]; ref: string
  maintenanceKind?: MaintenanceKind; equipmentLabel?: string; offerPending?: boolean
}): Promise<string> {
  const { data, error } = await db().rpc('create_work_request', {
    p_company: input.companyId, p_title: input.title, p_description: input.description, p_location: input.location,
    p_priority: input.priority, p_due_on: input.dueOn, p_checklist: input.checklist, p_ref: input.ref,
  })
  fail(error)
  const id = data as string
  if ((input.maintenanceKind && input.maintenanceKind !== 'general') || input.equipmentLabel?.trim() || input.offerPending) {
    await setWorkMaintenanceMeta(id, input.maintenanceKind ?? 'general', input.equipmentLabel ?? '', Boolean(input.offerPending))
  }
  return id
}

export async function setWorkMaintenanceMeta(requestId: string, kind: MaintenanceKind, equipment: string, offerPending = false): Promise<void> {
  const { error } = await db().rpc('set_work_maintenance_meta', {
    p_request: requestId, p_kind: kind, p_equipment: equipment, p_offer_pending: offerPending,
  })
  fail(error)
}

export async function acceptWorkOffer(requestId: string): Promise<void> {
  const { error } = await db().rpc('accept_work_offer', { p_request: requestId })
  fail(error)
}

export async function declineWorkOffer(requestId: string, reason: string): Promise<void> {
  const { error } = await db().rpc('decline_work_offer', { p_request: requestId, p_reason: reason })
  fail(error)
}

export async function workAssignees(companyId: string): Promise<Assignee[]> {
  const { data, error } = await db().rpc('work_assignees', { p_company: companyId })
  fail(error)
  return data as Assignee[]
}

export async function assignWork(id: string, memberId: string): Promise<void> {
  const { error } = await db().rpc('assign_work_request', { p_request: id, p_member: memberId })
  fail(error)
}

export type GeoPoint = { lat: number; lng: number } | null

/** Ubicación opcional: si la persona no da permiso, el registro se hace igual, sin coordenadas. */
export function currentPosition(timeoutMs = 8000): Promise<GeoPoint> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => resolve(null),
      { timeout: timeoutMs, maximumAge: 60000 },
    )
  })
}

export async function workCheckIn(id: string, pos: GeoPoint, at?: string): Promise<void> {
  const { error } = await db().rpc('work_check_in', { p_request: id, p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null, p_at: at ?? null })
  fail(error)
}

export async function workCheckOut(id: string, pos: GeoPoint, at?: string): Promise<void> {
  const { error } = await db().rpc('work_check_out', { p_request: id, p_lat: pos?.lat ?? null, p_lng: pos?.lng ?? null, p_at: at ?? null })
  fail(error)
}

/** Sube el archivo y lo registra. Se puede repetir con la misma ruta: si ya estaba subido, solo se registra. */
export async function sendEvidence(input: { requestId: string; path: string; name: string; mime: string; size: number; caption: string; body: Blob }): Promise<void> {
  const up = await db().storage.from(EVIDENCE_BUCKET).upload(input.path, input.body, { contentType: input.mime, upsert: false })
  // Si falla por duplicado (un intento anterior sí subió), el registro decide: verifica que el archivo exista.
  if (up.error && (isNetworkError(up.error) || !/already exists|duplicate|409/i.test(up.error.message))) {
    throw new Error(up.error.message)
  }
  const { error } = await db().rpc('work_add_evidence', {
    p_request: input.requestId, p_path: input.path, p_name: input.name, p_mime: input.mime, p_size: input.size, p_caption: input.caption,
  })
  if (error) {
    if (!up.error) await db().storage.from(EVIDENCE_BUCKET).remove([input.path])
    fail(error)
  }
}

export async function uploadEvidence(input: { tenantId: string; companyId: string; requestId: string; file: File; caption: string }): Promise<void> {
  const check = await validateFile(input.file)
  if (!check.ok) throw new Error(check.error)
  const path = buildStoragePath(input.tenantId, input.companyId, input.file.name, crypto.randomUUID())
  await sendEvidence({ requestId: input.requestId, path, name: input.file.name, mime: check.mime, size: input.file.size, caption: input.caption, body: input.file })
}

export async function evidenceUrl(path: string): Promise<string> {
  const { data, error } = await db().storage.from(EVIDENCE_BUCKET).createSignedUrl(path, 60)
  if (error || !data) throw new Error('No se pudo abrir el archivo.')
  return data.signedUrl
}

export async function submitWorkReport(input: { requestId: string; summary: string; checklist: boolean[]; signer: string; signature: string; clientId: string }): Promise<void> {
  const { error } = await db().rpc('submit_work_report', {
    p_request: input.requestId, p_summary: input.summary, p_checklist: input.checklist.map((done) => ({ done })),
    p_signer: input.signer, p_signature: input.signature, p_client_id: input.clientId,
  })
  fail(error)
}

export async function reviewWork(id: string, decision: 'approved' | 'rejected', note: string): Promise<void> {
  const { error } = await db().rpc('review_work_request', { p_request: id, p_decision: decision, p_note: note })
  fail(error)
}

export async function cancelWork(id: string, note: string): Promise<void> {
  const { error } = await db().rpc('cancel_work_request', { p_request: id, p_note: note })
  fail(error)
}

// ---------- Integración con QSS ----------

export async function qssConnection(tenantId: string): Promise<QssConnection | null> {
  const { data, error } = await db()
    .from('qss_connections')
    .select('id, base_url, writeback, status, last_event_at, last_poll_at, last_error')
    .eq('tenant_id', tenantId)
    .maybeSingle()
  fail(error)
  return data as QssConnection | null
}

export async function listQssOrders(tenantId: string): Promise<QssOrder[]> {
  const { data, error } = await db()
    .from('qss_orders')
    .select('id, qss_order_id, folio, title, order_type, priority, equipment_code, equipment_name, state, work_request_id, first_seen_at')
    .eq('tenant_id', tenantId)
    .order('first_seen_at', { ascending: false })
    .limit(200)
  fail(error)
  return data as QssOrder[]
}

export async function qssOutbox(tenantId: string): Promise<QssOutboxItem[]> {
  const { data, error } = await db().from('qss_outbox').select('id, action, state, attempts, last_error').eq('tenant_id', tenantId).neq('state', 'sent')
  fail(error)
  return data as QssOutboxItem[]
}

export async function qssRetryFailed(tenantId: string): Promise<number> {
  const { data, error } = await db().rpc('qss_outbox_retry', { p_tenant: tenantId })
  fail(error)
  return Number(data ?? 0)
}

export async function offerQssOrder(orderId: string, companyId: string): Promise<void> {
  const { error } = await db().rpc('offer_qss_order', { p_order: orderId, p_company: companyId })
  fail(error)
}

async function qssPost(path: string, method: 'POST' | 'DELETE', body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data } = await db().auth.getSession()
  const jwt = data.session?.access_token
  if (!jwt) throw new Error('Sesión expirada.')
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(typeof json.error === 'string' ? json.error : 'No se pudo completar la operación.')
  return json
}

export async function qssConnect(input: { tenantId: string; baseUrl: string; apiKey: string; webhookSecret: string; writeback: boolean }): Promise<string> {
  return (await qssPost('/api/qss/connect', 'POST', input)).webhookUrl as string
}
export const qssDisconnect = (tenantId: string) => qssPost('/api/qss/connect', 'DELETE', { tenantId }).then(() => undefined)
export const qssSyncNow = (tenantId: string) => qssPost('/api/qss/sync', 'POST', { tenantId }).then(() => undefined)

// ---------- Notificaciones push ----------

export async function registerPushSubscription(sub: { endpoint: string; p256dh: string; auth: string }): Promise<void> {
  const { error } = await db().rpc('register_push_subscription', { p_endpoint: sub.endpoint, p_p256dh: sub.p256dh, p_auth: sub.auth })
  fail(error)
}

export async function removePushSubscription(endpoint: string): Promise<void> {
  const { error } = await db().rpc('remove_push_subscription', { p_endpoint: endpoint })
  fail(error)
}

export async function myPushEndpoints(): Promise<string[]> {
  const { data, error } = await db().rpc('my_push_endpoints')
  fail(error)
  return (data as Array<{ endpoint: string }>).map((r) => r.endpoint)
}

/** Descarga de datos personales (derecho de acceso): todo lo que el servidor guarda sobre quien llama. */
export async function exportMyData(): Promise<Record<string, unknown>> {
  const { data, error } = await db().rpc('export_my_data')
  fail(error)
  return data as Record<string, unknown>
}

// ---------------------------------------------------------------------------
// Seguridad e inducciones
// ---------------------------------------------------------------------------
export async function listSafetyCourses(tenantId: string): Promise<SafetyCourse[]> {
  const { data, error } = await db()
    .from('safety_courses')
    .select('id, title, description, material, validity_months, pass_score, required, active')
    .eq('tenant_id', tenantId)
    .order('required', { ascending: false })
    .order('title')
  fail(error)
  return data as SafetyCourse[]
}

export async function listCourseMaterial(courseId: string): Promise<string> {
  const { data, error } = await db().from('safety_courses').select('material').eq('id', courseId).maybeSingle()
  fail(error)
  return (data as { material: string } | null)?.material ?? ''
}

export async function courseQuestionsStaff(courseId: string): Promise<CourseQuestionInput[]> {
  const { data, error } = await db().rpc('course_questions_staff', { p_course: courseId })
  fail(error)
  return (data as Array<{ question: string; options: string[]; correct_index: number }>).map((r) => ({ question: r.question, options: r.options, correct: r.correct_index }))
}

export async function saveSafetyCourse(tenantId: string, id: string | null, c: Omit<SafetyCourse, 'id'>, questions: CourseQuestionInput[]): Promise<string> {
  const { data, error } = await db().rpc('save_safety_course', {
    p_tenant: tenantId, p_id: id, p_title: c.title, p_description: c.description, p_material: c.material,
    p_validity_months: c.validity_months, p_pass_score: c.pass_score, p_required: c.required, p_active: c.active, p_questions: questions,
  })
  fail(error)
  return data as string
}

export async function recordCourseCompletion(courseId: string, memberId: string, date: string, note: string): Promise<void> {
  const { error } = await db().rpc('record_course_completion', { p_course: courseId, p_member: memberId, p_date: date || null, p_note: note })
  fail(error)
}

export async function safetyOverview(tenantId: string): Promise<SafetyOverviewRow[]> {
  const { data, error } = await db().rpc('safety_overview', { p_tenant: tenantId })
  fail(error)
  return data as SafetyOverviewRow[]
}

export async function mySafetyStatus(tenantId: string): Promise<MyCourse[]> {
  const { data, error } = await db().rpc('my_safety_status', { p_tenant: tenantId })
  fail(error)
  return data as MyCourse[]
}

export async function courseQuestionsToTake(courseId: string): Promise<Array<{ pos: number; question: string; options: string[] }>> {
  const { data, error } = await db().rpc('course_questions_to_take', { p_course: courseId })
  fail(error)
  return data as Array<{ pos: number; question: string; options: string[] }>
}

export async function submitCourseAttempt(courseId: string, answers: number[]): Promise<{ passed: boolean; score: number | null; expires_at: string | null }> {
  const { data, error } = await db().rpc('submit_course_attempt', { p_course: courseId, p_answers: answers })
  fail(error)
  return data as { passed: boolean; score: number | null; expires_at: string | null }
}

export async function setWorkPermitKinds(workId: string, kinds: PermitKind[]): Promise<void> {
  const { error } = await db().rpc('set_work_permit_kinds', { p_request: workId, p_kinds: kinds })
  fail(error)
}

export async function listWorkPermits(workId: string): Promise<WorkPermit[]> {
  const { data, error } = await db()
    .from('work_permits')
    .select('id, request_id, kind, hazards, measures, status, requested_at, review_note, valid_from, valid_until')
    .eq('request_id', workId)
    .order('requested_at', { ascending: false })
  fail(error)
  return data as WorkPermit[]
}

export async function listPendingPermits(tenantId: string): Promise<PendingPermit[]> {
  const { data, error } = await db()
    .from('work_permits')
    .select('id, request_id, kind, hazards, measures, status, requested_at, review_note, valid_from, valid_until, work_requests(title)')
    .eq('tenant_id', tenantId)
    .eq('status', 'requested')
    .order('requested_at')
  fail(error)
  return (data as unknown as Array<WorkPermit & { work_requests: { title: string } | null }>).map(({ work_requests, ...p }) => ({ ...p, work_title: work_requests?.title ?? '—' }))
}

export async function requestWorkPermit(workId: string, kind: PermitKind, hazards: string, measures: string): Promise<void> {
  const { error } = await db().rpc('request_work_permit', { p_request: workId, p_kind: kind, p_hazards: hazards, p_measures: measures })
  fail(error)
}

export async function reviewWorkPermit(permitId: string, approve: boolean, note: string, hours: number): Promise<void> {
  const { error } = await db().rpc('review_work_permit', { p_permit: permitId, p_approve: approve, p_note: note, p_hours: hours })
  fail(error)
}

export async function closeWorkPermit(permitId: string): Promise<void> {
  const { error } = await db().rpc('close_work_permit', { p_permit: permitId })
  fail(error)
}

export async function myAccessPass(): Promise<string> {
  const { data, error } = await db().rpc('my_access_pass')
  fail(error)
  return data as string
}

export async function rotateMyAccessPass(): Promise<string> {
  const { data, error } = await db().rpc('rotate_my_access_pass')
  fail(error)
  return data as string
}

export async function verifyAccessPass(tenantId: string, code: string, action: 'check' | 'entry' | 'exit'): Promise<AccessCheck> {
  const { data, error } = await db().rpc('verify_access_pass', { p_tenant: tenantId, p_code: code, p_action: action })
  fail(error)
  return data as AccessCheck
}

export async function listAccessEvents(tenantId: string): Promise<AccessEvent[]> {
  const { data, error } = await db().rpc('list_access_events', { p_tenant: tenantId, p_limit: 50 })
  fail(error)
  return data as AccessEvent[]
}

// ---------- Mi perfil ----------

export interface MyProfile {
  id: string
  email: string
  fullName: string
  phone: string
  jobTitle: string
  emergencyName: string
  emergencyPhone: string
  avatarPath: string
  skills: string[]
  yearsExperience: number | null
}
export type ProfileFields = Pick<MyProfile, 'fullName' | 'phone' | 'jobTitle' | 'emergencyName' | 'emergencyPhone' | 'skills' | 'yearsExperience'>
export const MAX_SKILLS = 10
export const MAX_SKILL_LENGTH = 40

const AVATARS_BUCKET = 'avatars'
export const AVATAR_MAX_BYTES = 2 * 1024 * 1024
const AVATAR_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

export async function getMyProfile(): Promise<MyProfile> {
  const { data, error } = await db().rpc('my_profile')
  fail(error)
  const r = data as Record<string, any> | null
  if (!r) throw new Error('No se encontró tu perfil.')
  return {
    skills: Array.isArray(r.skills) ? (r.skills as string[]) : [],
    yearsExperience: typeof r.years_experience === 'number' ? r.years_experience : null,
    id: r.id, email: r.email ?? '', fullName: r.full_name ?? '', phone: r.phone ?? '', jobTitle: r.job_title ?? '',
    emergencyName: r.emergency_name ?? '', emergencyPhone: r.emergency_phone ?? '', avatarPath: r.avatar_path ?? '',
  }
}

const PHONE_RE = /^[0-9 +().-]{0,40}$/

/** Valida en el cliente (mensajes claros); el servidor vuelve a validar todo. */
export function checkProfileFields(f: ProfileFields): string | null {
  const name = f.fullName.trim()
  if (name.length < 2 || name.length > 120) return 'El nombre debe tener entre 2 y 120 caracteres.'
  if (f.jobTitle.trim().length > 80) return 'El puesto admite hasta 80 caracteres.'
  if (!PHONE_RE.test(f.phone.trim())) return 'El teléfono solo admite números, espacios y + ( ) . -'
  if (!PHONE_RE.test(f.emergencyPhone.trim())) return 'El teléfono de emergencia solo admite números, espacios y + ( ) . -'
  if (f.emergencyName.trim().length > 120) return 'El nombre del contacto de emergencia admite hasta 120 caracteres.'
  const skills = f.skills.map((x) => x.trim()).filter(Boolean)
  if (skills.length > MAX_SKILLS) return `Máximo ${MAX_SKILLS} especialidades.`
  if (skills.some((x) => x.length > MAX_SKILL_LENGTH)) return `Cada especialidad admite hasta ${MAX_SKILL_LENGTH} caracteres.`
  if (f.yearsExperience !== null && (!Number.isInteger(f.yearsExperience) || f.yearsExperience < 0 || f.yearsExperience > 60)) return 'Los años de experiencia van de 0 a 60.'
  return null
}

export async function updateMyProfile(f: ProfileFields): Promise<void> {
  const problem = checkProfileFields(f)
  if (problem) throw new Error(problem)
  const { error } = await db().rpc('update_my_profile', {
    p_full_name: f.fullName, p_phone: f.phone, p_job_title: f.jobTitle,
    p_emergency_name: f.emergencyName, p_emergency_phone: f.emergencyPhone,
    p_skills: f.skills.map((x) => x.trim()).filter(Boolean), p_years: f.yearsExperience,
  })
  fail(error)
}

export function checkAvatarFile(file: { type: string; size: number }): string | null {
  if (!AVATAR_TYPES[file.type]) return 'La foto debe ser JPG, PNG o WebP.'
  if (file.size <= 0) return 'El archivo está vacío.'
  if (file.size > AVATAR_MAX_BYTES) return 'La foto no puede pesar más de 2 MB.'
  return null
}

/** Sube la foto (archivo nuevo en tu carpeta), la activa y borra la anterior. Devuelve la ruta nueva. */
export async function uploadAvatar(file: File): Promise<string> {
  const problem = checkAvatarFile(file)
  if (problem) throw new Error(problem)
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const realMime = sniffAvatarMime(head)
  if (!realMime) throw new Error('Solo se aceptan imágenes JPG, PNG o WebP válidas.')
  const { data: u, error: ue } = await db().auth.getUser()
  fail(ue)
  if (!u.user) throw new Error('No hay sesión.')
  const path = `${u.user.id}/${crypto.randomUUID()}.${AVATAR_TYPES[realMime]}`
  const up = await db().storage.from(AVATARS_BUCKET).upload(path, file, { contentType: realMime, upsert: false })
  if (up.error) throw new Error('No se pudo subir la foto.')
  const { data, error } = await db().rpc('set_my_avatar', { p_path: path })
  if (error) {
    await db().storage.from(AVATARS_BUCKET).remove([path])
    if (error.code === 'PT403' || error.hint === 'mfa_required' || /verificación en dos pasos/i.test(error.message)) fail(error)
    throw new Error('No se pudo guardar la foto.')
  }
  const old = data as string
  if (old) await db().storage.from(AVATARS_BUCKET).remove([old]) // si falla, solo queda un archivo huérfano propio
  return path
}

export async function removeAvatar(): Promise<void> {
  const { data, error } = await db().rpc('set_my_avatar', { p_path: '' })
  fail(error)
  const old = data as string
  if (old) await db().storage.from(AVATARS_BUCKET).remove([old])
}

export async function avatarUrl(path: string): Promise<string | null> {
  if (!path) return null
  const { data, error } = await db().storage.from(AVATARS_BUCKET).createSignedUrl(path, 300)
  return error ? null : data.signedUrl
}

// ---------- Seguridad de la cuenta ----------

export { PASSWORD_MIN, checkNewPassword }

export async function changePassword(password: string, confirm: string): Promise<void> {
  const problem = checkNewPassword(password, confirm)
  if (problem) throw new Error(problem)
  const { error } = await db().auth.updateUser({ password })
  if (error) {
    // No se devuelve el texto técnico: se explica lo que puede hacer la persona.
    if (/same|different/i.test(error.message)) throw new Error('La nueva contraseña debe ser distinta de la actual.')
    if (/reauth|recent|session/i.test(error.message)) throw new Error('Por seguridad, cierra sesión, vuelve a entrar y reintenta.')
    throw new Error('No se pudo cambiar la contraseña. Intenta de nuevo.')
  }
}

/** Cierra las demás sesiones de la cuenta y conserva esta (después de restablecer la contraseña). */
export async function signOutOthers(): Promise<void> {
  const { error } = await db().auth.signOut({ scope: 'others' })
  if (error) throw new Error('No se pudieron cerrar las otras sesiones.')
}

/** Invalida la sesión en todos los dispositivos (también esta). */
export async function signOutEverywhere(): Promise<void> {
  cacheSetScope(null)
  cacheClear()
  const { error } = await db().auth.signOut({ scope: 'global' })
  if (error) throw new Error('No se pudieron cerrar las sesiones. Intenta de nuevo.')
}

export async function requestAccountDeletion(reason: string): Promise<void> {
  if (reason.trim().length > 500) throw new Error('El motivo admite hasta 500 caracteres.')
  const { error } = await db().rpc('request_account_deletion', { p_reason: reason })
  fail(error)
}
export async function cancelAccountDeletion(): Promise<void> {
  const { error } = await db().rpc('cancel_account_deletion')
  fail(error)
}
/** Fecha de la solicitud pendiente, o null si no hay. */
export async function myDeletionRequest(): Promise<string | null> {
  const { data, error } = await db().rpc('my_deletion_request')
  fail(error)
  return (data as string | null) ?? null
}
export interface DeletionRequest { id: string; email: string; reason: string; requested_at: string }
export async function operatorDeletionRequests(): Promise<DeletionRequest[]> {
  const { data, error } = await db().rpc('operator_list_deletion_requests')
  fail(error)
  return (data ?? []) as DeletionRequest[]
}

// ---------- Preferencias de aviso ----------

export const NOTIFICATION_KINDS = [
  { value: 'message', label: 'Mensajes' },
  { value: 'announcement', label: 'Comunicados' },
  { value: 'document_review', label: 'Revisión de documentos' },
  { value: 'document_alert', label: 'Documentos por vencer' },
  { value: 'work', label: 'Trabajos' },
] as const
export interface NotificationPrefs { emailEnabled: boolean; pushEnabled: boolean; mutedKinds: string[] }

export async function getNotificationPrefs(userId: string): Promise<NotificationPrefs> {
  const { data, error } = await db().from('notification_preferences').select('email_enabled, push_enabled, muted_kinds').eq('user_id', userId).maybeSingle()
  fail(error)
  const r = data as { email_enabled: boolean; push_enabled: boolean; muted_kinds: string[] } | null
  return { emailEnabled: r?.email_enabled ?? true, pushEnabled: r?.push_enabled ?? true, mutedKinds: r?.muted_kinds ?? [] }
}

export async function setNotificationPrefs(userId: string, p: NotificationPrefs): Promise<void> {
  const known = new Set<string>(NOTIFICATION_KINDS.map((k) => k.value))
  const { error } = await db().from('notification_preferences').upsert({
    user_id: userId, email_enabled: p.emailEnabled, push_enabled: p.pushEnabled,
    muted_kinds: p.mutedKinds.filter((k) => known.has(k)), updated_at: new Date().toISOString(),
  })
  fail(error)
}

// ---------- Ficha del técnico ----------

export interface TechnicianCardData {
  member: { id: string; role: ExtRole; status: 'active' | 'disabled'; company_id: string; company_name: string }
  profile: { full_name: string; email: string; phone: string; job_title: string; avatar_path: string; skills: string[]; years_experience: number | null } | null
  apt: boolean | null
  documents: Array<{ type_name: string; state: string; expires_on: string | null }>
  courses: Array<{ title: string; required: boolean; state: string; expires_at: string | null }>
}
export async function technicianCard(tenantId: string, memberId: string): Promise<TechnicianCardData> {
  const { data, error } = await db().rpc('technician_card', { p_tenant: tenantId, p_member: memberId })
  fail(error)
  if (!data) throw new Error('No se encontró la ficha.')
  return data as TechnicianCardData
}

// ---------- Evaluación de proveedores ----------

export interface RatingInput { quality: number; punctuality: number; safety: number; comment: string }
export interface UnratedWork { request_id: string; title: string; company_id: string; company_name: string; completed_at: string | null }
export interface RatingSummaryRow { company_id: string; company_name: string; ratings: number; quality: number; punctuality: number; safety: number; overall: number }
export interface WorkRating { id: string; request_id: string; title: string; company_id: string; company_name: string; quality: number; punctuality: number; safety: number; comment: string; created_at: string }

export function checkRating(r: RatingInput): string | null {
  for (const v of [r.quality, r.punctuality, r.safety]) {
    if (!Number.isInteger(v) || v < 1 || v > 5) return 'Las calificaciones van de 1 a 5.'
  }
  if (r.comment.trim().length > 1000) return 'El comentario admite hasta 1000 caracteres.'
  return null
}
export async function rateWork(requestId: string, r: RatingInput): Promise<void> {
  const problem = checkRating(r)
  if (problem) throw new Error(problem)
  const { error } = await db().rpc('rate_work', { p_request: requestId, p_quality: r.quality, p_punctuality: r.punctuality, p_safety: r.safety, p_comment: r.comment })
  fail(error)
}
export async function unratedWork(tenantId: string): Promise<UnratedWork[]> {
  const { data, error } = await db().rpc('unrated_work', { p_tenant: tenantId })
  fail(error)
  return (data ?? []) as UnratedWork[]
}
export async function ratingSummary(tenantId: string): Promise<RatingSummaryRow[]> {
  const { data, error } = await db().rpc('rating_summary', { p_tenant: tenantId })
  fail(error)
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    company_id: r.company_id as string, company_name: r.company_name as string, ratings: Number(r.ratings),
    quality: Number(r.quality), punctuality: Number(r.punctuality), safety: Number(r.safety), overall: Number(r.overall),
  }))
}
export async function listWorkRatings(tenantId: string, companyId?: string): Promise<WorkRating[]> {
  const { data, error } = await db().rpc('list_work_ratings', { p_tenant: tenantId, p_company: companyId ?? null })
  fail(error)
  return (data ?? []) as WorkRating[]
}

// ---- Incidentes y accidentes ----
export const INCIDENT_KINDS = { injury: 'Lesión', near_miss: 'Casi accidente', property_damage: 'Daño a la propiedad', environmental: 'Ambiental', other: 'Otro' } as const
export const INCIDENT_SEVERITIES = { low: 'Baja', medium: 'Media', high: 'Alta', critical: 'Crítica' } as const
export const INCIDENT_STATUSES = { open: 'Abierto', investigating: 'En investigación', closed: 'Cerrado' } as const
export type IncidentKind = keyof typeof INCIDENT_KINDS
export type IncidentSeverity = keyof typeof INCIDENT_SEVERITIES
export type IncidentStatus = keyof typeof INCIDENT_STATUSES
export interface IncidentInput { kind: IncidentKind; severity: IncidentSeverity; title: string; description: string; location: string; occurredAt: string; companyId?: string | null; workId?: string | null }
export interface IncidentRow { id: string; title: string; kind: IncidentKind; severity: IncidentSeverity; status: IncidentStatus; location: string; occurred_at: string; company_id: string | null; company_name: string | null; reporter: string; created_at: string }
export interface IncidentDetail {
  id: string; title: string; kind: IncidentKind; severity: IncidentSeverity; status: IncidentStatus; description: string; location: string
  occurred_at: string; closed_at: string | null; company_name: string | null; work_title: string | null; reporter: string | null
  updates: Array<{ kind: 'note' | 'status'; body: string; created_at: string; author: string | null }>
}

export function checkIncident(i: IncidentInput): string | null {
  const title = i.title.trim()
  if (title.length < 3 || title.length > 160) return 'El título debe tener entre 3 y 160 caracteres.'
  if (!i.occurredAt || Number.isNaN(new Date(i.occurredAt).getTime())) return 'Indica cuándo ocurrió.'
  if (new Date(i.occurredAt).getTime() > Date.now() + 3_600_000) return 'La fecha del incidente no puede ser futura.'
  if (i.description.length > 4000) return 'La descripción admite hasta 4000 caracteres.'
  if (i.location.length > 200) return 'El lugar admite hasta 200 caracteres.'
  return null
}
export async function reportIncident(tenantId: string, i: IncidentInput): Promise<string> {
  const problem = checkIncident(i)
  if (problem) throw new Error(problem)
  const { data, error } = await db().rpc('report_incident', {
    p_tenant: tenantId, p_company: i.companyId ?? null, p_work: i.workId ?? null, p_kind: i.kind, p_severity: i.severity,
    p_title: i.title, p_description: i.description, p_location: i.location, p_occurred_at: new Date(i.occurredAt).toISOString(),
  })
  fail(error)
  return data as string
}
export async function listIncidents(tenantId: string, status?: IncidentStatus): Promise<IncidentRow[]> {
  const { data, error } = await db().rpc('list_incidents', { p_tenant: tenantId, p_status: status ?? null })
  fail(error)
  return (data ?? []) as IncidentRow[]
}
export async function incidentDetail(id: string): Promise<IncidentDetail> {
  const { data, error } = await db().rpc('incident_detail', { p_incident: id })
  fail(error)
  return data as IncidentDetail
}
export async function addIncidentUpdate(id: string, body: string): Promise<void> {
  if (!body.trim()) throw new Error('Escribe la nota.')
  const { error } = await db().rpc('add_incident_update', { p_incident: id, p_body: body })
  fail(error)
}
export async function setIncidentStatus(id: string, status: IncidentStatus, note: string): Promise<void> {
  if (status === 'closed' && note.trim().length < 3) throw new Error('Para cerrar escribe cómo se resolvió.')
  const { error } = await db().rpc('set_incident_status', { p_incident: id, p_status: status, p_note: note })
  fail(error)
}

// ---- Contratos y órdenes de compra ----
export interface ContractInput { companyId: string; number: string; title: string; start: string; end: string; amount: string; currency: string; notes: string }
export interface ContractRow {
  id: string; company_id: string; company_name: string; number: string; title: string; start_date: string; end_date: string
  amount: number | null; currency: string; notes: string; status: 'active' | 'terminated'; days_left: number; orders: number; ordered_total: number
}
export interface PurchaseOrderInput { companyId: string; contractId: string; number: string; description: string; amount: string; currency: string }
export interface PurchaseOrderRow {
  id: string; company_id: string; company_name: string; contract_id: string | null; contract_title: string | null; number: string
  description: string; amount: number; currency: string; issued_on: string; status: 'open' | 'fulfilled' | 'cancelled'
}
export const PO_STATUS_LABEL = { open: 'Abierta', fulfilled: 'Cumplida', cancelled: 'Cancelada' } as const

/** Convierte el texto de un monto a número; vacío => null. Lanza si no es un monto válido. */
export function parseAmount(text: string): number | null {
  const t = text.trim().replace(/,/g, '')
  if (t === '') return null
  if (!/^\d+(\.\d{1,2})?$/.test(t)) throw new Error('El monto debe ser un número positivo con hasta 2 decimales.')
  return Number(t)
}
export function checkContract(c: ContractInput): string | null {
  const title = c.title.trim()
  if (title.length < 3 || title.length > 160) return 'El título debe tener entre 3 y 160 caracteres.'
  if (!c.companyId) return 'Elige el proveedor.'
  if (!c.start || !c.end) return 'Indica el inicio y el fin de la vigencia.'
  if (c.end < c.start) return 'El fin de la vigencia no puede ser anterior al inicio.'
  if (!/^[A-Za-z]{3}$/.test(c.currency)) return 'La moneda debe tener 3 letras (por ejemplo MXN).'
  try { parseAmount(c.amount) } catch (e) { return (e as Error).message }
  return null
}
export async function createContract(tenantId: string, c: ContractInput): Promise<string> {
  const problem = checkContract(c)
  if (problem) throw new Error(problem)
  const { data, error } = await db().rpc('create_contract', {
    p_tenant: tenantId, p_company: c.companyId, p_number: c.number, p_title: c.title, p_start: c.start, p_end: c.end,
    p_amount: parseAmount(c.amount), p_currency: c.currency.toUpperCase(), p_notes: c.notes,
  })
  fail(error)
  return data as string
}
/** Renovar = mover la fecha de fin. */
export async function renewContract(c: ContractRow, newEnd: string): Promise<void> {
  if (!newEnd || newEnd < c.start_date) throw new Error('La nueva fecha de fin no puede ser anterior al inicio.')
  const { error } = await db().rpc('update_contract', {
    p_contract: c.id, p_number: c.number, p_title: c.title, p_start: c.start_date, p_end: newEnd, p_amount: c.amount, p_notes: c.notes,
  })
  fail(error)
}
export async function setContractStatus(id: string, status: 'active' | 'terminated'): Promise<void> {
  const { error } = await db().rpc('set_contract_status', { p_contract: id, p_status: status })
  fail(error)
}
export async function listContracts(tenantId: string): Promise<ContractRow[]> {
  const { data, error } = await db().rpc('list_contracts', { p_tenant: tenantId })
  fail(error)
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({
    ...(r as unknown as ContractRow), amount: r.amount === null ? null : Number(r.amount), ordered_total: Number(r.ordered_total),
  }))
}
export async function createPurchaseOrder(tenantId: string, o: PurchaseOrderInput): Promise<string> {
  if (!o.companyId) throw new Error('Elige el proveedor.')
  if (o.number.trim().length < 1 || o.number.trim().length > 60) throw new Error('El número de orden debe tener entre 1 y 60 caracteres.')
  const amount = parseAmount(o.amount)
  if (amount === null) throw new Error('Indica el monto.')
  if (!/^[A-Za-z]{3}$/.test(o.currency)) throw new Error('La moneda debe tener 3 letras (por ejemplo MXN).')
  const { data, error } = await db().rpc('create_purchase_order', {
    p_tenant: tenantId, p_company: o.companyId, p_contract: o.contractId || null, p_number: o.number, p_description: o.description,
    p_amount: amount, p_currency: o.currency.toUpperCase(), p_issued_on: null,
  })
  fail(error)
  return data as string
}
export async function setPurchaseOrderStatus(id: string, status: 'fulfilled' | 'cancelled'): Promise<void> {
  const { error } = await db().rpc('set_purchase_order_status', { p_order: id, p_status: status })
  fail(error)
}
export async function listPurchaseOrders(tenantId: string, contractId?: string): Promise<PurchaseOrderRow[]> {
  const { data, error } = await db().rpc('list_purchase_orders', { p_tenant: tenantId, p_contract: contractId ?? null })
  fail(error)
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...(r as unknown as PurchaseOrderRow), amount: Number(r.amount) }))
}

// ---- Cotizaciones y facturas ----
export const QUOTE_STATUS_LABEL = { submitted: 'Enviada', approved: 'Aprobada', rejected: 'Rechazada', withdrawn: 'Retirada' } as const
export const INVOICE_STATUS_LABEL = { submitted: 'Enviada', approved: 'Aprobada', rejected: 'Rechazada', paid: 'Pagada' } as const
export interface QuoteRow {
  id: string; company_id: string; company_name: string; work_id: string | null; work_title: string | null; title: string; description: string
  amount: number; currency: string; valid_until: string | null; status: keyof typeof QUOTE_STATUS_LABEL; decision_note: string; created_at: string
}
export interface InvoiceRow {
  id: string; company_id: string; company_name: string; po_id: string | null; po_number: string | null; quote_id: string | null; quote_title: string | null
  number: string; amount: number; currency: string; issued_on: string; due_on: string | null; notes: string
  status: keyof typeof INVOICE_STATUS_LABEL; decision_note: string; paid_at: string | null; created_at: string
}
export interface QuoteInput { title: string; description: string; amount: string; currency: string; validUntil: string }
export interface InvoiceInput { number: string; amount: string; currency: string; issuedOn: string; dueOn: string; notes: string; poId: string; quoteId: string }

/** Monto obligatorio y positivo (cotizaciones y facturas). */
function requiredAmount(text: string): number {
  const n = parseAmount(text)
  if (n === null || n <= 0) throw new Error('El monto debe ser mayor que cero.')
  return n
}
const checkCurrency = (c: string) => { if (!/^[A-Za-z]{3}$/.test(c)) throw new Error('La moneda debe tener 3 letras (por ejemplo MXN).') }

export async function submitQuote(tenantId: string, companyId: string, q: QuoteInput): Promise<string> {
  const title = q.title.trim()
  if (title.length < 3 || title.length > 160) throw new Error('El título debe tener entre 3 y 160 caracteres.')
  const amount = requiredAmount(q.amount)
  checkCurrency(q.currency)
  const { data, error } = await db().rpc('submit_quote', {
    p_tenant: tenantId, p_company: companyId, p_work: null, p_title: q.title, p_description: q.description,
    p_amount: amount, p_currency: q.currency.toUpperCase(), p_valid_until: q.validUntil || null,
  })
  fail(error)
  return data as string
}
export async function withdrawQuote(id: string): Promise<void> {
  const { error } = await db().rpc('withdraw_quote', { p_quote: id })
  fail(error)
}
export async function decideQuote(id: string, decision: 'approved' | 'rejected', note: string): Promise<void> {
  if (decision === 'rejected' && note.trim().length < 3) throw new Error('Para rechazar escribe el motivo.')
  const { error } = await db().rpc('decide_quote', { p_quote: id, p_decision: decision, p_note: note })
  fail(error)
}
export async function listQuotes(tenantId: string, status?: string): Promise<QuoteRow[]> {
  const { data, error } = await db().rpc('list_quotes', { p_tenant: tenantId, p_status: status ?? null })
  fail(error)
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...(r as unknown as QuoteRow), amount: Number(r.amount) }))
}
export async function submitInvoice(tenantId: string, companyId: string, i: InvoiceInput): Promise<string> {
  if (i.number.trim().length < 1 || i.number.trim().length > 60) throw new Error('El número de factura debe tener entre 1 y 60 caracteres.')
  const amount = requiredAmount(i.amount)
  checkCurrency(i.currency)
  if (!i.issuedOn) throw new Error('Indica la fecha de emisión.')
  if (i.dueOn && i.dueOn < i.issuedOn) throw new Error('El vencimiento no puede ser anterior a la emisión.')
  const { data, error } = await db().rpc('submit_invoice', {
    p_tenant: tenantId, p_company: companyId, p_po: i.poId || null, p_quote: i.quoteId || null, p_number: i.number, p_amount: amount,
    p_currency: i.currency.toUpperCase(), p_issued_on: i.issuedOn, p_due_on: i.dueOn || null, p_notes: i.notes,
  })
  fail(error)
  return data as string
}
export async function decideInvoice(id: string, decision: 'approved' | 'rejected', note: string): Promise<void> {
  if (decision === 'rejected' && note.trim().length < 3) throw new Error('Para rechazar escribe el motivo.')
  const { error } = await db().rpc('decide_invoice', { p_invoice: id, p_decision: decision, p_note: note })
  fail(error)
}
export async function markInvoicePaid(id: string): Promise<void> {
  const { error } = await db().rpc('mark_invoice_paid', { p_invoice: id })
  fail(error)
}
export async function listInvoices(tenantId: string, status?: string): Promise<InvoiceRow[]> {
  const { data, error } = await db().rpc('list_invoices', { p_tenant: tenantId, p_status: status ?? null })
  fail(error)
  return ((data ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...(r as unknown as InvoiceRow), amount: Number(r.amount) }))
}


// ---- Verificación en dos pasos (TOTP) ----
export interface MfaState { ok: boolean; required: boolean; enrolled: boolean; aal: string }
export interface MfaFactor { id: string; name: string }
export interface MfaEnrollment { factorId: string; qr: string; secret: string }
export interface Tenant2faStatus { required: boolean; staff_total: number; staff_enrolled: number; externals_total: number; externals_enrolled: number }

export function checkTotpCode(code: string): string | null {
  return /^\d{6}$/.test(code.trim()) ? null : 'El código tiene 6 dígitos.'
}
/** Estado de la sesión frente a la exigencia de 2FA (lo decide el servidor). */
export async function getMfaState(): Promise<MfaState> {
  const { data, error } = await db().rpc('my_mfa_state')
  fail(error)
  return data as MfaState
}
export async function listMfaFactors(): Promise<MfaFactor[]> {
  const { data, error } = await db().auth.mfa.listFactors()
  if (error) throw new Error('No se pudieron consultar tus factores.')
  return (data?.totp ?? []).map((f) => ({ id: f.id, name: f.friendly_name ?? 'Aplicación de autenticación' }))
}
/** Empieza a registrar una app de autenticación; borra intentos abandonados antes para no chocar con ellos. */
export async function startMfaEnrollment(): Promise<MfaEnrollment> {
  const list = await db().auth.mfa.listFactors()
  if (list.error) throw new Error('No se pudieron consultar tus factores.')
  for (const f of list.data?.all ?? []) if (f.factor_type === 'totp' && f.status === 'unverified') await db().auth.mfa.unenroll({ factorId: f.id })
  const { data, error } = await db().auth.mfa.enroll({ factorType: 'totp', friendlyName: `App ${new Date().toISOString().slice(0, 16).replace('T', ' ')}` })
  if (error || !data) throw new Error('No se pudo iniciar el registro. Intenta de nuevo.')
  return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret }
}
/** Confirma el registro o responde el reto de inicio de sesión con el mismo paso: reto + verificación. */
export async function verifyMfaCode(factorId: string, code: string): Promise<void> {
  const problem = checkTotpCode(code)
  if (problem) throw new Error(problem)
  const { error } = await db().auth.mfa.challengeAndVerify({ factorId, code: code.trim() })
  if (error) throw new Error('El código no es correcto o ya venció. Revisa la hora de tu teléfono e intenta con el siguiente.')
}
export async function cancelMfaEnrollment(factorId: string): Promise<void> {
  await db().auth.mfa.unenroll({ factorId })
}
export async function removeMfaFactor(factorId: string): Promise<void> {
  const { error } = await db().auth.mfa.unenroll({ factorId })
  if (error) throw new Error('No se pudo quitar. Verifica tu código primero e intenta de nuevo.')
}
export async function tenant2faStatus(tenantId: string): Promise<Tenant2faStatus> {
  const { data, error } = await db().rpc('tenant_2fa_status', { p_tenant: tenantId })
  fail(error)
  return data as Tenant2faStatus
}
export async function setTenant2faRequired(tenantId: string, required: boolean): Promise<void> {
  const { error } = await db().rpc('set_tenant_2fa_required', { p_tenant: tenantId, p_required: required })
  fail(error)
}

// ---------------------------------------------------------------------------
// Archivos adjuntos (contratos, órdenes, cotizaciones, facturas, incidentes)
// ---------------------------------------------------------------------------
const ATTACH_BUCKET = 'attachments'
export type AttachmentEntity = 'contract' | 'purchase_order' | 'quote' | 'invoice' | 'incident'
export interface AttachmentRow {
  id: string; file_path: string; file_name: string; mime_type: string; size_bytes: number
  created_at: string; uploader: string; can_remove: boolean
}

export async function listAttachments(type: AttachmentEntity, entityId: string): Promise<AttachmentRow[]> {
  const { data, error } = await db().rpc('list_attachments', { p_type: type, p_entity: entityId })
  fail(error)
  return (data ?? []) as AttachmentRow[]
}

/** Sube el archivo y lo registra; si el registro falla, borra el archivo para no dejar huérfanos. */
export async function uploadAttachment(tenantId: string, type: AttachmentEntity, entityId: string, file: File): Promise<void> {
  const check = await validateAttachment(file)
  if (!check.ok) throw new Error(check.error)
  const path = `${tenantId}/${type}/${entityId}/${crypto.randomUUID()}-${safeFileName(file.name)}`
  const up = await db().storage.from(ATTACH_BUCKET).upload(path, file, { contentType: check.mime, upsert: false })
  if (up.error) throw new Error('No se pudo subir el archivo. Intenta de nuevo.')
  const { error } = await db().rpc('add_attachment', {
    p_type: type, p_entity: entityId, p_path: path, p_file_name: file.name, p_mime: check.mime, p_size: file.size,
  })
  if (error) {
    await db().storage.from(ATTACH_BUCKET).remove([path])
    fail(error)
  }
}

export async function removeAttachment(row: Pick<AttachmentRow, 'id' | 'file_path'>): Promise<void> {
  const { error } = await db().rpc('remove_attachment', { p_attachment: row.id })
  fail(error)
  // Si lo quitó el personal, el archivo no es suyo y queda inaccesible; si era propio, se borra de verdad.
  await db().storage.from(ATTACH_BUCKET).remove([row.file_path])
}

/** URL temporal (60 s) que fuerza la descarga con el nombre original. */
export async function attachmentUrl(row: Pick<AttachmentRow, 'file_path' | 'file_name'>): Promise<string> {
  const { data, error } = await db().storage.from(ATTACH_BUCKET).createSignedUrl(row.file_path, 60, { download: row.file_name })
  if (error || !data) throw new Error('No se pudo abrir el archivo.')
  return data.signedUrl
}

// ---------------------------------------------------------------------------
// Turnos y disponibilidad
// ---------------------------------------------------------------------------
export async function listSchedule(tenantId: string, from: string, to: string): Promise<ScheduleEntry[]> {
  const { data, error } = await db().rpc('list_schedule', { p_tenant: tenantId, p_from: from, p_to: to })
  fail(error)
  return (data ?? []) as ScheduleEntry[]
}
export interface ShiftInput { memberId: string; start: string; end: string; workId?: string | null; location?: string; notes?: string }
export async function createShift(i: ShiftInput): Promise<string> {
  const problem = checkShift(i)
  if (problem) throw new Error(problem)
  const { data, error } = await db().rpc('create_shift', {
    p_member: i.memberId, p_starts: i.start, p_ends: i.end, p_work: i.workId ?? null, p_location: i.location ?? '', p_notes: i.notes ?? '',
  })
  fail(error)
  return data as string
}
export async function cancelShift(id: string, reason: string): Promise<void> {
  const { error } = await db().rpc('cancel_shift', { p_shift: id, p_reason: reason })
  fail(error)
}
export async function addAvailability(i: { memberId: string; from: string; to: string; kind: AvailabilityKind; note?: string }): Promise<{ id: string; affected_shifts: number }> {
  const problem = checkAvailability(i)
  if (problem) throw new Error(problem)
  const { data, error } = await db().rpc('add_availability_block', { p_member: i.memberId, p_from: i.from, p_to: i.to, p_kind: i.kind, p_note: i.note ?? '' })
  fail(error)
  return data as { id: string; affected_shifts: number }
}
export async function removeAvailability(id: string): Promise<void> {
  const { error } = await db().rpc('remove_availability_block', { p_block: id })
  fail(error)
}

// ---------------------------------------------------------------------------
// Soporte (puente con QSS: un solo soporte para QSS y QSS Communication)
// ---------------------------------------------------------------------------
export const SUPPORT_MODULES: Array<[string, string]> = [
  ['otro', 'Otro'], ['usuarios', 'Usuarios y accesos'], ['seguridad', 'Seguridad'], ['reportes', 'Reportes'],
  ['ordenes', 'Trabajos y órdenes'], ['compras', 'Compras y facturas'], ['notificaciones', 'Notificaciones'], ['configuracion', 'Configuración'],
]
export interface SupportReply { author: 'staff' | 'you'; body: string; at: string }
export interface SupportRequest {
  id: string; subject: string; module: string; description: string; state: 'queued' | 'sent'
  qss_folio: string | null; qss_status: string; replies: SupportReply[]; created_at: string
}
export const SUPPORT_STATUS_LABEL: Record<string, string> = {
  new: 'Nuevo', received: 'Recibido', in_review: 'En revisión', in_progress: 'En atención', waiting_customer: 'Esperando tu respuesta',
  escalated: 'Escalado', resolved: 'Resuelto', closed: 'Cerrado',
}
export async function listSupportRequests(tenantId: string): Promise<SupportRequest[]> {
  const { data, error } = await db().rpc('list_support_requests', { p_tenant: tenantId })
  fail(error)
  return (data ?? []) as SupportRequest[]
}
async function supportCall(action: 'send' | 'sync', body: unknown): Promise<{ ok: boolean; message?: string }> {
  try {
    const { data } = await db().auth.getSession()
    const jwt = data.session?.access_token
    if (!jwt) return { ok: false, message: 'Tu sesión expiró. Vuelve a entrar.' }
    const res = await fetch(`/api/support/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) })
    if (res.ok) return { ok: true }
    return { ok: false, message: ((await res.json().catch(() => ({}))) as { error?: string }).error }
  } catch {
    return { ok: false, message: 'Sin conexión. Tu reporte quedó guardado.' }
  }
}
/** Guarda el reporte y lo envía a QSS. Si el envío falla, queda guardado y se puede reintentar. */
export async function createSupportRequest(i: { tenantId: string; subject: string; module: string; description: string }): Promise<{ id: string; sent: boolean; message?: string }> {
  const { data, error } = await db().rpc('create_support_request', { p_tenant: i.tenantId, p_subject: i.subject, p_module: i.module, p_description: i.description })
  fail(error)
  const id = data as string
  const r = await supportCall('send', { id })
  return { id, sent: r.ok, message: r.message }
}
export const resendSupportRequest = (id: string) => supportCall('send', { id })
export const syncSupportRequests = () => supportCall('sync', {})
