-- QSS Communication · Fase 6: integración con QSS (camino A, sin cambios en QSS).
-- QSS avisa por webhook firmado (OT creada/completada); el coordinador ofrece OT elegidas a una empresa externa;
-- al avanzar el trabajo, se escribe de vuelta en QSS con una clave API de escritura (opcional). Los secretos
-- se guardan CIFRADOS por el servidor y ningún rol del cliente puede leerlos.

CREATE TABLE public.qss_connections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  base_url          text NOT NULL CHECK (base_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'),
  api_key_enc       text NOT NULL,
  webhook_secret_enc text NOT NULL,
  writeback         boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'error', 'paused')),
  last_event_at     timestamptz,
  last_poll_at      timestamptz,
  last_error        text,
  created_by        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.qss_orders (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  qss_order_id   text NOT NULL CHECK (char_length(qss_order_id) BETWEEN 1 AND 120),
  folio          text NOT NULL DEFAULT '',
  title          text NOT NULL DEFAULT '',
  order_type     text NOT NULL DEFAULT '',
  priority       text NOT NULL DEFAULT '',
  equipment_code text NOT NULL DEFAULT '',
  equipment_name text NOT NULL DEFAULT '',
  state          text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'completed', 'closed')),
  completed_at   timestamptz,
  work_request_id uuid,
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, qss_order_id)
);
CREATE INDEX idx_qss_orders_tenant ON public.qss_orders(tenant_id, state, first_seen_at DESC);

ALTER TABLE public.work_requests ADD COLUMN qss_order_id uuid REFERENCES public.qss_orders(id) ON DELETE SET NULL;
ALTER TABLE public.qss_orders ADD CONSTRAINT qss_orders_work_request_fk FOREIGN KEY (work_request_id) REFERENCES public.work_requests(id) ON DELETE SET NULL;

CREATE TABLE public.qss_events (
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  delivery_id text NOT NULL CHECK (char_length(delivery_id) BETWEEN 1 AND 200),
  event_type  text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, delivery_id)
);

CREATE TABLE public.qss_outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  work_request_id uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  qss_order_id    uuid NOT NULL REFERENCES public.qss_orders(id) ON DELETE CASCADE,
  action          text NOT NULL CHECK (action IN ('start', 'complete')),
  state           text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'sent', 'failed')),
  attempts        int NOT NULL DEFAULT 0,
  next_try_at     timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  UNIQUE (work_request_id, action)
);

-- Cuando un trabajo ligado a QSS avanza, se encola la escritura de vuelta (solo si la conexión la permite).
CREATE FUNCTION public.qss_enqueue_writeback()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_action text;
BEGIN
  v_action := CASE
    WHEN NEW.status = 'in_progress' AND OLD.status = 'assigned' THEN 'start'
    WHEN NEW.status = 'completed' THEN 'complete'
  END;
  IF v_action IS NULL OR NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = NEW.tenant_id AND writeback AND status <> 'paused') THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action)
  VALUES (NEW.tenant_id, NEW.id, NEW.qss_order_id, v_action)
  ON CONFLICT (work_request_id, action) DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_qss_writeback AFTER UPDATE OF status ON public.work_requests
  FOR EACH ROW WHEN (NEW.qss_order_id IS NOT NULL AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.qss_enqueue_writeback();

-- ---------------------------------------------------------------------------
-- Funciones de servidor (solo service_role): el navegador nunca las llama.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.qss_connection_upsert(p_tenant uuid, p_base_url text, p_api_key_enc text, p_secret_enc text, p_writeback boolean, p_actor uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO public.qss_connections (tenant_id, base_url, api_key_enc, webhook_secret_enc, writeback, created_by)
  VALUES (p_tenant, p_base_url, p_api_key_enc, p_secret_enc, p_writeback, p_actor)
  ON CONFLICT (tenant_id) DO UPDATE SET base_url = EXCLUDED.base_url, api_key_enc = EXCLUDED.api_key_enc,
    webhook_secret_enc = EXCLUDED.webhook_secret_enc, writeback = EXCLUDED.writeback, status = 'active', last_error = NULL, updated_at = now()
  RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, p_actor, 'qss.connected', 'qss_connection', v_id::text, jsonb_build_object('base_url', p_base_url, 'writeback', p_writeback));
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.qss_connection_remove(p_tenant uuid, p_actor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.qss_connections WHERE tenant_id = p_tenant;
  DELETE FROM public.qss_outbox WHERE tenant_id = p_tenant AND state <> 'sent';
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id) VALUES (p_tenant, p_actor, 'qss.disconnected', 'qss_connection', p_tenant::text);
END;
$$;

CREATE FUNCTION public.qss_connection_for_webhook(p_id uuid)
RETURNS TABLE (tenant_id uuid, webhook_secret_enc text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.tenant_id, c.webhook_secret_enc, c.status FROM public.qss_connections c WHERE c.id = p_id;
$$;

CREATE FUNCTION public.qss_ingest(p_tenant uuid, p_delivery text, p_event text, p_data jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id text := NULLIF(trim(p_data ->> 'orderId'), '');
  v_state text;
  v_row public.qss_orders;
  v_completed timestamptz;
BEGIN
  IF p_event NOT IN ('work_order.created', 'work_order.completed', 'work_order.sync') OR v_id IS NULL OR char_length(v_id) > 120 THEN
    RETURN 'ignored';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = p_tenant) THEN
    RETURN 'ignored';
  END IF;
  INSERT INTO public.qss_events (tenant_id, delivery_id, event_type) VALUES (p_tenant, left(p_delivery, 200), p_event)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  v_state := CASE
    WHEN p_event = 'work_order.completed' THEN 'completed'
    WHEN p_data ->> 'status' = 'completed' THEN 'completed'
    WHEN p_data ->> 'status' IN ('cancelled', 'rejected') THEN 'closed'
    ELSE 'open' END;
  BEGIN
    v_completed := NULLIF(p_data ->> 'completedAt', '')::timestamptz;
  EXCEPTION WHEN others THEN v_completed := NULL;
  END;

  INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title, order_type, priority, equipment_code, equipment_name, state, completed_at)
  VALUES (p_tenant, v_id, left(coalesce(p_data ->> 'folio', ''), 60), left(coalesce(p_data ->> 'title', ''), 200),
          left(coalesce(p_data ->> 'orderType', ''), 40), left(coalesce(p_data ->> 'priority', ''), 40),
          left(coalesce(p_data ->> 'equipmentCode', ''), 60), left(coalesce(p_data ->> 'equipmentName', ''), 200),
          v_state, CASE WHEN v_state = 'completed' THEN coalesce(v_completed, now()) END)
  ON CONFLICT (tenant_id, qss_order_id) DO UPDATE SET
    folio = CASE WHEN EXCLUDED.folio <> '' THEN EXCLUDED.folio ELSE qss_orders.folio END,
    title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE qss_orders.title END,
    order_type = CASE WHEN EXCLUDED.order_type <> '' THEN EXCLUDED.order_type ELSE qss_orders.order_type END,
    priority = CASE WHEN EXCLUDED.priority <> '' THEN EXCLUDED.priority ELSE qss_orders.priority END,
    equipment_code = CASE WHEN EXCLUDED.equipment_code <> '' THEN EXCLUDED.equipment_code ELSE qss_orders.equipment_code END,
    equipment_name = CASE WHEN EXCLUDED.equipment_name <> '' THEN EXCLUDED.equipment_name ELSE qss_orders.equipment_name END,
    -- Una OT cerrada en QSS no se reabre por un evento atrasado.
    state = CASE WHEN qss_orders.state = 'open' THEN EXCLUDED.state ELSE qss_orders.state END,
    completed_at = COALESCE(qss_orders.completed_at, EXCLUDED.completed_at),
    updated_at = now()
  RETURNING * INTO v_row;

  UPDATE public.qss_connections SET last_event_at = now() WHERE tenant_id = p_tenant AND p_event <> 'work_order.sync';
  -- Si QSS la cerró por su lado mientras el externo sigue trabajando, se avisa al personal.
  IF v_row.state = 'completed' AND v_row.work_request_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.work_requests w WHERE w.id = v_row.work_request_id AND w.status NOT IN ('completed', 'canceled')) THEN
    PERFORM public.work_notify_staff(p_tenant, 'QSS marcó completada una OT en curso: ' || v_row.folio, v_row.title, v_row.work_request_id);
  END IF;
  RETURN 'applied';
END;
$$;

CREATE FUNCTION public.qss_poll_targets()
RETURNS TABLE (tenant_id uuid, base_url text, api_key_enc text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.tenant_id, c.base_url, c.api_key_enc FROM public.qss_connections c WHERE c.status <> 'paused';
$$;

CREATE FUNCTION public.qss_poll_result(p_tenant uuid, p_error text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.qss_connections SET last_poll_at = CASE WHEN p_error IS NULL THEN now() ELSE last_poll_at END,
    last_error = left(p_error, 300), status = CASE WHEN p_error IS NULL THEN 'active' ELSE 'error' END, updated_at = now()
  WHERE tenant_id = p_tenant AND status <> 'paused';
$$;

CREATE FUNCTION public.qss_outbox_claim(p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, action text, qss_order_id text, base_url text, api_key_enc text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH picked AS (
    SELECT o.id FROM public.qss_outbox o
    WHERE (o.state = 'pending' AND o.next_try_at <= now() AND o.attempts < 5)
       OR (o.state = 'sending' AND o.claimed_at < now() - interval '10 minutes' AND o.attempts < 5)
    ORDER BY o.created_at LIMIT greatest(1, least(p_limit, 50)) FOR UPDATE SKIP LOCKED
  ), marked AS (
    UPDATE public.qss_outbox o SET state = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM picked WHERE o.id = picked.id RETURNING o.*
  )
  SELECT m.id, m.tenant_id, m.action, q.qss_order_id, c.base_url, c.api_key_enc
  FROM marked m JOIN public.qss_orders q ON q.id = m.qss_order_id
  JOIN public.qss_connections c ON c.tenant_id = m.tenant_id AND c.writeback;
$$;

CREATE FUNCTION public.qss_outbox_result(p_id uuid, p_error text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.qss_outbox SET
    state = CASE WHEN p_error IS NULL THEN 'sent' WHEN attempts >= 5 THEN 'failed' ELSE 'pending' END,
    sent_at = CASE WHEN p_error IS NULL THEN now() END,
    last_error = left(p_error, 300),
    next_try_at = now() + (attempts * interval '15 minutes'),
    claimed_at = NULL
  WHERE id = p_id;
$$;

-- ---------------------------------------------------------------------------
-- Acción del personal: ofrecer una OT de QSS a una empresa externa.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.offer_qss_order(p_order uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o public.qss_orders;
  v_work uuid;
  v_priority text;
BEGIN
  SELECT * INTO o FROM public.qss_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OT no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para ofrecer OT' USING ERRCODE = '42501';
  END IF;
  IF o.state <> 'open' THEN RAISE EXCEPTION 'Esa OT ya está cerrada en QSS' USING ERRCODE = '55000'; END IF;
  IF o.work_request_id IS NOT NULL THEN RAISE EXCEPTION 'Esa OT ya fue ofrecida' USING ERRCODE = '55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = o.tenant_id) THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;
  v_priority := CASE lower(o.priority) WHEN 'critical' THEN 'urgent' WHEN 'urgent' THEN 'urgent' WHEN 'high' THEN 'high' WHEN 'low' THEN 'low' ELSE 'normal' END;
  v_work := public.create_work_request(p_company, coalesce(nullif(o.title, ''), 'OT ' || o.folio),
    trim(both ' ' from 'Orden ' || o.folio || CASE WHEN o.order_type <> '' THEN ' · ' || o.order_type ELSE '' END),
    trim(both ' ' from o.equipment_code || ' ' || o.equipment_name), v_priority, NULL, ARRAY[]::text[], o.folio);
  UPDATE public.work_requests SET qss_order_id = o.id WHERE id = v_work;
  UPDATE public.qss_orders SET work_request_id = v_work, updated_at = now() WHERE id = o.id;
  RETURN v_work;
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS y permisos
-- ---------------------------------------------------------------------------
ALTER TABLE public.qss_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_outbox      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_connections FORCE ROW LEVEL SECURITY;
ALTER TABLE public.qss_orders      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.qss_events      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.qss_outbox      FORCE ROW LEVEL SECURITY;

CREATE POLICY qss_connections_select ON public.qss_connections FOR SELECT TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']));
CREATE POLICY qss_orders_select ON public.qss_orders FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY qss_outbox_select ON public.qss_outbox FOR SELECT TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']));

REVOKE ALL ON public.qss_connections, public.qss_orders, public.qss_events, public.qss_outbox FROM PUBLIC, anon, authenticated;
-- Sin api_key_enc ni webhook_secret_enc: los secretos cifrados nunca salen de la base hacia el navegador.
GRANT SELECT (id, tenant_id, base_url, writeback, status, last_event_at, last_poll_at, last_error, created_at) ON public.qss_connections TO authenticated;
GRANT SELECT ON public.qss_orders TO authenticated;
GRANT SELECT (id, tenant_id, work_request_id, action, state, attempts, last_error, created_at, sent_at) ON public.qss_outbox TO authenticated;

REVOKE ALL ON FUNCTION public.qss_enqueue_writeback(),
  public.qss_connection_upsert(uuid, text, text, text, boolean, uuid), public.qss_connection_remove(uuid, uuid),
  public.qss_connection_for_webhook(uuid), public.qss_ingest(uuid, text, text, jsonb),
  public.qss_poll_targets(), public.qss_poll_result(uuid, text),
  public.qss_outbox_claim(int), public.qss_outbox_result(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.qss_connection_upsert(uuid, text, text, text, boolean, uuid), public.qss_connection_remove(uuid, uuid),
  public.qss_connection_for_webhook(uuid), public.qss_ingest(uuid, text, text, jsonb),
  public.qss_poll_targets(), public.qss_poll_result(uuid, text),
  public.qss_outbox_claim(int), public.qss_outbox_result(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.offer_qss_order(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offer_qss_order(uuid, uuid) TO authenticated;
