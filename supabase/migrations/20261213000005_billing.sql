-- QSS Communication · Fase 4: planes, suscripciones, límites y consola del operador.
-- El cobro lo hace Stripe; aquí vive el estado de la suscripción y se hacen cumplir los límites en la base de datos.

-- ---------------------------------------------------------------------------
-- Planes (los límites son datos, no código; el precio vive en Stripe)
-- ---------------------------------------------------------------------------
CREATE TABLE public.plans (
  code            text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  name            text NOT NULL,
  max_externals   int  NOT NULL CHECK (max_externals > 0),
  sort_order      int  NOT NULL DEFAULT 0,
  purchasable     boolean NOT NULL DEFAULT true,
  stripe_price_id text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- Límites provisionales: "externos activos" = personas externas con acceso activo. Ajustar con el operador.
INSERT INTO public.plans (code, name, max_externals, sort_order, purchasable) VALUES
  ('trial',   'Prueba',  25,  0, false),
  ('starter', 'Starter', 25,  1, true),
  ('growth',  'Growth',  100, 2, true),
  ('scale',   'Scale',   500, 3, true);

CREATE TABLE public.subscriptions (
  tenant_id              uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  plan_code              text NOT NULL REFERENCES public.plans(code) DEFAULT 'trial',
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
CREATE TRIGGER trg_subscriptions_touch BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- Registro de eventos de Stripe ya procesados (idempotencia). Solo lo toca el servidor.
CREATE TABLE public.stripe_events (
  id          text PRIMARY KEY,
  type        text NOT NULL,
  outcome     text,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- Operadores del producto (tú). Se dan de alta solo por SQL con clave de servicio; ningún cliente puede leer ni escribir esta tabla.
CREATE TABLE public.platform_operators (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Estado de la suscripción de cada empresa
-- ---------------------------------------------------------------------------
-- Toda empresa nueva nace con 14 días de prueba.
CREATE FUNCTION public.start_trial()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.subscriptions (tenant_id, plan_code, status, trial_ends_at)
  VALUES (NEW.id, 'trial', 'trialing', now() + interval '14 days')
  ON CONFLICT (tenant_id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- Empresas que ya existían antes de esta migración.
INSERT INTO public.subscriptions (tenant_id, plan_code, status, trial_ends_at)
SELECT id, 'trial', 'trialing', now() + interval '14 days' FROM public.tenants
ON CONFLICT (tenant_id) DO NOTHING;

CREATE TRIGGER trg_tenants_start_trial AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.start_trial();

-- 'full' = se puede crear y cambiar datos. 'restricted' = solo consultar (no se crean datos nuevos).
CREATE FUNCTION public.tenant_access(p_tenant uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN s.status = 'active' THEN 'full'
      WHEN s.status = 'trialing' AND s.trial_ends_at > now() THEN 'full'
      WHEN s.status = 'past_due' AND s.grace_ends_at > now() THEN 'full'
      WHEN s.status = 'canceled' AND s.current_period_end > now() THEN 'full'
      ELSE 'restricted' END
    FROM public.subscriptions s WHERE s.tenant_id = p_tenant
  ), 'restricted');
$$;

CREATE FUNCTION public.external_seats_used(p_tenant uuid)
RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM public.external_members m
  JOIN public.external_companies c ON c.id = m.external_company_id
  WHERE m.tenant_id = p_tenant AND m.status = 'active';
$$;

CREATE FUNCTION public.external_seats_max(p_tenant uuid)
RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT p.max_externals FROM public.subscriptions s JOIN public.plans p ON p.code = s.plan_code WHERE s.tenant_id = p_tenant), 0);
$$;

-- Bloquea crear datos nuevos cuando la suscripción no está al corriente.
CREATE FUNCTION public.enforce_tenant_writable()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.tenant_access(NEW.tenant_id) <> 'full' THEN
    RAISE EXCEPTION 'La suscripción no está activa: no se pueden crear datos nuevos. Renueva tu plan para continuar.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

-- Límite de externos activos del plan.
CREATE FUNCTION public.enforce_external_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_used    int;
  v_pending int := 0;
  v_max     int := public.external_seats_max(NEW.tenant_id);
BEGIN
  IF TG_TABLE_NAME = 'invitations' THEN
    -- Las invitaciones pendientes ya reservan un lugar.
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

CREATE TRIGGER trg_writable_external_companies BEFORE INSERT ON public.external_companies FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_external_members   BEFORE INSERT ON public.external_members   FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_invitations        BEFORE INSERT ON public.invitations        FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_documents          BEFORE INSERT ON public.external_documents FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_document_types     BEFORE INSERT ON public.document_types     FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_threads            BEFORE INSERT ON public.threads            FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_messages           BEFORE INSERT ON public.messages           FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_announcements      BEFORE INSERT ON public.announcements      FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

CREATE TRIGGER trg_limit_external_members BEFORE INSERT ON public.external_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_external_limit();
CREATE TRIGGER trg_limit_external_reactivate BEFORE UPDATE OF status ON public.external_members
  FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status <> 'active') EXECUTE FUNCTION public.enforce_external_limit();
CREATE TRIGGER trg_limit_external_invitations BEFORE INSERT ON public.invitations
  FOR EACH ROW WHEN (NEW.kind = 'external') EXECUTE FUNCTION public.enforce_external_limit();

-- Refleja el estado de la suscripción en tenants.status (informativo).
CREATE FUNCTION public.mirror_tenant_status()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.tenants SET status = CASE NEW.status
    WHEN 'trialing' THEN 'trial' WHEN 'active' THEN 'active' WHEN 'past_due' THEN 'past_due'
    WHEN 'canceled' THEN 'cancelled' ELSE 'suspended' END
  WHERE id = NEW.tenant_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_subscriptions_mirror AFTER INSERT OR UPDATE OF status ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.mirror_tenant_status();

-- Resumen para la pantalla «Plan y facturación» (lo ve todo el personal de la empresa).
CREATE FUNCTION public.billing_overview(p_tenant uuid)
RETURNS TABLE (
  plan_code text, plan_name text, status text, access text, trial_ends_at timestamptz,
  current_period_end timestamptz, grace_ends_at timestamptz, cancel_at_period_end boolean,
  max_externals int, used_externals int, can_manage boolean, has_billing boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.plan_code, p.name, s.status, public.tenant_access(s.tenant_id), s.trial_ends_at,
         s.current_period_end, s.grace_ends_at, s.cancel_at_period_end,
         p.max_externals, public.external_seats_used(s.tenant_id),
         public.has_tenant_role(s.tenant_id, ARRAY['admin']), s.stripe_customer_id IS NOT NULL
  FROM public.subscriptions s JOIN public.plans p ON p.code = s.plan_code
  WHERE s.tenant_id = p_tenant AND public.is_tenant_member(p_tenant);
$$;

-- ---------------------------------------------------------------------------
-- Eventos de Stripe (solo service_role). Idempotente y tolerante a eventos fuera de orden.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.apply_billing_event(
  p_event_id text, p_type text, p_created timestamptz,
  p_tenant uuid, p_customer text, p_subscription text, p_patch jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_rows   int;
  v_tenant uuid := p_tenant;
  v_sub    public.subscriptions%ROWTYPE;
  v_status text;
  v_plan   text;
  v_outcome text;
BEGIN
  INSERT INTO public.stripe_events (id, type) VALUES (p_event_id, p_type) ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN 'duplicate';
  END IF;

  IF v_tenant IS NULL AND p_subscription IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_subscription_id = p_subscription;
  END IF;
  IF v_tenant IS NULL AND p_customer IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_customer_id = p_customer;
  END IF;
  SELECT * INTO v_sub FROM public.subscriptions WHERE tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.stripe_events SET outcome = 'unknown_tenant' WHERE id = p_event_id;
    RETURN 'unknown_tenant';
  END IF;

  -- Una empresa no puede quedar enlazada a la suscripción o cliente de Stripe de otra. Solo se acepta una
  -- suscripción distinta si la anterior ya estaba cancelada (por ejemplo, al volver a contratar).
  IF (v_sub.stripe_subscription_id IS NOT NULL AND p_subscription IS NOT NULL AND v_sub.stripe_subscription_id <> p_subscription
      AND v_sub.status <> 'canceled')
     OR (p_customer IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_customer_id = p_customer AND o.tenant_id <> v_tenant))
     OR (p_subscription IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_subscription_id = p_subscription AND o.tenant_id <> v_tenant))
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
     OR (v_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = v_plan)) THEN
    UPDATE public.stripe_events SET outcome = 'invalid' WHERE id = p_event_id;
    RETURN 'invalid';
  END IF;
  -- Un operador puede suspender a mano: un evento de pago no levanta esa suspensión.
  IF v_sub.status = 'suspended' AND v_status IS NOT NULL THEN
    v_status := NULL;
  END IF;

  UPDATE public.subscriptions SET
    plan_code = COALESCE(v_plan, plan_code),
    status = COALESCE(v_status, status),
    current_period_end = CASE WHEN p_patch ? 'current_period_end' THEN (p_patch ->> 'current_period_end')::timestamptz ELSE current_period_end END,
    cancel_at_period_end = CASE WHEN p_patch ? 'cancel_at_period_end' THEN (p_patch ->> 'cancel_at_period_end')::boolean ELSE cancel_at_period_end END,
    grace_ends_at = CASE
      WHEN v_status = 'past_due' AND status <> 'past_due' THEN p_created + make_interval(days => COALESCE((p_patch ->> 'grace_days')::int, 7))
      WHEN v_status IN ('active', 'trialing', 'canceled') THEN NULL
      ELSE grace_ends_at END,
    stripe_customer_id = COALESCE(p_customer, stripe_customer_id),
    stripe_subscription_id = COALESCE(p_subscription, stripe_subscription_id),
    last_event_at = p_created
  WHERE tenant_id = v_tenant;

  v_outcome := 'applied';
  UPDATE public.stripe_events SET outcome = v_outcome WHERE id = p_event_id;
  RETURN v_outcome;
END;
$$;

-- Vincula el cliente de Stripe a la empresa (al crear la sesión de pago).
CREATE FUNCTION public.set_stripe_customer(p_tenant uuid, p_customer text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.subscriptions SET stripe_customer_id = p_customer WHERE tenant_id = p_tenant AND stripe_customer_id IS NULL;
$$;

-- ---------------------------------------------------------------------------
-- Consola del operador
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.is_platform_operator()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_operators WHERE user_id = auth.uid());
$$;

CREATE FUNCTION public.operator_overview()
RETURNS TABLE (
  tenant_id uuid, name text, slug text, created_at timestamptz, plan_code text, status text, access text,
  trial_ends_at timestamptz, current_period_end timestamptz, externals_active int, companies int, staff int
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT t.id, t.name, t.slug, t.created_at, s.plan_code, s.status, public.tenant_access(t.id), s.trial_ends_at, s.current_period_end,
         public.external_seats_used(t.id),
         (SELECT count(*)::int FROM public.external_companies c WHERE c.tenant_id = t.id),
         (SELECT count(*)::int FROM public.tenant_members m WHERE m.tenant_id = t.id)
  FROM public.tenants t JOIN public.subscriptions s ON s.tenant_id = t.id
  ORDER BY t.created_at DESC;
END;
$$;

CREATE FUNCTION public.operator_update_subscription(
  p_tenant uuid, p_plan text, p_status text, p_trial_ends timestamptz, p_note text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  IF char_length(trim(coalesce(p_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Anota el motivo del cambio' USING ERRCODE = '22023';
  END IF;
  IF p_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = p_plan) THEN
    RAISE EXCEPTION 'Plan inexistente' USING ERRCODE = '22023';
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('trialing', 'active', 'past_due', 'canceled', 'suspended') THEN
    RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE public.subscriptions SET
    plan_code = COALESCE(p_plan, plan_code),
    status = COALESCE(p_status, status),
    trial_ends_at = COALESCE(p_trial_ends, trial_ends_at),
    grace_ends_at = CASE WHEN p_status IN ('active', 'trialing', 'canceled', 'suspended') THEN NULL ELSE grace_ends_at END
  WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa no encontrada' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, auth.uid(), 'operator.subscription_updated', 'subscription', p_tenant::text,
          jsonb_build_object('plan', p_plan, 'status', p_status, 'trial_ends_at', p_trial_ends, 'note', left(trim(p_note), 300)));
END;
$$;

CREATE FUNCTION public.operator_list_plans()
RETURNS TABLE (code text, name text, max_externals int, purchasable boolean, stripe_price_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT p.code, p.name, p.max_externals, p.purchasable, p.stripe_price_id FROM public.plans p ORDER BY p.sort_order;
END;
$$;

CREATE FUNCTION public.operator_update_plan(p_code text, p_max_externals int, p_price_id text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  IF p_max_externals IS NOT NULL AND p_max_externals < 1 THEN
    RAISE EXCEPTION 'El límite debe ser al menos 1' USING ERRCODE = '22023';
  END IF;
  IF p_price_id IS NOT NULL AND p_price_id !~ '^price_[A-Za-z0-9]+$' THEN
    RAISE EXCEPTION 'El identificador de precio de Stripe debe empezar con price_' USING ERRCODE = '22023';
  END IF;
  UPDATE public.plans SET max_externals = COALESCE(p_max_externals, max_externals),
    stripe_price_id = CASE WHEN p_price_id IS NULL THEN stripe_price_id ELSE p_price_id END
  WHERE code = p_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plan inexistente' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS y privilegios
-- ---------------------------------------------------------------------------
ALTER TABLE public.plans              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans              FORCE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_events      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.platform_operators FORCE ROW LEVEL SECURITY;

CREATE POLICY plans_select ON public.plans FOR SELECT TO authenticated USING (true);
CREATE POLICY subscriptions_select ON public.subscriptions FOR SELECT TO authenticated USING (public.is_tenant_member(tenant_id));
-- stripe_events y platform_operators: sin políticas = ningún cliente puede leer ni escribir.

REVOKE ALL ON public.plans, public.subscriptions, public.stripe_events, public.platform_operators FROM PUBLIC, anon, authenticated;
GRANT SELECT (code, name, max_externals, sort_order, purchasable) ON public.plans TO authenticated;
GRANT SELECT (tenant_id, plan_code, status, trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end) ON public.subscriptions TO authenticated;

REVOKE ALL ON FUNCTION public.start_trial(), public.enforce_tenant_writable(), public.enforce_external_limit(),
  public.mirror_tenant_status(), public.tenant_access(uuid), public.external_seats_used(uuid), public.external_seats_max(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_overview(uuid), public.is_platform_operator(), public.operator_overview(),
  public.operator_update_subscription(uuid, text, text, timestamptz, text), public.operator_list_plans(),
  public.operator_update_plan(text, int, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.billing_overview(uuid), public.is_platform_operator(), public.operator_overview(),
  public.operator_update_subscription(uuid, text, text, timestamptz, text), public.operator_list_plans(),
  public.operator_update_plan(text, int, text) TO authenticated;
REVOKE ALL ON FUNCTION public.apply_billing_event(text, text, timestamptz, uuid, text, text, jsonb),
  public.set_stripe_customer(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_billing_event(text, text, timestamptz, uuid, text, text, jsonb),
  public.set_stripe_customer(uuid, text) TO service_role;
