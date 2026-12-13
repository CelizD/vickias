-- Fase 10: contratos con proveedores (vigencia, renovación) y órdenes de compra.
-- El personal (admin/coordinador) escribe; el lector del personal y el responsable del proveedor solo leen lo suyo.
-- Sin acceso directo a las tablas. Los avisos de vencimiento los genera el cron diario.

CREATE TABLE public.contracts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  number               text NOT NULL DEFAULT '' CHECK (char_length(number) <= 60),
  title                text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  start_date           date NOT NULL,
  end_date             date NOT NULL,
  amount               numeric(14,2) CHECK (amount IS NULL OR (amount >= 0 AND amount < 1e12)),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  notes                text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'terminated')),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX idx_contracts_tenant ON public.contracts(tenant_id, end_date);
CREATE INDEX idx_contracts_company ON public.contracts(external_company_id);

CREATE TABLE public.purchase_orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  contract_id          uuid REFERENCES public.contracts(id) ON DELETE SET NULL,
  number               text NOT NULL CHECK (char_length(number) BETWEEN 1 AND 60),
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  amount               numeric(14,2) NOT NULL CHECK (amount >= 0 AND amount < 1e12),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  issued_on            date NOT NULL DEFAULT current_date,
  status               text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled', 'cancelled')),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX idx_po_tenant ON public.purchase_orders(tenant_id, created_at DESC);
CREATE INDEX idx_po_company ON public.purchase_orders(external_company_id);
CREATE INDEX idx_po_contract ON public.purchase_orders(contract_id);

CREATE TABLE public.contract_alerts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contract_id  uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  end_date     date NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('d30', 'd7', 'expired')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, end_date, kind)
);

ALTER TABLE public.contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contracts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contract_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_alerts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.contracts, public.purchase_orders, public.contract_alerts FROM PUBLIC, anon, authenticated;

-- Quién puede leer lo de un proveedor: todo el personal, o el responsable de ese proveedor.
CREATE FUNCTION public.can_read_company_finance(p_tenant uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer'])
      OR COALESCE(public.external_role(p_company) = 'ext_admin', false)
$$;

CREATE FUNCTION public.create_contract(
  p_tenant uuid, p_company uuid, p_number text, p_title text, p_start date, p_end date,
  p_amount numeric, p_currency text, p_notes text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar contratos' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Proveedor inválido' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RAISE EXCEPTION 'La vigencia es inválida: el fin no puede ser anterior al inicio' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount >= 1e12) THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF COALESCE(p_currency, 'MXN') !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_number, '')) > 60 OR char_length(COALESCE(p_notes, '')) > 2000 THEN
    RAISE EXCEPTION 'Número o notas demasiado largos' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.contracts (tenant_id, external_company_id, number, title, start_date, end_date, amount, currency, notes, created_by)
  VALUES (p_tenant, p_company, btrim(COALESCE(p_number, '')), v_title, p_start, p_end, p_amount, COALESCE(p_currency, 'MXN'), btrim(COALESCE(p_notes, '')), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Renovar = cambiar la fecha de fin (los avisos se generan de nuevo para la nueva fecha).
CREATE FUNCTION public.update_contract(
  p_contract uuid, p_number text, p_title text, p_start date, p_end date, p_amount numeric, p_notes text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status INTO c FROM public.contracts WHERE id = p_contract;
  IF NOT FOUND OR NOT public.has_tenant_role(c.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar contratos' USING ERRCODE = '42501';
  END IF;
  IF c.status = 'terminated' THEN RAISE EXCEPTION 'El contrato está terminado' USING ERRCODE = '22023'; END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RAISE EXCEPTION 'La vigencia es inválida: el fin no puede ser anterior al inicio' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount >= 1e12) THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_number, '')) > 60 OR char_length(COALESCE(p_notes, '')) > 2000 THEN
    RAISE EXCEPTION 'Número o notas demasiado largos' USING ERRCODE = '22023';
  END IF;
  UPDATE public.contracts SET number = btrim(COALESCE(p_number, '')), title = v_title, start_date = p_start, end_date = p_end,
         amount = p_amount, notes = btrim(COALESCE(p_notes, '')), updated_at = now()
   WHERE id = p_contract;
END $$;

CREATE FUNCTION public.set_contract_status(p_contract uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id INTO c FROM public.contracts WHERE id = p_contract;
  IF NOT FOUND OR NOT public.has_tenant_role(c.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar contratos' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('active', 'terminated') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  UPDATE public.contracts SET status = p_status, updated_at = now() WHERE id = p_contract;
END $$;

CREATE FUNCTION public.list_contracts(p_tenant uuid)
RETURNS TABLE (id uuid, company_id uuid, company_name text, number text, title text, start_date date, end_date date,
               amount numeric, currency text, notes text, status text, days_left int, orders int, ordered_total numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT c.id, c.external_company_id, e.name, c.number, c.title, c.start_date, c.end_date, c.amount, c.currency, c.notes, c.status,
         (c.end_date - current_date)::int,
         (SELECT count(*)::int FROM public.purchase_orders o WHERE o.contract_id = c.id AND o.status <> 'cancelled'),
         COALESCE((SELECT sum(o.amount) FROM public.purchase_orders o WHERE o.contract_id = c.id AND o.status <> 'cancelled'), 0)
    FROM public.contracts c JOIN public.external_companies e ON e.id = c.external_company_id
   WHERE c.tenant_id = p_tenant AND public.can_read_company_finance(c.tenant_id, c.external_company_id)
   ORDER BY (c.status = 'terminated'), c.end_date LIMIT 300;
END $$;

CREATE FUNCTION public.create_purchase_order(
  p_tenant uuid, p_company uuid, p_contract uuid, p_number text, p_description text,
  p_amount numeric, p_currency text, p_issued_on date
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_number text := btrim(COALESCE(p_number, '')); v_cur text := COALESCE(p_currency, 'MXN'); k record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar órdenes de compra' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Proveedor inválido' USING ERRCODE = '22023';
  END IF;
  IF p_contract IS NOT NULL THEN
    SELECT currency, status INTO k FROM public.contracts WHERE id = p_contract AND tenant_id = p_tenant AND external_company_id = p_company;
    IF NOT FOUND THEN RAISE EXCEPTION 'Contrato inválido para ese proveedor' USING ERRCODE = '22023'; END IF;
    IF k.status <> 'active' THEN RAISE EXCEPTION 'El contrato está terminado' USING ERRCODE = '22023'; END IF;
    IF k.currency <> v_cur THEN RAISE EXCEPTION 'La moneda debe ser la del contrato (%)', k.currency USING ERRCODE = '22023'; END IF;
  END IF;
  IF char_length(v_number) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'El número de orden debe tener entre 1 y 60 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount < 0 OR p_amount >= 1e12 THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF v_cur !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_description, '')) > 2000 THEN RAISE EXCEPTION 'La descripción admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  BEGIN
    INSERT INTO public.purchase_orders (tenant_id, external_company_id, contract_id, number, description, amount, currency, issued_on, created_by)
    VALUES (p_tenant, p_company, p_contract, v_number, btrim(COALESCE(p_description, '')), p_amount, v_cur, COALESCE(p_issued_on, current_date), auth.uid())
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Ya existe una orden con ese número' USING ERRCODE = '22023';
  END;
  PERFORM public.notify(p_tenant, m.user_id, 'work', 'Nueva orden de compra: ' || v_number, '', 'work', v_id)
    FROM public.external_members m WHERE m.external_company_id = p_company AND m.role = 'ext_admin' AND m.status = 'active';
  RETURN v_id;
END $$;

-- Solo una orden abierta puede cumplirse o cancelarse; después queda fija.
CREATE FUNCTION public.set_purchase_order_status(p_order uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO o FROM public.purchase_orders WHERE id = p_order;
  IF NOT FOUND OR NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar órdenes de compra' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('fulfilled', 'cancelled') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  IF o.status <> 'open' THEN RAISE EXCEPTION 'La orden ya no está abierta' USING ERRCODE = '22023'; END IF;
  UPDATE public.purchase_orders SET status = p_status, updated_at = now() WHERE id = p_order;
  PERFORM public.notify(o.tenant_id, m.user_id, 'work',
      CASE p_status WHEN 'fulfilled' THEN 'Orden cumplida: ' ELSE 'Orden cancelada: ' END || o.number, '', 'work', p_order)
    FROM public.external_members m WHERE m.external_company_id = o.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE FUNCTION public.list_purchase_orders(p_tenant uuid, p_contract uuid DEFAULT NULL)
RETURNS TABLE (id uuid, company_id uuid, company_name text, contract_id uuid, contract_title text, number text,
               description text, amount numeric, currency text, issued_on date, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT o.id, o.external_company_id, e.name, o.contract_id, c.title, o.number, o.description, o.amount, o.currency, o.issued_on, o.status
    FROM public.purchase_orders o
    JOIN public.external_companies e ON e.id = o.external_company_id
    LEFT JOIN public.contracts c ON c.id = o.contract_id
   WHERE o.tenant_id = p_tenant AND (p_contract IS NULL OR o.contract_id = p_contract)
     AND public.can_read_company_finance(o.tenant_id, o.external_company_id)
   ORDER BY (o.status <> 'open'), o.created_at DESC LIMIT 300;
END $$;

-- Cron diario: avisos de fin de vigencia (30 días, 7 días y vencido) al personal que gestiona y al responsable del proveedor.
CREATE FUNCTION public.generate_contract_alerts()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_n int := 0; v_rows int; v_title text; v_body text;
BEGIN
  FOR r IN
    SELECT c.id, c.tenant_id, c.external_company_id, c.title, c.end_date,
           CASE WHEN c.end_date < current_date THEN 'expired' WHEN c.end_date <= current_date + 7 THEN 'd7' ELSE 'd30' END AS kind,
           e.name AS company
      FROM public.contracts c JOIN public.external_companies e ON e.id = c.external_company_id
     WHERE c.status = 'active' AND c.end_date <= current_date + 30
  LOOP
    INSERT INTO public.contract_alerts (tenant_id, contract_id, end_date, kind) VALUES (r.tenant_id, r.id, r.end_date, r.kind)
    ON CONFLICT (contract_id, end_date, kind) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    CONTINUE WHEN v_rows = 0;
    v_n := v_n + 1;
    v_title := CASE r.kind WHEN 'expired' THEN 'Contrato vencido: ' WHEN 'd7' THEN 'Contrato por vencer (7 días): ' ELSE 'Contrato por vencer (30 días): ' END || r.title;
    v_body := r.company || ' · ' || CASE WHEN r.kind = 'expired' THEN 'venció el ' ELSE 'vence el ' END || to_char(r.end_date, 'DD/MM/YYYY');
    PERFORM public.notify(r.tenant_id, uid, 'document_alert', v_title, v_body, 'documents', r.id)
      FROM (
        SELECT t.user_id AS uid FROM public.tenant_members t WHERE t.tenant_id = r.tenant_id AND t.role IN ('admin', 'coordinator')
        UNION
        SELECT m.user_id FROM public.external_members m
         WHERE m.external_company_id = r.external_company_id AND m.role = 'ext_admin' AND m.status = 'active'
      ) recipients;
  END LOOP;
  RETURN v_n;
END $$;

REVOKE ALL ON FUNCTION public.can_read_company_finance(uuid, uuid), public.create_contract(uuid, uuid, text, text, date, date, numeric, text, text),
  public.update_contract(uuid, text, text, date, date, numeric, text), public.set_contract_status(uuid, text), public.list_contracts(uuid),
  public.create_purchase_order(uuid, uuid, uuid, text, text, numeric, text, date), public.set_purchase_order_status(uuid, text),
  public.list_purchase_orders(uuid, uuid), public.generate_contract_alerts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_contract(uuid, uuid, text, text, date, date, numeric, text, text),
  public.update_contract(uuid, text, text, date, date, numeric, text), public.set_contract_status(uuid, text), public.list_contracts(uuid),
  public.create_purchase_order(uuid, uuid, uuid, text, text, numeric, text, date), public.set_purchase_order_status(uuid, text),
  public.list_purchase_orders(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_contract_alerts() TO service_role;
