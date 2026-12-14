-- QSS Communication · Migración 29: Cuentas de contratista externo (B), planes contratista,
-- vínculos multi-cliente (A ⇄ B) y flujo de mantenimiento externo (aceptar/rechazar OT, tipo y equipo).
-- 100% compatible con empresas externas existentes sin cuenta propia.

-- ---------------------------------------------------------------------------
-- 1. Audiencia y límite de clientes en planes + planes contratista (más baratos)
-- ---------------------------------------------------------------------------
ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'tenant'
    CHECK (audience IN ('tenant', 'contractor')),
  ADD COLUMN IF NOT EXISTS max_clients int
    CHECK (max_clients IS NULL OR max_clients > 0);

INSERT INTO public.plans (code, name, max_externals, sort_order, purchasable, audience, max_clients) VALUES
  ('contractor_trial', 'Prueba contratista',  5, 10, false, 'contractor', 3),
  ('contractor_basic', 'Contratista Básico', 10, 11, true,  'contractor', 5),
  ('contractor_pro',   'Contratista Pro',    50, 12, true,  'contractor', 25)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Cuenta propia del contratista (B), miembros, vínculos A ⇄ B y suscripción
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contractors (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 160),
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  tax_id     text NOT NULL DEFAULT '' CHECK (char_length(tax_id) <= 60),
  owner_id   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status     text NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'past_due', 'cancelled', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_contractors_updated_at BEFORE UPDATE ON public.contractors
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.contractor_members (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES public.contractors(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('ext_admin', 'ext_technician', 'ext_viewer')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contractor_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_contractor_members_user ON public.contractor_members(user_id);
CREATE INDEX IF NOT EXISTS idx_contractor_members_contractor ON public.contractor_members(contractor_id);

ALTER TABLE public.external_companies
  ADD COLUMN IF NOT EXISTS contractor_id uuid REFERENCES public.contractors(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_external_companies_contractor ON public.external_companies(contractor_id)
  WHERE contractor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.contractor_links (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contractor_id       uuid NOT NULL REFERENCES public.contractors(id) ON DELETE CASCADE,
  external_company_id uuid REFERENCES public.external_companies(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'paused', 'revoked')),
  created_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, contractor_id)
);
CREATE INDEX IF NOT EXISTS idx_contractor_links_contractor ON public.contractor_links(contractor_id, status);
CREATE INDEX IF NOT EXISTS idx_contractor_links_tenant ON public.contractor_links(tenant_id, status);
CREATE TRIGGER trg_contractor_links_updated_at BEFORE UPDATE ON public.contractor_links
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.contractor_subscriptions (
  contractor_id          uuid PRIMARY KEY REFERENCES public.contractors(id) ON DELETE CASCADE,
  plan_code              text NOT NULL REFERENCES public.plans(code) DEFAULT 'contractor_trial',
  status                 text NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'canceled', 'suspended')),
  trial_ends_at          timestamptz,
  current_period_end     timestamptz,
  grace_ends_at          timestamptz,
  cancel_at_period_end   boolean NOT NULL DEFAULT false,
  stripe_customer_id     text UNIQUE,
  stripe_subscription_id text UNIQUE,
  last_event_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_contractor_subs_updated_at BEFORE UPDATE ON public.contractor_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE FUNCTION public.mirror_contractor_status()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.contractors SET status = CASE NEW.status
    WHEN 'trialing' THEN 'trial' WHEN 'active' THEN 'active' WHEN 'past_due' THEN 'past_due'
    WHEN 'canceled' THEN 'cancelled' ELSE 'suspended' END
  WHERE id = NEW.contractor_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_contractor_subs_mirror AFTER INSERT OR UPDATE OF status ON public.contractor_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.mirror_contractor_status();

-- ---------------------------------------------------------------------------
-- 3. Helpers de membresía y acceso del contratista
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.is_contractor_member(p_contractor uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.contractor_members
    WHERE contractor_id = p_contractor AND user_id = auth.uid() AND status = 'active'
  );
$$;

CREATE FUNCTION public.has_contractor_role(p_contractor uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.contractor_members
    WHERE contractor_id = p_contractor AND user_id = auth.uid() AND status = 'active' AND role = ANY(p_roles)
  );
$$;

CREATE FUNCTION public.contractor_access(p_contractor uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN s.status = 'active' THEN 'full'
    WHEN s.status = 'trialing' AND (s.trial_ends_at IS NULL OR s.trial_ends_at > now()) THEN 'full'
    WHEN s.status = 'past_due' AND s.grace_ends_at IS NOT NULL AND s.grace_ends_at > now() THEN 'full'
    WHEN s.status = 'canceled' AND s.current_period_end IS NOT NULL AND s.current_period_end > now() THEN 'full'
    ELSE 'restricted'
  END
  FROM public.contractor_subscriptions s WHERE s.contractor_id = p_contractor;
$$;

-- ---------------------------------------------------------------------------
-- 4. RPCs del contratista (crear cuenta, vincular cliente A, gestionar vínculo)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.create_contractor(p_name text, p_slug text, p_tax_id text DEFAULT '')
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_id   uuid;
  v_name text := trim(coalesce(p_name, ''));
  v_slug text := lower(trim(coalesce(p_slug, '')));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  IF char_length(v_name) < 2 OR char_length(v_name) > 160 THEN
    RAISE EXCEPTION 'El nombre debe tener entre 2 y 160 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}$' THEN
    RAISE EXCEPTION 'Identificador inválido.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.contractors (name, slug, tax_id, owner_id)
  VALUES (v_name, v_slug, left(trim(coalesce(p_tax_id, '')), 60), v_uid)
  RETURNING id INTO v_id;

  INSERT INTO public.contractor_members (contractor_id, user_id, role, status)
  VALUES (v_id, v_uid, 'ext_admin', 'active');

  INSERT INTO public.contractor_subscriptions (contractor_id, plan_code, status, trial_ends_at)
  VALUES (v_id, 'contractor_trial', 'trialing', now() + interval '14 days');

  RETURN v_id;
END;
$$;

CREATE FUNCTION public.link_contractor_company(p_contractor uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_tenant  uuid;
  v_max     int;
  v_used    int;
  v_link_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'Empresa externa no encontrada.' USING ERRCODE = 'P0002'; END IF;

  -- Puede vincular un responsable de B que también es ext_admin en la ficha de A, o un admin/coordinator de A.
  IF NOT (
    (public.has_contractor_role(p_contractor, ARRAY['ext_admin']) AND public.external_role(p_company) = 'ext_admin')
    OR public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator'])
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para vincular esta empresa.' USING ERRCODE = '42501';
  END IF;

  IF public.contractor_access(p_contractor) <> 'full' THEN
    RAISE EXCEPTION 'Tu plan de contratista no está activo. Renueva tu plan para vincular más clientes.' USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(p.max_clients, 3) INTO v_max
  FROM public.contractor_subscriptions s JOIN public.plans p ON p.code = s.plan_code
  WHERE s.contractor_id = p_contractor;

  SELECT count(*) INTO v_used
  FROM public.contractor_links
  WHERE contractor_id = p_contractor AND status = 'active' AND tenant_id <> v_tenant;

  IF v_used >= v_max THEN
    RAISE EXCEPTION 'Llegaste al límite de tu plan contratista (% clientes activos). Cambia de plan para agregar más.', v_max USING ERRCODE = '53400';
  END IF;

  UPDATE public.external_companies SET contractor_id = p_contractor WHERE id = p_company;

  INSERT INTO public.contractor_links (tenant_id, contractor_id, external_company_id, status, created_by)
  VALUES (v_tenant, p_contractor, p_company, 'active', v_uid)
  ON CONFLICT (tenant_id, contractor_id) DO UPDATE
    SET external_company_id = EXCLUDED.external_company_id, status = 'active', updated_at = now()
  RETURNING id INTO v_link_id;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_tenant, v_uid, 'contractor.linked', 'contractor_link', v_link_id::text,
          jsonb_build_object('contractor_id', p_contractor, 'external_company_id', p_company));

  RETURN v_link_id;
END;
$$;

CREATE FUNCTION public.set_contractor_link_status(p_link uuid, p_status text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_link public.contractor_links;
BEGIN
  IF p_status NOT IN ('active', 'paused', 'revoked') THEN
    RAISE EXCEPTION 'Estado de vínculo inválido.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_link FROM public.contractor_links WHERE id = p_link;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vínculo no encontrado.' USING ERRCODE = 'P0002'; END IF;
  IF NOT (
    public.has_tenant_role(v_link.tenant_id, ARRAY['admin', 'coordinator'])
    OR public.has_contractor_role(v_link.contractor_id, ARRAY['ext_admin'])
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para cambiar este vínculo.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.contractor_links SET status = p_status, updated_at = now() WHERE id = p_link;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_link.tenant_id, auth.uid(), 'contractor.link_status', 'contractor_link', p_link::text,
          jsonb_build_object('status', p_status));
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Facturación del contratista (resumen + Stripe webhook/customer)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.contractor_billing_overview(p_contractor uuid)
RETURNS TABLE (
  plan_code text, plan_name text, status text, access text, trial_ends_at timestamptz,
  current_period_end timestamptz, grace_ends_at timestamptz, cancel_at_period_end boolean,
  max_technicians int, used_technicians int, max_clients int, used_clients int,
  can_manage boolean, has_billing boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.plan_code, p.name, s.status, public.contractor_access(s.contractor_id), s.trial_ends_at,
         s.current_period_end, s.grace_ends_at, s.cancel_at_period_end,
         p.max_externals,
         (SELECT count(*)::int FROM public.contractor_members cm WHERE cm.contractor_id = s.contractor_id AND cm.status = 'active'),
         COALESCE(p.max_clients, 3),
         (SELECT count(*)::int FROM public.contractor_links cl WHERE cl.contractor_id = s.contractor_id AND cl.status = 'active'),
         public.has_contractor_role(s.contractor_id, ARRAY['ext_admin']),
         s.stripe_customer_id IS NOT NULL
  FROM public.contractor_subscriptions s JOIN public.plans p ON p.code = s.plan_code
  WHERE s.contractor_id = p_contractor AND public.is_contractor_member(p_contractor);
$$;

CREATE FUNCTION public.set_contractor_stripe_customer(p_contractor uuid, p_customer text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.contractor_subscriptions
  SET stripe_customer_id = p_customer, updated_at = now()
  WHERE contractor_id = p_contractor AND stripe_customer_id IS NULL;
$$;

CREATE FUNCTION public.apply_contractor_billing_event(
  p_event_id text, p_type text, p_created timestamptz,
  p_contractor uuid, p_customer text, p_subscription text, p_patch jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_rows       int;
  v_contractor uuid := p_contractor;
  v_sub        public.contractor_subscriptions%ROWTYPE;
  v_status     text;
  v_plan       text;
BEGIN
  INSERT INTO public.stripe_events (id, type) VALUES (p_event_id, p_type) ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN 'duplicate';
  END IF;

  IF v_contractor IS NULL AND p_subscription IS NOT NULL THEN
    SELECT contractor_id INTO v_contractor FROM public.contractor_subscriptions WHERE stripe_subscription_id = p_subscription;
  END IF;
  IF v_contractor IS NULL AND p_customer IS NOT NULL THEN
    SELECT contractor_id INTO v_contractor FROM public.contractor_subscriptions WHERE stripe_customer_id = p_customer;
  END IF;
  SELECT * INTO v_sub FROM public.contractor_subscriptions WHERE contractor_id = v_contractor FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.stripe_events SET outcome = 'unknown_contractor' WHERE id = p_event_id;
    RETURN 'unknown_contractor';
  END IF;

  IF (v_sub.stripe_subscription_id IS NOT NULL AND p_subscription IS NOT NULL AND v_sub.stripe_subscription_id <> p_subscription
      AND v_sub.status <> 'canceled')
     OR (p_customer IS NOT NULL AND EXISTS (SELECT 1 FROM public.contractor_subscriptions o WHERE o.stripe_customer_id = p_customer AND o.contractor_id <> v_contractor))
     OR (p_subscription IS NOT NULL AND EXISTS (SELECT 1 FROM public.contractor_subscriptions o WHERE o.stripe_subscription_id = p_subscription AND o.contractor_id <> v_contractor))
     OR (v_sub.stripe_customer_id IS NOT NULL AND p_customer IS NOT NULL AND v_sub.stripe_customer_id <> p_customer) THEN
    UPDATE public.stripe_events SET outcome = 'mismatch' WHERE id = p_event_id;
    RETURN 'mismatch';
  END IF;

  IF v_sub.last_event_at IS NOT NULL AND p_created < v_sub.last_event_at THEN
    UPDATE public.stripe_events SET outcome = 'stale' WHERE id = p_event_id;
    RETURN 'stale';
  END IF;

  v_status := p_patch ->> 'status';
  v_plan := p_patch ->> 'plan_code';
  IF (v_status IS NOT NULL AND v_status NOT IN ('trialing', 'active', 'past_due', 'canceled', 'suspended'))
     OR (v_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = v_plan AND audience = 'contractor')) THEN
    UPDATE public.stripe_events SET outcome = 'invalid' WHERE id = p_event_id;
    RETURN 'invalid';
  END IF;

  IF v_sub.status = 'suspended' AND v_status IS NOT NULL THEN
    v_status := NULL;
  END IF;

  UPDATE public.contractor_subscriptions SET
    plan_code = COALESCE(v_plan, plan_code),
    status = COALESCE(v_status, status),
    stripe_customer_id = COALESCE(stripe_customer_id, p_customer),
    stripe_subscription_id = CASE WHEN p_subscription IS NOT NULL THEN p_subscription ELSE stripe_subscription_id END,
    current_period_end = CASE WHEN p_patch ? 'current_period_end' THEN NULLIF(p_patch ->> 'current_period_end', '')::timestamptz ELSE current_period_end END,
    cancel_at_period_end = COALESCE((p_patch ->> 'cancel_at_period_end')::boolean, cancel_at_period_end),
    grace_ends_at = CASE
      WHEN v_status = 'past_due' AND v_sub.status <> 'past_due' THEN now() + interval '7 days'
      WHEN v_status = 'active' THEN NULL
      ELSE grace_ends_at
    END,
    last_event_at = p_created,
    updated_at = now()
  WHERE contractor_id = v_contractor;

  UPDATE public.stripe_events SET outcome = 'applied' WHERE id = p_event_id;
  RETURN 'applied';
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Órdenes de mantenimiento externo: aceptar/rechazar, tipo y equipo
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_requests
  ADD COLUMN IF NOT EXISTS offer_status text NOT NULL DEFAULT 'accepted'
    CHECK (offer_status IN ('pending', 'accepted', 'declined')),
  ADD COLUMN IF NOT EXISTS declined_reason text NOT NULL DEFAULT ''
    CHECK (char_length(declined_reason) <= 500),
  ADD COLUMN IF NOT EXISTS maintenance_kind text NOT NULL DEFAULT 'general'
    CHECK (maintenance_kind IN ('general', 'corrective', 'preventive')),
  ADD COLUMN IF NOT EXISTS equipment_label text NOT NULL DEFAULT ''
    CHECK (char_length(equipment_label) <= 260);

-- Al ofrecer una OT desde QSS: guarda tipo (preventivo/correctivo), equipo y queda pendiente de aceptación.
CREATE OR REPLACE FUNCTION public.offer_qss_order(p_order uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o public.qss_orders;
  v_work uuid;
  v_priority text;
  v_kind text;
  v_title text;
  v_location text;
  v_equip text;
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
  v_kind := CASE
    WHEN lower(o.order_type) ~ '(preventiv|pm)' THEN 'preventive'
    WHEN lower(o.order_type) ~ '(correctiv|cm|emerg|falla)' THEN 'corrective'
    ELSE 'general'
  END;
  v_title := left(btrim(COALESCE(NULLIF(btrim(o.title), ''), 'OT ' || o.folio)), 160);
  IF char_length(v_title) < 3 THEN v_title := left('OT ' || COALESCE(NULLIF(o.folio, ''), v_title, 'QSS'), 160); END IF;
  v_equip := trim(both ' ' from o.equipment_code || ' ' || o.equipment_name);
  v_location := left(v_equip, 200);

  v_work := public.create_work_request(
    p_company, v_title,
    left(trim(both ' ' from 'Orden ' || o.folio || CASE WHEN o.order_type <> '' THEN ' · ' || o.order_type ELSE '' END), 4000),
    v_location, v_priority, NULL, ARRAY[]::text[], left(o.folio, 80)
  );

  UPDATE public.work_requests
  SET qss_order_id = o.id,
      offer_status = 'pending',
      maintenance_kind = v_kind,
      equipment_label = left(v_equip, 260)
  WHERE id = v_work;

  UPDATE public.qss_orders SET work_request_id = v_work, updated_at = now() WHERE id = o.id;
  RETURN v_work;
END;
$$;

CREATE FUNCTION public.set_work_maintenance_meta(p_request uuid, p_kind text, p_equipment text, p_offer_pending boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
BEGIN
  IF p_kind NOT IN ('general', 'corrective', 'preventive') THEN
    RAISE EXCEPTION 'Tipo de mantenimiento inválido.' USING ERRCODE = '22023';
  END IF;
  SELECT tenant_id INTO v_tenant FROM public.work_requests WHERE id = p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para actualizar esta solicitud.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.work_requests
  SET maintenance_kind = p_kind,
      equipment_label = left(trim(coalesce(p_equipment, '')), 260),
      offer_status = CASE WHEN p_offer_pending THEN 'pending' ELSE offer_status END,
      updated_at = now()
  WHERE id = p_request;
END;
$$;

CREATE FUNCTION public.accept_work_offer(p_request uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_w public.work_requests;
BEGIN
  SELECT * INTO v_w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF public.external_role(v_w.external_company_id) NOT IN ('ext_admin', 'ext_technician') THEN
    RAISE EXCEPTION 'No tienes permiso para aceptar esta orden.' USING ERRCODE = '42501';
  END IF;
  IF v_w.status IN ('completed', 'canceled') THEN
    RAISE EXCEPTION 'Esta orden ya está cerrada.' USING ERRCODE = '55000';
  END IF;
  IF v_w.offer_status = 'accepted' THEN
    RETURN;
  END IF;

  UPDATE public.work_requests
  SET offer_status = 'accepted', declined_reason = '', updated_at = now()
  WHERE id = p_request;

  PERFORM public.work_log(p_request, v_w.tenant_id, 'offer_accepted', NULL, NULL, '');
  PERFORM public.work_notify_staff(v_w.tenant_id, 'Orden aceptada: ' || v_w.title, 'La empresa externa aceptó la orden de mantenimiento.', p_request);

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id)
  VALUES (v_w.tenant_id, auth.uid(), 'work.offer_accepted', 'work_request', p_request::text);
END;
$$;

CREATE FUNCTION public.decline_work_offer(p_request uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_w      public.work_requests;
  v_reason text := left(trim(coalesce(p_reason, '')), 500);
BEGIN
  IF char_length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Indica un motivo de rechazo (mínimo 3 caracteres).' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF public.external_role(v_w.external_company_id) <> 'ext_admin' THEN
    RAISE EXCEPTION 'Solo el responsable de la empresa externa puede rechazar una orden.' USING ERRCODE = '42501';
  END IF;
  IF v_w.status NOT IN ('open', 'assigned') THEN
    RAISE EXCEPTION 'Solo se puede rechazar una orden que aún no ha iniciado.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.work_requests
  SET offer_status = 'declined',
      declined_reason = v_reason,
      status = 'canceled',
      updated_at = now()
  WHERE id = p_request;

  -- Si vino de QSS, libera la OT para que el coordinador pueda ofrecerla a otro contratista.
  IF v_w.qss_order_id IS NOT NULL THEN
    UPDATE public.qss_orders SET work_request_id = NULL, updated_at = now()
    WHERE id = v_w.qss_order_id AND work_request_id = p_request;
  END IF;

  PERFORM public.work_log(p_request, v_w.tenant_id, 'offer_declined', NULL, NULL, v_reason);
  PERFORM public.work_notify_staff(v_w.tenant_id, 'Orden rechazada: ' || v_w.title, v_reason, p_request);

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_w.tenant_id, auth.uid(), 'work.offer_declined', 'work_request', p_request::text,
          jsonb_build_object('reason', v_reason));
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. RLS y permisos
-- ---------------------------------------------------------------------------
ALTER TABLE public.contractors              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_members       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_links         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractors              FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_members       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_links         FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_subscriptions FORCE ROW LEVEL SECURITY;

CREATE POLICY contractors_select ON public.contractors FOR SELECT TO authenticated
  USING (
    public.is_contractor_member(id)
    OR EXISTS (
      SELECT 1 FROM public.contractor_links cl
      WHERE cl.contractor_id = contractors.id AND public.is_tenant_member(cl.tenant_id)
    )
  );

CREATE POLICY contractor_members_select ON public.contractor_members FOR SELECT TO authenticated
  USING (public.is_contractor_member(contractor_id));

CREATE POLICY contractor_links_select ON public.contractor_links FOR SELECT TO authenticated
  USING (public.is_contractor_member(contractor_id) OR public.is_tenant_member(tenant_id));

CREATE POLICY contractor_subs_select ON public.contractor_subscriptions FOR SELECT TO authenticated
  USING (public.is_contractor_member(contractor_id));

REVOKE ALL ON public.contractors, public.contractor_members, public.contractor_links, public.contractor_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.contractors, public.contractor_members, public.contractor_links TO authenticated;
GRANT SELECT (contractor_id, plan_code, status, trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end)
  ON public.contractor_subscriptions TO authenticated;

REVOKE ALL ON FUNCTION
  public.mirror_contractor_status(),
  public.is_contractor_member(uuid),
  public.has_contractor_role(uuid, text[]),
  public.contractor_access(uuid),
  public.create_contractor(text, text, text),
  public.link_contractor_company(uuid, uuid),
  public.set_contractor_link_status(uuid, text),
  public.contractor_billing_overview(uuid),
  public.set_contractor_stripe_customer(uuid, text),
  public.apply_contractor_billing_event(text, text, timestamptz, uuid, text, text, jsonb),
  public.set_work_maintenance_meta(uuid, text, text, boolean),
  public.accept_work_offer(uuid),
  public.decline_work_offer(uuid, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.is_contractor_member(uuid),
  public.has_contractor_role(uuid, text[]),
  public.contractor_access(uuid),
  public.create_contractor(text, text, text),
  public.link_contractor_company(uuid, uuid),
  public.set_contractor_link_status(uuid, text),
  public.contractor_billing_overview(uuid),
  public.set_work_maintenance_meta(uuid, text, text, boolean),
  public.accept_work_offer(uuid),
  public.decline_work_offer(uuid, text)
TO authenticated;

GRANT EXECUTE ON FUNCTION
  public.set_contractor_stripe_customer(uuid, text),
  public.apply_contractor_billing_event(text, text, timestamptz, uuid, text, text, jsonb)
TO service_role;
