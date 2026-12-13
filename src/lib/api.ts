import { buildStoragePath, validateFile } from './documents'
import { supabase } from './supabase'
import type {
  CompanyKind,
  ComplianceItem,
  ComplianceSummary,
  DocumentAlert,
  DocumentType,
  PendingDocument,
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

function fail(error: { message: string } | null): void {
  if (error) throw new Error(error.message)
}

type Profile = { id: string; full_name: string; email: string }

async function profilesById(ids: string[]): Promise<Map<string, Profile>> {
  if (ids.length === 0) return new Map()
  const { data, error } = await db().from('profiles').select('id, full_name, email').in('id', ids)
  fail(error)
  return new Map((data as Profile[]).map((p) => [p.id, p]))
}

export async function loadContext(userId: string): Promise<UserContext> {
  const [tm, em] = await Promise.all([
    db().from('tenant_members').select('role, tenants(id, name)').eq('user_id', userId),
    db()
      .from('external_members')
      .select('id, role, tenants(id, name), external_companies(id, name)')
      .eq('user_id', userId)
      .eq('status', 'active'),
  ])
  fail(tm.error)
  fail(em.error)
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
  }
}

export async function createTenant(name: string, slug: string): Promise<string> {
  const { data, error } = await db().rpc('create_tenant', { p_name: name, p_slug: slug })
  fail(error)
  return data as string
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
    throw new Error(error.message)
  }
}
