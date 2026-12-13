-- Fase 10: cotizaciones y facturas. El responsable del proveedor (ext_admin) las envía; el personal
-- (admin/coordinador) las aprueba o rechaza y marca las facturas como pagadas. Sin archivos adjuntos.
-- Sin acceso directo a las tablas; la lectura usa can_read_company_finance (migración 17).

CREATE TABLE public.quotes (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  work_request_id      uuid REFERENCES public.work_requests(id) ON DELETE SET NULL,
  title                text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  amount               numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 1e12),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  valid_until          date,
  status               text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'withdrawn')),
  decision_note        text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 2000),
  submitted_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_at           timestamptz
);
CREATE INDEX idx_quotes_tenant ON public.quotes(tenant_id, status, created_at DESC);
CREATE INDEX idx_quotes_company ON public.quotes(external_company_id);

CREATE TABLE public.invoices (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  purchase_order_id    uuid REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  quote_id             uuid REFERENCES public.quotes(id) ON DELETE SET NULL,
  number               text NOT NULL CHECK (char_length(number) BETWEEN 1 AND 60),
  amount               numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 1e12),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  issued_on            date NOT NULL,
  due_on               date,
  notes                text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  status               text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'paid')),
  decision_note        text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 2000),
  submitted_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_at           timestamptz,
  paid_at              timestamptz,
  UNIQUE (tenant_id, external_company_id, number),
  CHECK (due_on IS NULL OR due_on >= issued_on)
);
CREATE INDEX idx_invoices_tenant ON public.invoices(tenant_id, status, created_at DESC);
CREATE INDEX idx_invoices_company ON public.invoices(external_company_id);

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.quotes, public.invoices FROM PUBLIC, anon, authenticated;

-- Responsable activo de un proveedor activo del tenant (quien puede enviar cotizaciones y facturas).
CREATE FUNCTION public.is_company_lead(p_tenant uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(public.external_role(p_company) = 'ext_admin', false)
     AND EXISTS (SELECT 1 FROM public.external_companies c WHERE c.id = p_company AND c.tenant_id = p_tenant AND c.status = 'active')
$$;

CREATE FUNCTION public.submit_quote(
  p_tenant uuid, p_company uuid, p_work uuid, p_title text, p_description text, p_amount numeric, p_currency text, p_valid_until date
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.is_company_lead(p_tenant, p_company) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede enviar cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF p_work IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.work_requests w WHERE w.id = p_work AND w.tenant_id = p_tenant AND w.external_company_id = p_company) THEN
    RAISE EXCEPTION 'Trabajo inválido' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount >= 1e12 THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF COALESCE(p_currency, 'MXN') !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_description, '')) > 4000 THEN RAISE EXCEPTION 'La descripción admite hasta 4000 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_valid_until IS NOT NULL AND p_valid_until < current_date THEN RAISE EXCEPTION 'La vigencia de la cotización ya pasó' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.quotes (tenant_id, external_company_id, work_request_id, title, description, amount, currency, valid_until, submitted_by)
  VALUES (p_tenant, p_company, p_work, v_title, btrim(COALESCE(p_description, '')), p_amount, COALESCE(p_currency, 'MXN'), p_valid_until, auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.notify(p_tenant, t.user_id, 'work', 'Nueva cotización: ' || v_title, '', 'work', v_id)
    FROM public.tenant_members t WHERE t.tenant_id = p_tenant AND t.role IN ('admin', 'coordinator');
  RETURN v_id;
END $$;

CREATE FUNCTION public.withdraw_quote(p_quote uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, status INTO q FROM public.quotes WHERE id = p_quote;
  IF NOT FOUND OR NOT public.is_company_lead(q.tenant_id, q.external_company_id) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede retirar cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF q.status <> 'submitted' THEN RAISE EXCEPTION 'La cotización ya fue resuelta' USING ERRCODE = '22023'; END IF;
  UPDATE public.quotes SET status = 'withdrawn', decided_at = now() WHERE id = p_quote;
END $$;

CREATE FUNCTION public.decide_quote(p_quote uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, title, status INTO q FROM public.quotes WHERE id = p_quote;
  IF NOT FOUND OR NOT public.has_tenant_role(q.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF q.status <> 'submitted' THEN RAISE EXCEPTION 'La cotización ya fue resuelta' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para rechazar escribe el motivo' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.quotes SET status = p_decision, decision_note = v_note, decided_by = auth.uid(), decided_at = now() WHERE id = p_quote;
  PERFORM public.notify(q.tenant_id, m.user_id, 'work',
      CASE p_decision WHEN 'approved' THEN 'Cotización aprobada: ' ELSE 'Cotización rechazada: ' END || q.title, v_note, 'work', p_quote)
    FROM public.external_members m WHERE m.external_company_id = q.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE FUNCTION public.list_quotes(p_tenant uuid, p_status text DEFAULT NULL)
RETURNS TABLE (id uuid, company_id uuid, company_name text, work_id uuid, work_title text, title text, description text,
               amount numeric, currency text, valid_until date, status text, decision_note text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT x.id, x.external_company_id, e.name, x.work_request_id, w.title, x.title, x.description, x.amount, x.currency, x.valid_until,
         x.status, x.decision_note, x.created_at
    FROM public.quotes x JOIN public.external_companies e ON e.id = x.external_company_id
    LEFT JOIN public.work_requests w ON w.id = x.work_request_id
   WHERE x.tenant_id = p_tenant AND (p_status IS NULL OR x.status = p_status)
     AND public.can_read_company_finance(x.tenant_id, x.external_company_id)
   ORDER BY (x.status <> 'submitted'), x.created_at DESC LIMIT 300;
END $$;

CREATE FUNCTION public.submit_invoice(
  p_tenant uuid, p_company uuid, p_po uuid, p_quote uuid, p_number text, p_amount numeric, p_currency text,
  p_issued_on date, p_due_on date, p_notes text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_number text := btrim(COALESCE(p_number, '')); v_cur text := COALESCE(p_currency, 'MXN'); r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.is_company_lead(p_tenant, p_company) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede enviar facturas' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_number) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'El número de factura debe tener entre 1 y 60 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount >= 1e12 THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF v_cur !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF p_issued_on IS NULL OR p_issued_on > current_date + 1 THEN RAISE EXCEPTION 'La fecha de emisión no puede ser futura' USING ERRCODE = '22023'; END IF;
  IF p_due_on IS NOT NULL AND p_due_on < p_issued_on THEN RAISE EXCEPTION 'El vencimiento no puede ser anterior a la emisión' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_notes, '')) > 2000 THEN RAISE EXCEPTION 'Las notas admiten hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_po IS NOT NULL THEN
    SELECT currency, status INTO r FROM public.purchase_orders WHERE id = p_po AND tenant_id = p_tenant AND external_company_id = p_company;
    IF NOT FOUND THEN RAISE EXCEPTION 'Orden de compra inválida para ese proveedor' USING ERRCODE = '22023'; END IF;
    IF r.status = 'cancelled' THEN RAISE EXCEPTION 'La orden de compra está cancelada' USING ERRCODE = '22023'; END IF;
    IF r.currency <> v_cur THEN RAISE EXCEPTION 'La moneda debe ser la de la orden (%)', r.currency USING ERRCODE = '22023'; END IF;
  END IF;
  IF p_quote IS NOT NULL THEN
    SELECT currency, status INTO r FROM public.quotes WHERE id = p_quote AND tenant_id = p_tenant AND external_company_id = p_company;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cotización inválida para ese proveedor' USING ERRCODE = '22023'; END IF;
    IF r.status <> 'approved' THEN RAISE EXCEPTION 'La cotización no está aprobada' USING ERRCODE = '22023'; END IF;
    IF r.currency <> v_cur THEN RAISE EXCEPTION 'La moneda debe ser la de la cotización (%)', r.currency USING ERRCODE = '22023'; END IF;
  END IF;
  BEGIN
    INSERT INTO public.invoices (tenant_id, external_company_id, purchase_order_id, quote_id, number, amount, currency, issued_on, due_on, notes, submitted_by)
    VALUES (p_tenant, p_company, p_po, p_quote, v_number, p_amount, v_cur, p_issued_on, p_due_on, btrim(COALESCE(p_notes, '')), auth.uid())
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Ya enviaste una factura con ese número' USING ERRCODE = '22023';
  END;
  PERFORM public.notify(p_tenant, t.user_id, 'work', 'Nueva factura: ' || v_number, '', 'work', v_id)
    FROM public.tenant_members t WHERE t.tenant_id = p_tenant AND t.role IN ('admin', 'coordinator');
  RETURN v_id;
END $$;

CREATE FUNCTION public.decide_invoice(p_invoice uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver facturas' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF i.status <> 'submitted' THEN RAISE EXCEPTION 'La factura ya fue resuelta' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para rechazar escribe el motivo' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.invoices SET status = p_decision, decision_note = v_note, decided_by = auth.uid(), decided_at = now() WHERE id = p_invoice;
  PERFORM public.notify(i.tenant_id, m.user_id, 'work',
      CASE p_decision WHEN 'approved' THEN 'Factura aprobada: ' ELSE 'Factura rechazada: ' END || i.number, v_note, 'work', p_invoice)
    FROM public.external_members m WHERE m.external_company_id = i.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

-- Solo una factura aprobada puede marcarse como pagada.
CREATE FUNCTION public.mark_invoice_paid(p_invoice uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver facturas' USING ERRCODE = '42501';
  END IF;
  IF i.status <> 'approved' THEN RAISE EXCEPTION 'Solo una factura aprobada puede marcarse como pagada' USING ERRCODE = '22023'; END IF;
  UPDATE public.invoices SET status = 'paid', paid_at = now() WHERE id = p_invoice;
  PERFORM public.notify(i.tenant_id, m.user_id, 'work', 'Factura pagada: ' || i.number, '', 'work', p_invoice)
    FROM public.external_members m WHERE m.external_company_id = i.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE FUNCTION public.list_invoices(p_tenant uuid, p_status text DEFAULT NULL)
RETURNS TABLE (id uuid, company_id uuid, company_name text, po_id uuid, po_number text, quote_id uuid, quote_title text, number text,
               amount numeric, currency text, issued_on date, due_on date, notes text, status text, decision_note text, paid_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT i.id, i.external_company_id, e.name, i.purchase_order_id, o.number, i.quote_id, q.title, i.number, i.amount, i.currency,
         i.issued_on, i.due_on, i.notes, i.status, i.decision_note, i.paid_at, i.created_at
    FROM public.invoices i JOIN public.external_companies e ON e.id = i.external_company_id
    LEFT JOIN public.purchase_orders o ON o.id = i.purchase_order_id
    LEFT JOIN public.quotes q ON q.id = i.quote_id
   WHERE i.tenant_id = p_tenant AND (p_status IS NULL OR i.status = p_status)
     AND public.can_read_company_finance(i.tenant_id, i.external_company_id)
   ORDER BY (i.status IN ('paid', 'rejected')), i.created_at DESC LIMIT 300;
END $$;

REVOKE ALL ON FUNCTION public.is_company_lead(uuid, uuid), public.submit_quote(uuid, uuid, uuid, text, text, numeric, text, date),
  public.withdraw_quote(uuid), public.decide_quote(uuid, text, text), public.list_quotes(uuid, text),
  public.submit_invoice(uuid, uuid, uuid, uuid, text, numeric, text, date, date, text), public.decide_invoice(uuid, text, text),
  public.mark_invoice_paid(uuid), public.list_invoices(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_quote(uuid, uuid, uuid, text, text, numeric, text, date), public.withdraw_quote(uuid),
  public.decide_quote(uuid, text, text), public.list_quotes(uuid, text),
  public.submit_invoice(uuid, uuid, uuid, uuid, text, numeric, text, date, date, text), public.decide_invoice(uuid, text, text),
  public.mark_invoice_paid(uuid), public.list_invoices(uuid, text) TO authenticated;
