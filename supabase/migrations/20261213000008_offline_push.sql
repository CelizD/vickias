-- QSS Communication · Fase 5b: modo sin conexión (acciones repetibles sin riesgo) y notificaciones push.

-- ---------------------------------------------------------------------------
-- Trabajo sin conexión: las acciones guardadas en el teléfono se reenvían después, así que deben
-- poder repetirse sin duplicar nada, y la hora real en que ocurrieron se conserva (acotada).
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_events ADD COLUMN client_at timestamptz;
ALTER TABLE public.work_reports ADD COLUMN client_id uuid;
CREATE UNIQUE INDEX work_reports_client_id_key ON public.work_reports (request_id, client_id) WHERE client_id IS NOT NULL;

-- La hora que informa el teléfono solo se acepta si es razonable: no en el futuro, no más de 7 días atrás.
CREATE FUNCTION public.work_bounded_time(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_at IS NULL OR p_at > now() OR p_at < now() - interval '7 days' THEN now() ELSE p_at END;
$$;

DROP FUNCTION public.work_log(uuid, uuid, text, double precision, double precision, text);
CREATE FUNCTION public.work_log(p_request uuid, p_tenant uuid, p_kind text, p_lat double precision, p_lng double precision, p_note text, p_client_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, lat, lng, note, client_at)
  VALUES (p_request, p_tenant, p_kind, auth.uid(), p_lat, p_lng, left(coalesce(p_note, ''), 500), p_client_at);
$$;

DROP FUNCTION public.work_check_in(uuid, double precision, double precision);
CREATE FUNCTION public.work_check_in(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_at timestamptz;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.check_in_at IS NOT NULL THEN RETURN; END IF; -- ya registrada (reintento)
  IF w.status <> 'assigned' THEN RAISE EXCEPTION 'No puedes registrar entrada en este estado' USING ERRCODE = '55000'; END IF;
  -- Los documentos pudieron vencer desde que se asignó.
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, w.assigned_member_id) THEN
    RAISE EXCEPTION 'No puedes iniciar: tienes documentos vencidos o faltantes (no eres Apto)' USING ERRCODE = '55000';
  END IF;
  v_at := greatest(public.work_bounded_time(p_at), w.assigned_at);
  UPDATE public.work_requests SET status = 'in_progress', check_in_at = v_at, updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_in', p_lat, p_lng, '', p_at);
END;
$$;

DROP FUNCTION public.work_check_out(uuid, double precision, double precision);
CREATE FUNCTION public.work_check_out(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_at timestamptz;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.check_out_at IS NOT NULL THEN RETURN; END IF; -- ya registrada (reintento)
  IF w.status <> 'in_progress' THEN RAISE EXCEPTION 'No puedes registrar salida en este estado' USING ERRCODE = '55000'; END IF;
  v_at := greatest(public.work_bounded_time(p_at), w.check_in_at);
  UPDATE public.work_requests SET check_out_at = v_at, updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_out', p_lat, p_lng, '', p_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_add_evidence(p_request uuid, p_path text, p_name text, p_mime text, p_size int, p_caption text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_id uuid;
BEGIN
  w := public.work_for_assignee(p_request);
  -- Mismo archivo ya registrado (reintento): se devuelve el existente.
  SELECT id INTO v_id FROM public.work_evidence WHERE request_id = w.id AND file_path = p_path;
  IF FOUND THEN RETURN v_id; END IF;
  IF w.status NOT IN ('in_progress', 'rework') THEN RAISE EXCEPTION 'Ya no se pueden agregar evidencias' USING ERRCODE = '55000'; END IF;
  IF p_path !~ ('^' || w.tenant_id::text || '/' || w.external_company_id::text || '/[A-Za-z0-9._-]{1,200}$') THEN
    RAISE EXCEPTION 'Ruta de archivo inválida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'evidence' AND name = p_path) THEN
    RAISE EXCEPTION 'El archivo no se subió correctamente' USING ERRCODE = '22023';
  END IF;
  IF p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png') THEN RAISE EXCEPTION 'Solo se aceptan PDF, JPG o PNG' USING ERRCODE = '22023'; END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN RAISE EXCEPTION 'El archivo debe pesar hasta 10 MB' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.work_evidence WHERE request_id = w.id) >= 30 THEN RAISE EXCEPTION 'Máximo 30 evidencias por trabajo' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.work_evidence (request_id, tenant_id, file_path, file_name, mime_type, size_bytes, caption, uploaded_by)
  VALUES (w.id, w.tenant_id, p_path, left(trim(p_name), 200), p_mime, p_size, left(trim(coalesce(p_caption, '')), 300), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.work_log(w.id, w.tenant_id, 'evidence', NULL, NULL, left(trim(p_name), 200));
  RETURN v_id;
END;
$$;

DROP FUNCTION public.submit_work_report(uuid, text, jsonb, text, text);
CREATE FUNCTION public.submit_work_report(p_request uuid, p_summary text, p_checklist jsonb, p_signer text, p_signature text, p_client_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_attempt int;
  v_item jsonb;
  v_n int;
BEGIN
  w := public.work_for_assignee(p_request);
  -- Reenvío del mismo reporte (por ejemplo, al reintentar tras perder la señal): no se duplica.
  IF p_client_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.work_reports WHERE request_id = w.id AND client_id = p_client_id) THEN
    RETURN;
  END IF;
  IF NOT ((w.status = 'in_progress' AND w.check_out_at IS NOT NULL) OR w.status = 'rework') THEN
    RAISE EXCEPTION 'Registra tu salida antes de enviar el reporte' USING ERRCODE = '55000';
  END IF;
  IF char_length(trim(coalesce(p_summary, ''))) < 10 OR char_length(trim(p_summary)) > 4000 THEN
    RAISE EXCEPTION 'El resumen debe tener entre 10 y 4000 caracteres' USING ERRCODE = '22023';
  END IF;
  IF char_length(trim(coalesce(p_signer, ''))) < 2 OR char_length(trim(p_signer)) > 120 THEN
    RAISE EXCEPTION 'Escribe el nombre de quien firma' USING ERRCODE = '22023';
  END IF;
  IF p_signature IS NULL OR p_signature !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' OR char_length(p_signature) > 150000 THEN
    RAISE EXCEPTION 'Firma inválida' USING ERRCODE = '22023';
  END IF;
  v_n := jsonb_array_length(w.checklist);
  IF jsonb_typeof(p_checklist) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checklist) <> v_n THEN
    RAISE EXCEPTION 'La lista de revisión no coincide con la solicitud' USING ERRCODE = '22023';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_checklist) LOOP
    IF jsonb_typeof(v_item -> 'done') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'La lista de revisión no coincide con la solicitud' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF w.requires_evidence AND NOT EXISTS (SELECT 1 FROM public.work_evidence WHERE request_id = w.id) THEN
    RAISE EXCEPTION 'Agrega al menos una evidencia (foto o PDF)' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(max(attempt), 0) + 1 INTO v_attempt FROM public.work_reports WHERE request_id = w.id;
  INSERT INTO public.work_reports (request_id, tenant_id, attempt, summary, checklist, signer_name, signature_png, submitted_by, client_id)
  SELECT w.id, w.tenant_id, v_attempt, trim(p_summary),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('text', c.t, 'done', (p_checklist -> (c.i - 1)::int ->> 'done')::boolean) ORDER BY c.i), '[]'::jsonb)
          FROM jsonb_array_elements_text(w.checklist) WITH ORDINALITY AS c(t, i)),
         trim(p_signer), p_signature, auth.uid(), p_client_id;
  UPDATE public.work_requests SET status = 'submitted', updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'report_submitted', NULL, NULL, 'intento ' || v_attempt);
  PERFORM public.work_notify_staff(w.tenant_id, 'Reporte por revisar: ' || w.title, trim(p_summary), w.id);
END;
$$;

-- ---------------------------------------------------------------------------
-- Notificaciones push (Web Push). El navegador guarda su suscripción; el servidor envía.
-- ---------------------------------------------------------------------------
CREATE TABLE public.push_subscriptions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Solo servicios de push de los navegadores: el servidor envía a esta dirección, así que no puede ser cualquier URL (SSRF).
  endpoint   text NOT NULL UNIQUE CHECK (
    char_length(endpoint) <= 1000 AND endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/[^[:space:]]+$'
  ),
  p256dh     text NOT NULL CHECK (char_length(p256dh) BETWEEN 20 AND 200),
  auth       text NOT NULL CHECK (char_length(auth) BETWEEN 8 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_push_subscriptions_user ON public.push_subscriptions(user_id);
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions FORCE ROW LEVEL SECURITY;
-- Sin acceso directo: ni siquiera para leer las llaves; solo funciones.
REVOKE ALL ON public.push_subscriptions FROM PUBLIC, anon, authenticated;

ALTER TABLE public.notifications ADD COLUMN push_state text NOT NULL DEFAULT 'skipped' CHECK (push_state IN ('pending', 'sending', 'sent', 'failed', 'skipped'));
ALTER TABLE public.notifications ADD COLUMN push_claimed_at timestamptz;
CREATE INDEX idx_notifications_push_pending ON public.notifications(created_at) WHERE push_state IN ('pending', 'sending');

CREATE OR REPLACE FUNCTION public.notify(
  p_tenant uuid, p_user uuid, p_kind text, p_title text, p_body text, p_target text, p_entity uuid
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.notifications (tenant_id, user_id, kind, title, body, target, entity_id, email_state, push_state)
  VALUES (
    p_tenant, p_user, p_kind, left(p_title, 160), left(coalesce(p_body, ''), 300), p_target, p_entity,
    CASE WHEN COALESCE((SELECT email_enabled FROM public.notification_preferences WHERE user_id = p_user), true)
         THEN 'pending' ELSE 'skipped' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = p_user) THEN 'pending' ELSE 'skipped' END
  );
$$;

CREATE FUNCTION public.register_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  -- Un mismo navegador puede cambiar de cuenta: la suscripción pasa a quien la registra ahora.
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (auth.uid(), p_endpoint, p_p256dh, p_auth)
  ON CONFLICT (endpoint) DO UPDATE SET user_id = auth.uid(), p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth;
END;
$$;

CREATE FUNCTION public.remove_push_subscription(p_endpoint text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM public.push_subscriptions WHERE endpoint = p_endpoint AND user_id = auth.uid();
$$;

CREATE FUNCTION public.my_push_endpoints()
RETURNS TABLE (endpoint text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT endpoint FROM public.push_subscriptions WHERE user_id = auth.uid();
$$;

-- Servidor: toma avisos por enviar (solo los de la última hora; los viejos ya no sirven) con las suscripciones de cada persona.
CREATE FUNCTION public.push_claim(p_limit int)
RETURNS TABLE (notification_id uuid, title text, target text, sub_id uuid, endpoint text, p256dh text, auth text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.notifications n SET push_state = 'skipped' WHERE n.push_state IN ('pending', 'sending') AND n.created_at < now() - interval '1 hour';
  RETURN QUERY
  WITH picked AS (
    SELECT n.id FROM public.notifications n
    WHERE n.push_state = 'pending' OR (n.push_state = 'sending' AND n.push_claimed_at < now() - interval '5 minutes')
    ORDER BY n.created_at LIMIT greatest(1, least(p_limit, 100)) FOR UPDATE SKIP LOCKED
  ), marked AS (
    UPDATE public.notifications n SET push_state = 'sending', push_claimed_at = now() FROM picked WHERE n.id = picked.id RETURNING n.id, n.user_id, n.title, n.target
  )
  SELECT m.id, m.title, m.target, s.id, s.endpoint, s.p256dh, s.auth
  FROM marked m LEFT JOIN public.push_subscriptions s ON s.user_id = m.user_id;
END;
$$;

CREATE FUNCTION public.push_result(p_notification uuid, p_delivered int)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.notifications SET push_state = CASE WHEN p_delivered > 0 THEN 'sent' ELSE 'failed' END, push_claimed_at = NULL WHERE id = p_notification;
$$;

CREATE FUNCTION public.push_drop(p_sub uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM public.push_subscriptions WHERE id = p_sub;
$$;

REVOKE ALL ON FUNCTION public.work_bounded_time(timestamptz),
  public.work_log(uuid, uuid, text, double precision, double precision, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.work_check_in(uuid, double precision, double precision, timestamptz),
  public.work_check_out(uuid, double precision, double precision, timestamptz),
  public.submit_work_report(uuid, text, jsonb, text, text, uuid),
  public.register_push_subscription(text, text, text), public.remove_push_subscription(text), public.my_push_endpoints(),
  public.push_claim(int), public.push_result(uuid, int), public.push_drop(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.work_check_in(uuid, double precision, double precision, timestamptz),
  public.work_check_out(uuid, double precision, double precision, timestamptz),
  public.submit_work_report(uuid, text, jsonb, text, text, uuid),
  public.register_push_subscription(text, text, text), public.remove_push_subscription(text), public.my_push_endpoints() TO authenticated;
REVOKE ALL ON FUNCTION public.push_claim(int), public.push_result(uuid, int), public.push_drop(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.push_claim(int), public.push_result(uuid, int), public.push_drop(uuid) TO service_role;
