-- Ola 3: índices de rendimiento sobre rutas RLS, llaves foráneas frecuentes y tareas cron.

CREATE INDEX IF NOT EXISTS idx_profiles_avatar_path
  ON public.profiles (avatar_path) WHERE avatar_path <> '';

CREATE INDEX IF NOT EXISTS idx_invitations_pending_email
  ON public.invitations (email) WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invitations_external_company
  ON public.invitations (external_company_id) WHERE external_company_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_external_members_company_status
  ON public.external_members (external_company_id, status);

CREATE INDEX IF NOT EXISTS idx_external_documents_member
  ON public.external_documents (member_id) WHERE member_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_external_documents_type
  ON public.external_documents (document_type_id);

CREATE INDEX IF NOT EXISTS idx_safety_completions_user_date
  ON public.safety_completions (user_id, completed_at DESC);

CREATE INDEX IF NOT EXISTS idx_qss_outbox_pending
  ON public.qss_outbox (state, next_try_at) WHERE state IN ('pending', 'sending');

CREATE INDEX IF NOT EXISTS idx_work_requests_qss_order
  ON public.work_requests (qss_order_id) WHERE qss_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_qss_orders_work_request
  ON public.qss_orders (work_request_id) WHERE work_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_purchase_order
  ON public.invoices (purchase_order_id) WHERE purchase_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_quote
  ON public.invoices (quote_id) WHERE quote_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_quotes_work_request
  ON public.quotes (work_request_id) WHERE work_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_incidents_work_request
  ON public.incidents (work_request_id) WHERE work_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shifts_work_request
  ON public.shifts (work_request_id) WHERE work_request_id IS NOT NULL;
