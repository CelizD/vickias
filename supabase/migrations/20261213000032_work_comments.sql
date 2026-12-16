-- QSS Communication · Migración 32: comentarios en los trabajos, sincronizados con las órdenes de QSS.
-- · add_work_comment: el personal o el proveedor escribe un comentario en el trabajo (queda en su historial).
-- · Si el trabajo está ligado a una OT de QSS y la conexión permite escribir, el comentario se envía a QSS.
-- · qss_ingest acepta 'work_order.commented': un comentario hecho en QSS aparece en el historial del trabajo.

ALTER TABLE public.qss_outbox DROP CONSTRAINT IF EXISTS qss_outbox_action_check;
ALTER TABLE public.qss_outbox ADD CONSTRAINT qss_outbox_action_check
  CHECK (action IN ('offered', 'accepted', 'declined', 'start', 'complete') OR action ~ '^comment:[0-9a-f-]{36}$');

-- Avisa a quien trabaja el trabajo (el técnico asignado y los responsables del proveedor).
CREATE OR REPLACE FUNCTION public.work_notify_external(p_request uuid, p_title text, p_body text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w record;
  r record;
BEGIN
  SELECT tenant_id, external_company_id, assigned_member_id INTO w FROM public.work_requests WHERE id = p_request;
  IF NOT FOUND THEN RETURN; END IF;
  FOR r IN
    SELECT DISTINCT m.user_id FROM public.external_members m
     WHERE m.external_company_id = w.external_company_id AND m.status = 'active'
       AND (m.role = 'ext_admin' OR m.id = w.assigned_member_id)
       AND m.user_id <> COALESCE(auth.uid(), '00000000-0000-0000-0000-000000000000')
  LOOP
    PERFORM public.notify(w.tenant_id, r.user_id, 'work', p_title, p_body, 'work', p_request);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.add_work_comment(p_request uuid, p_body text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w record;
  v_body text := btrim(COALESCE(p_body, ''));
  v_is_staff boolean;
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000'; END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 1000 THEN
    RAISE EXCEPTION 'El comentario debe tener entre 1 y 1000 caracteres.' USING ERRCODE = '22023';
  END IF;
  SELECT r.id, r.tenant_id, r.external_company_id, r.assigned_member_id, r.title, r.status INTO w
    FROM public.work_requests r WHERE r.id = p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trabajo no encontrado' USING ERRCODE = 'P0002'; END IF;

  v_is_staff := public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']);
  IF NOT v_is_staff AND NOT EXISTS (
    SELECT 1 FROM public.external_members m
     JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
     WHERE m.external_company_id = w.external_company_id AND m.user_id = auth.uid() AND m.status = 'active'
       AND (m.role = 'ext_admin' OR (m.role = 'ext_technician' AND m.id = w.assigned_member_id))
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  IF w.status = 'canceled' THEN RAISE EXCEPTION 'El trabajo está cancelado' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, note)
  VALUES (w.id, w.tenant_id, 'comment', auth.uid(), v_body) RETURNING id INTO v_id;

  IF v_is_staff THEN
    PERFORM public.work_notify_external(w.id, 'Nuevo comentario: ' || w.title, left(v_body, 200));
  ELSE
    PERFORM public.work_notify_staff(w.tenant_id, 'Nuevo comentario: ' || w.title, left(v_body, 200), w.id);
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.add_work_comment(uuid, text), public.work_notify_external(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_work_comment(uuid, text) TO authenticated;

-- Un comentario del trabajo se encola hacia QSS (una fila por comentario: la acción lleva su id).
CREATE OR REPLACE FUNCTION public.qss_enqueue_comment()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order uuid;
  v_author text;
BEGIN
  SELECT qss_order_id INTO v_order FROM public.work_requests WHERE id = NEW.request_id;
  IF v_order IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = NEW.tenant_id AND writeback AND status <> 'paused') THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(NULLIF(p.full_name, ''), split_part(p.email, '@', 1), 'Usuario') INTO v_author
    FROM public.profiles p WHERE p.id = NEW.actor_id;
  INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
  VALUES (NEW.tenant_id, NEW.request_id, v_order, 'comment:' || NEW.id::text,
          jsonb_build_object('body', NEW.note, 'author', COALESCE(v_author, 'Usuario')))
  ON CONFLICT (work_request_id, action) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.qss_enqueue_comment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_qss_comment ON public.work_events;
CREATE TRIGGER trg_qss_comment
  AFTER INSERT ON public.work_events
  FOR EACH ROW WHEN (NEW.kind = 'comment')
  EXECUTE FUNCTION public.qss_enqueue_comment();

-- Evento nuevo desde QSS: 'work_order.commented'. Misma función que antes, con la rama del comentario.
CREATE OR REPLACE FUNCTION public.qss_ingest(p_tenant uuid, p_delivery text, p_event text, p_data jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id text := NULLIF(trim(p_data ->> 'orderId'), '');
  v_state text;
  v_row public.qss_orders;
  v_completed timestamptz;
  v_body text;
  v_author text;
BEGIN
  IF p_event NOT IN ('work_order.created', 'work_order.completed', 'work_order.sync', 'work_order.commented') OR v_id IS NULL OR char_length(v_id) > 120 THEN
    RETURN 'ignored';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = p_tenant) THEN
    RETURN 'ignored';
  END IF;
  INSERT INTO public.qss_events (tenant_id, delivery_id, event_type) VALUES (p_tenant, left(p_delivery, 200), p_event)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  IF p_event = 'work_order.commented' THEN
    v_body := left(btrim(COALESCE(p_data ->> 'body', '')), 900);
    v_author := left(btrim(COALESCE(NULLIF(p_data ->> 'authorName', ''), 'QSS')), 80);
    SELECT * INTO v_row FROM public.qss_orders WHERE tenant_id = p_tenant AND qss_order_id = v_id;
    IF NOT FOUND OR v_row.work_request_id IS NULL OR v_body = '' THEN RETURN 'ignored'; END IF;
    INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, note)
    VALUES (v_row.work_request_id, p_tenant, 'qss_comment', NULL, left('[QSS · ' || v_author || '] ' || v_body, 1000));
    PERFORM public.work_notify_external(v_row.work_request_id, 'Comentario de QSS en ' || v_row.folio, left(v_body, 200));
    RETURN 'applied';
  END IF;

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
