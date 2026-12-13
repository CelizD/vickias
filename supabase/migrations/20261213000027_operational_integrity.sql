-- Ola 2 de integridad operativa, cobro y concurrencia:
-- H3: exige suscripción activa (enforce_tenant_writable) en todos los módulos operativos (migraciones 10–25) y reactivaciones.
-- M1: serializa cupo de externos con FOR UPDATE, excluye empresas suspendidas y permite reinvitar activos al límite.
-- H9 / M13: evita que webhooks desordenados de Stripe descarten altas como 'stale' y que invoice.paid reactive canceladas.
-- M2: agrega bloqueos FOR UPDATE en transiciones de cotizaciones, facturas, contratos, OC e incidentes.
-- M6: trunca título/ubicación en offer_qss_order y recupera filas atascadas en qss_outbox_claim con attempts >= 5.
-- M9: reclamo atómico (FOR UPDATE SKIP LOCKED) para envío de correos de notificaciones sin duplicados.

-- ---------------------------------------------------------------------------
-- H3. Triggers enforce_tenant_writable en tablas de migraciones 10–25 y reactivaciones.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_writable_contracts           BEFORE INSERT ON public.contracts           FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_purchase_orders     BEFORE INSERT ON public.purchase_orders     FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_quotes              BEFORE INSERT ON public.quotes              FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_invoices            BEFORE INSERT ON public.invoices            FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_incidents           BEFORE INSERT ON public.incidents           FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_incident_updates    BEFORE INSERT ON public.incident_updates    FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_attachments         BEFORE INSERT ON public.attachments         FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_shifts              BEFORE INSERT ON public.shifts              FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_availability_blocks BEFORE INSERT ON public.availability_blocks FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_work_ratings        BEFORE INSERT ON public.work_ratings        FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_safety_completions  BEFORE INSERT ON public.safety_completions  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_access_events       BEFORE INSERT ON public.access_events       FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

CREATE TRIGGER trg_writable_external_reactivate BEFORE UPDATE OF status ON public.external_members
  FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status <> 'active') EXECUTE FUNCTION public.enforce_tenant_writable();

-- ---------------------------------------------------------------------------
-- M1. Cupo de externos: solo empresas activas, bloqueo FOR UPDATE y reinvitación sin doble conteo.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.external_seats_used(p_tenant uuid)
RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM public.external_members m
  JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
  WHERE m.tenant_id = p_tenant AND m.status = 'active';
$$;

CREATE OR REPLACE FUNCTION public.enforce_external_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_used    int;
  v_pending int := 0;
  v_max     int;
BEGIN
  PERFORM 1 FROM public.subscriptions WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  v_max := public.external_seats_max(NEW.tenant_id);

  -- Reinvitar a alguien que ya está activo en la misma empresa externa (ON CONFLICT DO UPDATE) no consume un lugar nuevo.
  IF TG_TABLE_NAME = 'external_members' AND TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1 FROM public.external_members
       WHERE external_company_id = NEW.external_company_id AND user_id = NEW.user_id AND status = 'active'
    ) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'invitations' THEN
    SELECT count(*)::int INTO v_pending FROM public.invitations
    WHERE tenant_id = NEW.tenant_id AND kind = 'external' AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now();
  END IF;

  v_used := public.external_seats_used(NEW.tenant_id);
  IF v_used + v_pending + 1 > v_max THEN
    RAISE EXCEPTION 'Llegaste al límite de tu plan (% externos activos). Cambia de plan para agregar más.', v_max USING ERRCODE = '53400';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- H9 & M13. apply_billing_event: eventos desordenados de Stripe y protección contra reactivación de canceladas.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_billing_event(
  p_event_id     text,
  p_type         text,
  p_created      timestamptz,
  p_tenant       uuid,
  p_customer     text,
  p_subscription text,
  p_patch        jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant   uuid := p_tenant;
  v_sub      public.subscriptions%ROWTYPE;
  v_status   text;
  v_plan     text;
  v_created  timestamptz := COALESCE(p_created, now());
  v_is_sub   boolean := p_type LIKE 'customer.subscription.%' OR (p_patch ? 'plan_code') OR (p_patch ? 'current_period_end');
BEGIN
  INSERT INTO public.stripe_events (id, type)
  VALUES (p_event_id, p_type)
  ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;

  IF v_tenant IS NULL AND p_subscription IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_subscription_id = p_subscription;
  END IF;
  IF v_tenant IS NULL AND p_customer IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_customer_id = p_customer;
  END IF;
  IF v_tenant IS NULL THEN
    UPDATE public.stripe_events SET outcome = 'unknown_tenant' WHERE id = p_event_id;
    RETURN 'unknown_tenant';
  END IF;

  SELECT * INTO v_sub FROM public.subscriptions WHERE tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.stripe_events SET outcome = 'unknown_tenant' WHERE id = p_event_id;
    RETURN 'unknown_tenant';
  END IF;

  IF (v_sub.stripe_subscription_id IS NOT NULL AND p_subscription IS NOT NULL AND v_sub.stripe_subscription_id <> p_subscription
      AND v_sub.status <> 'canceled')
     OR (p_customer IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_customer_id = p_customer AND o.tenant_id <> v_tenant))
     OR (p_subscription IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_subscription_id = p_subscription AND o.tenant_id <> v_tenant))
     OR (v_sub.stripe_customer_id IS NOT NULL AND p_customer IS NOT NULL AND v_sub.stripe_customer_id <> p_customer) THEN
    UPDATE public.stripe_events SET outcome = 'mismatch' WHERE id = p_event_id;
    RETURN 'mismatch';
  END IF;

  -- Solo los eventos autoritativos de suscripción avanzan y comparan last_event_at, para que checkout/invoice
  -- (que no traen plan_code ni current_period_end) nunca descarten customer.subscription.created como 'stale'.
  IF v_is_sub AND v_sub.last_event_at IS NOT NULL AND v_created < v_sub.last_event_at THEN
    UPDATE public.stripe_events SET outcome = 'stale' WHERE id = p_event_id;
    RETURN 'stale';
  END IF;

  v_status := p_patch ->> 'status';
  v_plan := p_patch ->> 'plan_code';
  IF (v_status IS NOT NULL AND v_status NOT IN ('trialing', 'active', 'past_due', 'canceled', 'suspended'))
     OR (v_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = v_plan)) THEN
    UPDATE public.stripe_events SET outcome = 'invalid' WHERE id = p_event_id;
    RETURN 'invalid';
  END IF;

  -- Un operador puede suspender a mano: un evento de pago no levanta esa suspensión.
  IF v_sub.status = 'suspended' AND v_status IS NOT NULL THEN
    v_status := NULL;
  END IF;
  -- Una factura liquidada tarde no reactiva una suscripción ya cancelada.
  IF p_type LIKE 'invoice.%' AND v_sub.status = 'canceled' AND v_status = 'active' THEN
    v_status := NULL;
  END IF;

  UPDATE public.subscriptions SET
    plan_code = COALESCE(v_plan, plan_code),
    status = COALESCE(v_status, status),
    current_period_end = CASE WHEN p_patch ? 'current_period_end' THEN (p_patch ->> 'current_period_end')::timestamptz ELSE current_period_end END,
    cancel_at_period_end = CASE WHEN p_patch ? 'cancel_at_period_end' THEN (p_patch ->> 'cancel_at_period_end')::boolean ELSE cancel_at_period_end END,
    grace_ends_at = CASE
      WHEN v_status = 'past_due' AND status <> 'past_due' THEN v_created + make_interval(days => COALESCE((p_patch ->> 'grace_days')::int, 7))
      WHEN v_status IN ('active', 'trialing', 'canceled') THEN NULL
      ELSE grace_ends_at END,
    stripe_customer_id = COALESCE(p_customer, stripe_customer_id),
    stripe_subscription_id = COALESCE(p_subscription, stripe_subscription_id),
    last_event_at = CASE WHEN v_is_sub THEN v_created ELSE last_event_at END
  WHERE tenant_id = v_tenant;

  UPDATE public.stripe_events SET outcome = 'applied' WHERE id = p_event_id;
  RETURN 'applied';
END;
$$;

-- ---------------------------------------------------------------------------
-- M2. Bloqueos FOR UPDATE en transiciones de cotizaciones, facturas, contratos, OC e incidentes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.withdraw_quote(p_quote uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, status INTO q FROM public.quotes WHERE id = p_quote FOR UPDATE;
  IF NOT FOUND OR NOT public.is_company_lead(q.tenant_id, q.external_company_id) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede retirar cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF q.status <> 'submitted' THEN RAISE EXCEPTION 'La cotización ya fue resuelta' USING ERRCODE = '22023'; END IF;
  UPDATE public.quotes SET status = 'withdrawn', decided_at = now() WHERE id = p_quote;
END $$;

CREATE OR REPLACE FUNCTION public.decide_quote(p_quote uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, title, status INTO q FROM public.quotes WHERE id = p_quote FOR UPDATE;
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

CREATE OR REPLACE FUNCTION public.decide_invoice(p_invoice uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice FOR UPDATE;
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

CREATE OR REPLACE FUNCTION public.mark_invoice_paid(p_invoice uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver facturas' USING ERRCODE = '42501';
  END IF;
  IF i.status <> 'approved' THEN RAISE EXCEPTION 'Solo una factura aprobada puede marcarse como pagada' USING ERRCODE = '22023'; END IF;
  UPDATE public.invoices SET status = 'paid', paid_at = now() WHERE id = p_invoice;
  PERFORM public.notify(i.tenant_id, m.user_id, 'work', 'Factura pagada: ' || i.number, '', 'work', p_invoice)
    FROM public.external_members m WHERE m.external_company_id = i.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE OR REPLACE FUNCTION public.update_contract(
  p_contract uuid, p_number text, p_title text, p_start date, p_end date, p_amount numeric, p_notes text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status INTO c FROM public.contracts WHERE id = p_contract FOR UPDATE;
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

CREATE OR REPLACE FUNCTION public.set_purchase_order_status(p_order uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO o FROM public.purchase_orders WHERE id = p_order FOR UPDATE;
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

CREATE OR REPLACE FUNCTION public.set_incident_status(p_incident uuid, p_status text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status, title, reported_by INTO i FROM public.incidents WHERE id = p_incident FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar este incidente' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('open', 'investigating', 'closed') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  IF p_status = i.status THEN RAISE EXCEPTION 'El incidente ya está en ese estado' USING ERRCODE = '22023'; END IF;
  IF p_status = 'closed' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para cerrar escribe cómo se resolvió' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.incidents SET status = p_status, closed_at = CASE WHEN p_status = 'closed' THEN now() END, updated_at = now() WHERE id = p_incident;
  INSERT INTO public.incident_updates (incident_id, tenant_id, author_id, kind, body)
  VALUES (p_incident, i.tenant_id, auth.uid(), 'status',
          CASE p_status WHEN 'closed' THEN 'Cerrado' WHEN 'investigating' THEN 'En investigación' ELSE 'Reabierto' END
          || CASE WHEN v_note <> '' THEN ': ' || v_note ELSE '' END);
  IF i.reported_by IS NOT NULL AND i.reported_by <> auth.uid() THEN
    PERFORM public.notify(i.tenant_id, i.reported_by, 'work', 'Incidente actualizado: ' || i.title, '', 'work', p_incident);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- M6. offer_qss_order (truncado seguro) y recuperación de qss_outbox en intento >= 5.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.offer_qss_order(p_order uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o public.qss_orders;
  v_work uuid;
  v_priority text;
  v_title text;
  v_location text;
BEGIN
  SELECT * INTO o FROM public.qss_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OT no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para ofrecer OT' USING ERRCODE = '42501';
  END IF;
  IF o.state <> 'open' THEN RAISE EXCEPTION 'Esa OT ya está cerrada en QSS' USING ERRCODE = '55000'; END IF;
  IF o.work_request_id IS NOT NULL THEN RAISE EXCEPTION 'Esa OT ya fue ofrecida' USING ERRCODE = '55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = o.tenant_id AND status = 'active') THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;
  v_priority := CASE lower(o.priority) WHEN 'critical' THEN 'urgent' WHEN 'urgent' THEN 'urgent' WHEN 'high' THEN 'high' WHEN 'low' THEN 'low' ELSE 'normal' END;
  v_title := left(btrim(COALESCE(NULLIF(btrim(o.title), ''), 'OT ' || o.folio)), 160);
  IF char_length(v_title) < 3 THEN v_title := left('OT ' || COALESCE(NULLIF(o.folio, ''), v_title, 'QSS'), 160); END IF;
  v_location := left(trim(both ' ' from o.equipment_code || ' ' || o.equipment_name), 200);
  v_work := public.create_work_request(
    p_company, v_title,
    left(trim(both ' ' from 'Orden ' || o.folio || CASE WHEN o.order_type <> '' THEN ' · ' || o.order_type ELSE '' END), 4000),
    v_location, v_priority, NULL, ARRAY[]::text[], left(o.folio, 80)
  );
  UPDATE public.work_requests SET qss_order_id = o.id WHERE id = v_work;
  UPDATE public.qss_orders SET work_request_id = v_work, updated_at = now() WHERE id = o.id;
  RETURN v_work;
END;
$$;

CREATE OR REPLACE FUNCTION public.qss_outbox_claim(p_limit int, p_tenant uuid DEFAULT NULL)
RETURNS TABLE (id uuid, tenant_id uuid, action text, qss_order_id text, base_url text, api_key_enc text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Marca como fallidas las entregas que agotaron los 5 intentos y quedaron en 'sending' por timeout.
  UPDATE public.qss_outbox o
     SET state = 'failed', claimed_at = NULL, last_error = COALESCE(NULLIF(o.last_error, ''), 'Tiempo agotado')
   WHERE o.state = 'sending' AND o.claimed_at < now() - interval '10 minutes' AND o.attempts >= 5
     AND (p_tenant IS NULL OR o.tenant_id = p_tenant);

  RETURN QUERY
  WITH picked AS (
    SELECT o.id FROM public.qss_outbox o
    JOIN public.qss_connections c ON c.tenant_id = o.tenant_id AND c.writeback AND c.status <> 'paused'
    WHERE (p_tenant IS NULL OR o.tenant_id = p_tenant)
      AND (
        (o.state = 'pending' AND o.next_try_at <= now() AND o.attempts < 5)
        OR (o.state = 'sending' AND o.claimed_at < now() - interval '10 minutes' AND o.attempts < 5)
      )
    ORDER BY o.created_at LIMIT greatest(1, least(p_limit, 50)) FOR UPDATE OF o SKIP LOCKED
  ), marked AS (
    UPDATE public.qss_outbox o SET state = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM picked WHERE o.id = picked.id RETURNING o.*
  )
  SELECT m.id, m.tenant_id, m.action, q.qss_order_id, c.base_url, c.api_key_enc
  FROM marked m JOIN public.qss_orders q ON q.id = m.qss_order_id
  JOIN public.qss_connections c ON c.tenant_id = m.tenant_id AND c.writeback AND c.status <> 'paused';
END;
$$;

-- ---------------------------------------------------------------------------
-- M9. Reclamo atómico de notificaciones por correo (evita duplicados en ejecuciones concurrentes).
-- ---------------------------------------------------------------------------
ALTER TABLE public.notifications ADD COLUMN email_claimed_at timestamptz;
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_email_state_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_email_state_check
  CHECK (email_state IN ('pending', 'sending', 'sent', 'skipped', 'failed'));

CREATE FUNCTION public.email_notifications_claim(p_limit int DEFAULT 500)
RETURNS TABLE (id uuid, user_id uuid, title text, body text, email_attempts int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Lo que la persona ya leyó en la app no necesita correo.
  UPDATE public.notifications
     SET email_state = 'skipped', email_claimed_at = NULL
   WHERE email_state = 'pending' AND read_at IS NOT NULL;

  RETURN QUERY
  WITH picked AS (
    SELECT n.id FROM public.notifications n
     WHERE n.read_at IS NULL AND n.email_attempts < 5
       AND (
         (n.email_state = 'pending' AND n.created_at < now() - interval '1 minute')
         OR (n.email_state = 'sending' AND n.email_claimed_at < now() - interval '15 minutes')
       )
     ORDER BY n.created_at LIMIT greatest(1, least(p_limit, 500)) FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notifications n
     SET email_state = 'sending', email_claimed_at = now()
    FROM picked
   WHERE n.id = picked.id
  RETURNING n.id, n.user_id, n.title, n.body, n.email_attempts;
END;
$$;
REVOKE ALL ON FUNCTION public.email_notifications_claim(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_notifications_claim(int) TO service_role;
