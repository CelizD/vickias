-- QSS Communication · Migración 34: el cierre hecho en QSS se refleja aquí.
-- · qss_ingest acepta 'work_order.reviewed': si el supervisor aprueba el cierre en QSS y el proveedor ya
--   entregó el reporte, el trabajo pasa a completado; si lo devuelve, a corrección, con su nota.
-- · Ese cambio no se envía de regreso a QSS (sin ciclo).

CREATE OR REPLACE FUNCTION public.qss_enqueue_writeback()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_company_name text;
BEGIN
  -- Un cambio que ya viene de QSS (aprobación o devolución) no se devuelve a QSS.
  IF NEW.qss_order_id IS NULL OR COALESCE(current_setting('qss.from_qss', true), '') = '1' THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.qss_connections
    WHERE tenant_id = NEW.tenant_id AND writeback AND status <> 'paused'
  ) THEN
    RETURN NEW;
  END IF;

  SELECT c.name INTO v_company_name
  FROM public.external_companies c
  WHERE c.id = NEW.external_company_id;

  -- 1) Orden recién ligada/ofrecida desde QSS
  IF OLD.qss_order_id IS NULL AND NEW.offer_status = 'pending' THEN
    INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
    VALUES (
      NEW.tenant_id, NEW.id, NEW.qss_order_id, 'offered',
      jsonb_build_object('contractorName', coalesce(v_company_name, ''))
    )
    ON CONFLICT (work_request_id, action) DO NOTHING;
  END IF;

  -- 2) Contratista externo acepta o rechaza la orden ofrecida
  IF OLD.offer_status IS DISTINCT FROM NEW.offer_status THEN
    IF NEW.offer_status = 'accepted' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
      VALUES (
        NEW.tenant_id, NEW.id, NEW.qss_order_id, 'accepted',
        jsonb_build_object('contractorName', coalesce(v_company_name, ''))
      )
      ON CONFLICT (work_request_id, action) DO NOTHING;
    ELSIF NEW.offer_status = 'declined' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
      VALUES (
        NEW.tenant_id, NEW.id, NEW.qss_order_id, 'declined',
        jsonb_build_object(
          'contractorName', coalesce(v_company_name, ''),
          'reason', coalesce(NEW.declined_reason, '')
        )
      )
      ON CONFLICT (work_request_id, action) DO NOTHING;
    END IF;
  END IF;

  -- 3) Avance operativo del técnico externo (iniciar / completar)
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    IF NEW.status = 'in_progress' AND OLD.status = 'assigned' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action)
      VALUES (NEW.tenant_id, NEW.id, NEW.qss_order_id, 'start')
      ON CONFLICT (work_request_id, action) DO NOTHING;
    ELSIF NEW.status = 'completed' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action)
      VALUES (NEW.tenant_id, NEW.id, NEW.qss_order_id, 'complete')
      ON CONFLICT (work_request_id, action) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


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
  v_work public.work_requests;
  v_user uuid;
BEGIN
  IF p_event NOT IN ('work_order.created', 'work_order.completed', 'work_order.sync', 'work_order.commented', 'work_order.reviewed') OR v_id IS NULL OR char_length(v_id) > 120 THEN
    RETURN 'ignored';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = p_tenant) THEN
    RETURN 'ignored';
  END IF;
  INSERT INTO public.qss_events (tenant_id, delivery_id, event_type) VALUES (p_tenant, left(p_delivery, 200), p_event)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  IF p_event = 'work_order.reviewed' THEN
    SELECT * INTO v_row FROM public.qss_orders WHERE tenant_id = p_tenant AND qss_order_id = v_id;
    IF NOT FOUND OR v_row.work_request_id IS NULL OR p_data ->> 'decision' NOT IN ('approved', 'rejected') THEN RETURN 'ignored'; END IF;
    v_body := left(btrim(COALESCE(p_data ->> 'comment', '')), 500);
    v_author := left(btrim(COALESCE(NULLIF(p_data ->> 'reviewerName', ''), 'QSS')), 80);
    SELECT * INTO v_work FROM public.work_requests WHERE id = v_row.work_request_id AND tenant_id = p_tenant FOR UPDATE;
    IF NOT FOUND THEN RETURN 'ignored'; END IF;
    IF v_work.status <> 'submitted' THEN
      -- El proveedor aún no entrega el reporte (o ya está cerrado): solo se avisa al personal.
      IF v_work.status NOT IN ('completed', 'canceled') THEN
        PERFORM public.work_notify_staff(p_tenant,
          CASE WHEN p_data ->> 'decision' = 'approved' THEN 'QSS aprobó el cierre de ' ELSE 'QSS devolvió el cierre de ' END || v_row.folio || ' pero el trabajo sigue en curso',
          left(v_body, 200), v_work.id);
      END IF;
      RETURN 'applied';
    END IF;
    IF p_data ->> 'decision' = 'rejected' AND char_length(v_body) < 3 THEN v_body := 'QSS devolvió el trabajo para corrección.'; END IF;
    -- La decisión viene de QSS: no se devuelve a QSS.
    PERFORM set_config('qss.from_qss', '1', true);
    UPDATE public.work_reports SET decision = p_data ->> 'decision', review_note = v_body, reviewed_at = now()
     WHERE request_id = v_work.id AND decision IS NULL;
    UPDATE public.work_requests
       SET status = CASE WHEN p_data ->> 'decision' = 'approved' THEN 'completed' ELSE 'rework' END,
           completed_at = CASE WHEN p_data ->> 'decision' = 'approved' THEN now() END, updated_at = now()
     WHERE id = v_work.id;
    IF p_data ->> 'decision' = 'approved' THEN
      UPDATE public.qss_orders SET state = 'completed', completed_at = COALESCE(completed_at, now()), updated_at = now() WHERE id = v_row.id AND state = 'open';
    END IF;
    INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, note)
    VALUES (v_work.id, p_tenant, 'review_' || (p_data ->> 'decision'), NULL, left('[QSS · ' || v_author || '] ' || v_body, 500));
    INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
    VALUES (p_tenant, NULL, 'work.' || (p_data ->> 'decision'), 'work_request', v_work.id::text, jsonb_build_object('title', v_work.title, 'source', 'qss'));
    SELECT user_id INTO v_user FROM public.external_members WHERE id = v_work.assigned_member_id;
    IF v_user IS NOT NULL THEN
      PERFORM public.notify(p_tenant, v_user, 'work',
        CASE WHEN p_data ->> 'decision' = 'approved' THEN 'Trabajo aprobado: ' ELSE 'Trabajo con correcciones: ' END || v_work.title,
        left(v_body, 300), 'work', v_work.id);
    END IF;
    RETURN 'applied';
  END IF;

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

REVOKE ALL ON FUNCTION public.qss_ingest(uuid, text, text, jsonb), public.qss_enqueue_writeback() FROM PUBLIC, anon, authenticated;
