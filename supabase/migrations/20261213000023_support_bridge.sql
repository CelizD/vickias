-- Fase 17 (puente provisional): soporte unificado.
-- El usuario pide soporte desde QSS Communication; el reporte se guarda aquí con su historial y se envía,
-- firmado, al soporte central de QSS (bandeja de QSS Staff). Las respuestas del staff se copian de vuelta
-- (solo las públicas) para que la persona las lea en su pestaña "Soporte". Solo las ve quien hizo el reporte.
CREATE TABLE public.support_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  module      text NOT NULL DEFAULT 'otro' CHECK (module IN ('equipos','qr','reportes','recorridos','ordenes','preventivo','refacciones','compras','usuarios','seguridad','configuracion','notificaciones','otro')),
  subject     text NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 160),
  description text NOT NULL CHECK (char_length(description) BETWEEN 5 AND 4000),
  state       text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sent')),
  qss_folio   text CHECK (qss_folio IS NULL OR char_length(qss_folio) <= 40),
  qss_status  text NOT NULL DEFAULT '' CHECK (char_length(qss_status) <= 40),
  replies     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(replies) = 'array' AND jsonb_array_length(replies) <= 100),
  attempts    int NOT NULL DEFAULT 0,
  last_sync_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_support_requests_user ON public.support_requests(user_id, created_at DESC);
ALTER TABLE public.support_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_requests FROM PUBLIC, anon, authenticated;

-- Crea el reporte (cualquier miembro: personal, responsable, técnico o lector). Máximo 10 por día.
CREATE FUNCTION public.create_support_request(p_tenant uuid, p_subject text, p_module text, p_description text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF p_tenant IS NULL OR NOT (public.is_tenant_member(p_tenant) OR public.is_external_of_tenant(p_tenant)) THEN
    RAISE EXCEPTION 'No tienes permiso para pedir soporte en esta empresa' USING ERRCODE = '42501';
  END IF;
  IF char_length(trim(coalesce(p_subject, ''))) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El asunto debe tener entre 3 y 160 caracteres'; END IF;
  IF char_length(trim(coalesce(p_description, ''))) NOT BETWEEN 5 AND 4000 THEN RAISE EXCEPTION 'La descripción debe tener entre 5 y 4000 caracteres'; END IF;
  IF (SELECT count(*) FROM public.support_requests WHERE user_id = v_uid AND created_at > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION 'Llegaste al límite de 10 reportes por día. Intenta mañana.' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.support_requests (tenant_id, user_id, module, subject, description)
  VALUES (p_tenant, v_uid, coalesce(NULLIF(trim(p_module), ''), 'otro'), trim(p_subject), trim(p_description))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Mis reportes (solo los míos), con estado y respuestas del staff.
CREATE FUNCTION public.list_support_requests(p_tenant uuid)
RETURNS TABLE (id uuid, subject text, module text, description text, state text, qss_folio text, qss_status text, replies jsonb, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT r.id, r.subject, r.module, r.description, r.state, r.qss_folio, r.qss_status, r.replies, r.created_at
    FROM public.support_requests r
   WHERE r.user_id = auth.uid() AND r.tenant_id = p_tenant
   ORDER BY r.created_at DESC LIMIT 50;
END $$;

-- Solo para el servidor (clave de servicio): datos para enviar el reporte a QSS.
CREATE FUNCTION public.support_request_for_send(p_user uuid, p_id uuid)
RETURNS TABLE (id uuid, tenant_name text, requester_name text, requester_email text, requester_role text, module text, subject text, description text, qss_folio text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id, t.name, COALESCE(NULLIF(p.full_name, ''), split_part(p.email, '@', 1)), p.email,
         COALESCE((SELECT 'Personal (' || m.role || ')' FROM public.tenant_members m WHERE m.tenant_id = r.tenant_id AND m.user_id = r.user_id),
                  (SELECT 'Proveedor (' || e.role || ')' FROM public.external_members e WHERE e.tenant_id = r.tenant_id AND e.user_id = r.user_id LIMIT 1), 'Usuario'),
         r.module, r.subject, r.description, r.qss_folio
    FROM public.support_requests r
    JOIN public.tenants t ON t.id = r.tenant_id
    JOIN public.profiles p ON p.id = r.user_id
   WHERE r.id = p_id AND r.user_id = p_user
$$;

CREATE FUNCTION public.support_mark_sent(p_id uuid, p_folio text, p_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.support_requests
     SET state = 'sent', qss_folio = left(p_folio, 40), qss_status = left(coalesce(p_status, ''), 40), attempts = attempts + 1, updated_at = now()
   WHERE id = p_id
$$;

CREATE FUNCTION public.support_mark_failed(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.support_requests SET attempts = attempts + 1, updated_at = now() WHERE id = p_id AND state = 'queued'
$$;

-- Reportes del usuario que ya tienen folio y siguen abiertos (para consultar sus respuestas).
CREATE FUNCTION public.support_requests_to_sync(p_user uuid)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id FROM public.support_requests r
   WHERE r.user_id = p_user AND r.state = 'sent' AND r.qss_status NOT IN ('closed')
   ORDER BY r.created_at DESC LIMIT 20
$$;

CREATE FUNCTION public.support_apply_sync(p_id uuid, p_status text, p_replies jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid; v_tenant uuid; v_folio text; v_old jsonb; v_old_staff int; v_new_staff int;
BEGIN
  IF jsonb_typeof(p_replies) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Respuestas inválidas'; END IF;
  SELECT user_id, tenant_id, qss_folio, replies INTO v_user, v_tenant, v_folio, v_old
    FROM public.support_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*) INTO v_old_staff FROM jsonb_array_elements(v_old) x WHERE x ->> 'author' = 'staff';
  SELECT count(*) INTO v_new_staff FROM jsonb_array_elements(p_replies) x WHERE x ->> 'author' = 'staff';
  UPDATE public.support_requests
     SET qss_status = left(coalesce(p_status, qss_status), 40),
         replies = (SELECT COALESCE(jsonb_agg(jsonb_build_object('author', q.x ->> 'author', 'body', left(q.x ->> 'body', 4000), 'at', q.x ->> 'at')), '[]'::jsonb)
                      FROM (SELECT x FROM jsonb_array_elements(p_replies) x LIMIT 100) q),
         last_sync_at = now(), updated_at = now()
   WHERE id = p_id;
  -- Aviso solo cuando hay respuestas nuevas del staff.
  IF v_new_staff > v_old_staff THEN
    PERFORM public.notify(v_tenant, v_user, 'work', 'Respuesta de soporte', 'El soporte respondió tu reporte ' || coalesce(v_folio, ''), 'work', NULL);
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.create_support_request(uuid, text, text, text), public.list_support_requests(uuid),
  public.support_request_for_send(uuid, uuid), public.support_mark_sent(uuid, text, text), public.support_mark_failed(uuid),
  public.support_requests_to_sync(uuid), public.support_apply_sync(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_support_request(uuid, text, text, text), public.list_support_requests(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_request_for_send(uuid, uuid), public.support_mark_sent(uuid, text, text), public.support_mark_failed(uuid),
  public.support_requests_to_sync(uuid), public.support_apply_sync(uuid, text, jsonb) TO service_role;

-- Exportación de datos personales y retención: incluyen los reportes de soporte (2 años).
CREATE OR REPLACE FUNCTION public.export_my_data()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN jsonb_build_object(
    'exported_at', now(),
    'profile', (SELECT to_jsonb(p) FROM public.profiles p WHERE p.id = v_uid),
    'staff_memberships', COALESCE((SELECT jsonb_agg(jsonb_build_object('tenant_id', m.tenant_id, 'role', m.role, 'created_at', m.created_at))
                                     FROM public.tenant_members m WHERE m.user_id = v_uid), '[]'::jsonb),
    'external_memberships', COALESCE((SELECT jsonb_agg(jsonb_build_object('tenant_id', e.tenant_id, 'company_id', e.external_company_id,
                                                                          'role', e.role, 'status', e.status, 'created_at', e.created_at))
                                        FROM public.external_members e WHERE e.user_id = v_uid), '[]'::jsonb),
    'shifts', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT s.starts_at, s.ends_at, s.location, s.notes, s.status FROM public.shifts s
          JOIN public.external_members e ON e.id = s.member_id WHERE e.user_id = v_uid ORDER BY s.starts_at DESC LIMIT 1000) x), '[]'::jsonb),
    'unavailability', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT b.starts_on, b.ends_on, b.kind, b.note FROM public.availability_blocks b
          JOIN public.external_members e ON e.id = b.member_id WHERE e.user_id = v_uid ORDER BY b.starts_on DESC LIMIT 1000) x), '[]'::jsonb),
    'support_requests', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT r.subject, r.module, r.description, r.qss_folio, r.qss_status, r.replies, r.created_at FROM public.support_requests r
         WHERE r.user_id = v_uid ORDER BY r.created_at DESC LIMIT 500) x), '[]'::jsonb),
    'notifications', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT kind, title, body, read_at, created_at FROM public.notifications
         WHERE user_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb),
    'activity', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT action, entity_type, entity_id, created_at FROM public.audit_logs
         WHERE actor_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb)
  );
END $$;

CREATE OR REPLACE FUNCTION public.retention_cleanup()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n_notif int; n_events int; n_outbox int; n_rate int; n_inv int; n_access int; n_shifts int; n_blocks int; n_support int;
BEGIN
  DELETE FROM public.notifications
   WHERE created_at < now() - interval '365 days'
      OR (read_at IS NOT NULL AND read_at < now() - interval '180 days');
  GET DIAGNOSTICS n_notif = ROW_COUNT;

  DELETE FROM public.qss_events WHERE received_at < now() - interval '90 days';
  GET DIAGNOSTICS n_events = ROW_COUNT;

  DELETE FROM public.qss_outbox WHERE state = 'sent' AND sent_at < now() - interval '90 days';
  GET DIAGNOSTICS n_outbox = ROW_COUNT;

  DELETE FROM public.rate_limits WHERE window_start < now() - interval '1 day';
  GET DIAGNOSTICS n_rate = ROW_COUNT;

  DELETE FROM public.invitations
   WHERE accepted_at IS NULL
     AND COALESCE(revoked_at, expires_at) < now() - interval '90 days';
  GET DIAGNOSTICS n_inv = ROW_COUNT;

  DELETE FROM public.access_events
   WHERE created_at < now() - interval '365 days'
      OR (kind = 'invalid' AND created_at < now() - interval '30 days');
  GET DIAGNOSTICS n_access = ROW_COUNT;

  DELETE FROM public.shifts WHERE ends_at < now()::timestamp - interval '2 years';
  GET DIAGNOSTICS n_shifts = ROW_COUNT;

  DELETE FROM public.availability_blocks WHERE ends_on < current_date - 365;
  GET DIAGNOSTICS n_blocks = ROW_COUNT;

  DELETE FROM public.support_requests WHERE created_at < now() - interval '2 years';
  GET DIAGNOSTICS n_support = ROW_COUNT;

  RETURN jsonb_build_object('notifications', n_notif, 'qss_events', n_events, 'qss_outbox', n_outbox,
                            'rate_limits', n_rate, 'invitations', n_inv, 'access_events', n_access,
                            'shifts', n_shifts, 'availability_blocks', n_blocks, 'support_requests', n_support);
END $$;

REVOKE ALL ON FUNCTION public.retention_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retention_cleanup() TO service_role;
