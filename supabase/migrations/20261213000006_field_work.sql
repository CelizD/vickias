-- QSS Communication · Fase 5: trabajo en campo (solicitudes, check-in/out, evidencias, reporte firmado, revisión).
-- Todas las escrituras pasan por funciones; las tablas solo se pueden leer.

ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('message', 'announcement', 'document_review', 'document_alert', 'work'));
ALTER TABLE public.notifications DROP CONSTRAINT notifications_target_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_target_check
  CHECK (target IN ('messages', 'announcements', 'documents', 'work'));

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------
CREATE TABLE public.work_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  title               text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description         text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  location            text NOT NULL DEFAULT '' CHECK (char_length(location) <= 200),
  priority            text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  due_on              date,
  checklist           jsonb NOT NULL DEFAULT '[]'::jsonb,
  requires_evidence   boolean NOT NULL DEFAULT true,
  external_ref        text CHECK (external_ref IS NULL OR char_length(external_ref) <= 100),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'in_progress', 'submitted', 'rework', 'completed', 'canceled')),
  assigned_member_id  uuid REFERENCES public.external_members(id) ON DELETE SET NULL,
  assigned_at         timestamptz,
  check_in_at         timestamptz,
  check_out_at        timestamptz,
  completed_at        timestamptz,
  created_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_requests_tenant ON public.work_requests(tenant_id, status, created_at DESC);
CREATE INDEX idx_work_requests_company ON public.work_requests(external_company_id, status);
CREATE INDEX idx_work_requests_member ON public.work_requests(assigned_member_id);

CREATE TABLE public.work_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  actor_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  lat         double precision CHECK (lat BETWEEN -90 AND 90),
  lng         double precision CHECK (lng BETWEEN -180 AND 180),
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_events_request ON public.work_events(request_id, created_at);

CREATE TABLE public.work_evidence (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  file_path   text NOT NULL UNIQUE,
  file_name   text NOT NULL,
  mime_type   text NOT NULL,
  size_bytes  int NOT NULL,
  caption     text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 300),
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_evidence_request ON public.work_evidence(request_id);

CREATE TABLE public.work_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  attempt       int NOT NULL,
  summary       text NOT NULL CHECK (char_length(summary) BETWEEN 10 AND 4000),
  checklist     jsonb NOT NULL DEFAULT '[]'::jsonb,
  signer_name   text NOT NULL CHECK (char_length(signer_name) BETWEEN 2 AND 120),
  signature_png text NOT NULL,
  submitted_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  submitted_at  timestamptz NOT NULL DEFAULT now(),
  decision      text CHECK (decision IN ('approved', 'rejected')),
  review_note   text NOT NULL DEFAULT '',
  reviewed_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at   timestamptz,
  UNIQUE (request_id, attempt)
);

-- Un técnico solo hace trabajo nuevo si cumple: cuenta como "Apto" la empresa externa y la persona.
CREATE FUNCTION public.member_is_apt(p_tenant uuid, p_company uuid, p_member uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.compliance_items(p_tenant) i
    WHERE i.company_id = p_company AND (i.member_id IS NULL OR i.member_id = p_member)
      AND i.state NOT IN ('valid', 'expiring')
  );
$$;

CREATE FUNCTION public.can_upload_evidence_path(p_name text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_parts text[] := string_to_array(p_name, '/');
  v_tenant uuid;
  v_company uuid;
BEGIN
  IF array_length(v_parts, 1) IS DISTINCT FROM 3
     OR v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[3] !~ '^[A-Za-z0-9._-]{1,200}$' THEN
    RETURN false;
  END IF;
  v_tenant := v_parts[1]::uuid;
  v_company := v_parts[2]::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = v_company AND tenant_id = v_tenant AND status = 'active') THEN
    RETURN false;
  END IF;
  RETURN public.external_role(v_company) IN ('ext_admin', 'ext_technician');
END;
$$;

-- ---------------------------------------------------------------------------
-- Almacenamiento de evidencias (privado, JPG / PNG / PDF hasta 10 MB)
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('evidence', 'evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png'];

CREATE POLICY evidence_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'evidence' AND public.can_upload_evidence_path(name));
CREATE POLICY evidence_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'evidence'
    AND (owner_id = auth.uid()::text OR EXISTS (SELECT 1 FROM public.work_evidence e WHERE e.file_path = storage.objects.name))
  );
CREATE POLICY evidence_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'evidence' AND owner_id = auth.uid()::text
    AND NOT EXISTS (SELECT 1 FROM public.work_evidence e WHERE e.file_path = storage.objects.name)
  );

-- ---------------------------------------------------------------------------
-- RLS (solo lectura desde el cliente)
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_events   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_reports  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_events   FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_reports  FORCE ROW LEVEL SECURITY;

-- Personal: todo. Responsable y lector externos: lo de su empresa. Técnico: solo lo que tiene asignado.
CREATE POLICY work_requests_select ON public.work_requests FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    OR public.external_role(external_company_id) IN ('ext_admin', 'ext_viewer')
    OR (public.external_role(external_company_id) = 'ext_technician'
        AND assigned_member_id IN (SELECT id FROM public.external_members WHERE user_id = auth.uid()))
  );
CREATE POLICY work_events_select ON public.work_events FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));
CREATE POLICY work_evidence_select ON public.work_evidence FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));
CREATE POLICY work_reports_select ON public.work_reports FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));

CREATE TRIGGER trg_writable_work_requests BEFORE INSERT ON public.work_requests
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

-- ---------------------------------------------------------------------------
-- Funciones
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.work_log(p_request uuid, p_tenant uuid, p_kind text, p_lat double precision, p_lng double precision, p_note text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, lat, lng, note)
  VALUES (p_request, p_tenant, p_kind, auth.uid(), p_lat, p_lng, left(coalesce(p_note, ''), 500));
$$;

CREATE FUNCTION public.work_notify_staff(p_tenant uuid, p_title text, p_body text, p_request uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT user_id FROM public.tenant_members WHERE tenant_id = p_tenant AND role IN ('admin', 'coordinator') AND user_id <> COALESCE(auth.uid(), '00000000-0000-0000-0000-000000000000') LOOP
    PERFORM public.notify(p_tenant, r.user_id, 'work', p_title, p_body, 'work', p_request);
  END LOOP;
END;
$$;

CREATE FUNCTION public.create_work_request(
  p_company uuid, p_title text, p_description text, p_location text, p_priority text,
  p_due_on date, p_checklist text[], p_ref text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
  v_id uuid;
  v_items jsonb;
  r record;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para crear solicitudes' USING ERRCODE = '42501';
  END IF;
  IF p_priority NOT IN ('low', 'normal', 'high', 'urgent') THEN RAISE EXCEPTION 'Prioridad inválida' USING ERRCODE = '22023'; END IF;
  IF cardinality(coalesce(p_checklist, ARRAY[]::text[])) > 20 THEN RAISE EXCEPTION 'Máximo 20 puntos de revisión' USING ERRCODE = '22023'; END IF;
  SELECT coalesce(jsonb_agg(left(trim(x), 200)), '[]'::jsonb) INTO v_items
  FROM unnest(coalesce(p_checklist, ARRAY[]::text[])) x WHERE char_length(trim(x)) > 0;

  INSERT INTO public.work_requests (tenant_id, external_company_id, title, description, location, priority, due_on, checklist, external_ref, created_by)
  VALUES (v_tenant, p_company, trim(p_title), trim(coalesce(p_description, '')), trim(coalesce(p_location, '')), p_priority, p_due_on, v_items, nullif(trim(coalesce(p_ref, '')), ''), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.work_log(v_id, v_tenant, 'created', NULL, NULL, '');
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_tenant, auth.uid(), 'work.created', 'work_request', v_id::text, jsonb_build_object('company', p_company, 'title', trim(p_title)));
  FOR r IN SELECT user_id FROM public.external_members WHERE external_company_id = p_company AND role = 'ext_admin' AND status = 'active' LOOP
    PERFORM public.notify(v_tenant, r.user_id, 'work', 'Nueva solicitud: ' || trim(p_title), 'Asigna a un técnico.', 'work', v_id);
  END LOOP;
  RETURN v_id;
END;
$$;

-- Personas a las que se puede asignar, con su estado "Apto".
CREATE FUNCTION public.work_assignees(p_company uuid)
RETURNS TABLE (member_id uuid, name text, role text, apt boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company;
  IF v_tenant IS NULL OR NOT (public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) OR COALESCE(public.external_role(p_company) = 'ext_admin', false)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT m.id, COALESCE(NULLIF(p.full_name, ''), p.email), m.role, public.member_is_apt(v_tenant, p_company, m.id)
    FROM public.external_members m JOIN public.profiles p ON p.id = m.user_id
    WHERE m.external_company_id = p_company AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
    ORDER BY 2;
END;
$$;

CREATE FUNCTION public.assign_work_request(p_request uuid, p_member uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  m public.external_members;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT (public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) OR COALESCE(public.external_role(w.external_company_id) = 'ext_admin', false)) THEN
    RAISE EXCEPTION 'No tienes permiso para asignar' USING ERRCODE = '42501';
  END IF;
  IF w.status NOT IN ('open', 'assigned') THEN RAISE EXCEPTION 'La solicitud ya no se puede reasignar' USING ERRCODE = '55000'; END IF;
  SELECT * INTO m FROM public.external_members WHERE id = p_member AND external_company_id = w.external_company_id AND status = 'active' AND role IN ('ext_admin', 'ext_technician');
  IF NOT FOUND THEN RAISE EXCEPTION 'Persona no disponible para asignar' USING ERRCODE = '22023'; END IF;
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, m.id) THEN
    RAISE EXCEPTION 'No se puede asignar: faltan documentos vigentes (no es Apto)' USING ERRCODE = '55000';
  END IF;
  UPDATE public.work_requests SET status = 'assigned', assigned_member_id = m.id, assigned_at = now(), updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'assigned', NULL, NULL, m.id::text);
  PERFORM public.notify(w.tenant_id, m.user_id, 'work', 'Trabajo asignado: ' || w.title, w.location, 'work', w.id);
END;
$$;

-- Devuelve la solicitud asignada a quien llama, bloqueada; falla si no corresponde.
CREATE FUNCTION public.work_for_assignee(p_request uuid)
RETURNS public.work_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.external_members m JOIN public.external_companies c ON c.id = m.external_company_id
    WHERE m.id = w.assigned_member_id AND m.user_id = auth.uid() AND m.status = 'active' AND c.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002';
  END IF;
  RETURN w;
END;
$$;

CREATE FUNCTION public.work_check_geo(p_lat double precision, p_lng double precision)
RETURNS void LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF (p_lat IS NULL) <> (p_lng IS NULL) OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
    RAISE EXCEPTION 'Ubicación inválida' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE FUNCTION public.work_check_in(p_request uuid, p_lat double precision, p_lng double precision)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.status <> 'assigned' THEN RAISE EXCEPTION 'No puedes registrar entrada en este estado' USING ERRCODE = '55000'; END IF;
  -- Los documentos pudieron vencer desde que se asignó.
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, w.assigned_member_id) THEN
    RAISE EXCEPTION 'No puedes iniciar: tienes documentos vencidos o faltantes (no eres Apto)' USING ERRCODE = '55000';
  END IF;
  UPDATE public.work_requests SET status = 'in_progress', check_in_at = now(), updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_in', p_lat, p_lng, '');
END;
$$;

CREATE FUNCTION public.work_check_out(p_request uuid, p_lat double precision, p_lng double precision)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.status <> 'in_progress' OR w.check_out_at IS NOT NULL THEN RAISE EXCEPTION 'No puedes registrar salida en este estado' USING ERRCODE = '55000'; END IF;
  UPDATE public.work_requests SET check_out_at = now(), updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_out', p_lat, p_lng, '');
END;
$$;

CREATE FUNCTION public.work_add_evidence(p_request uuid, p_path text, p_name text, p_mime text, p_size int, p_caption text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_id uuid;
BEGIN
  w := public.work_for_assignee(p_request);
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

CREATE FUNCTION public.submit_work_report(p_request uuid, p_summary text, p_checklist jsonb, p_signer text, p_signature text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_attempt int;
  v_item jsonb;
  v_n int;
BEGIN
  w := public.work_for_assignee(p_request);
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
  INSERT INTO public.work_reports (request_id, tenant_id, attempt, summary, checklist, signer_name, signature_png, submitted_by)
  SELECT w.id, w.tenant_id, v_attempt, trim(p_summary),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('text', c.t, 'done', (p_checklist -> (c.i - 1)::int ->> 'done')::boolean) ORDER BY c.i), '[]'::jsonb)
          FROM jsonb_array_elements_text(w.checklist) WITH ORDINALITY AS c(t, i)),
         trim(p_signer), p_signature, auth.uid();
  UPDATE public.work_requests SET status = 'submitted', updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'report_submitted', NULL, NULL, 'intento ' || v_attempt);
  PERFORM public.work_notify_staff(w.tenant_id, 'Reporte por revisar: ' || w.title, trim(p_summary), w.id);
END;
$$;

CREATE FUNCTION public.review_work_request(p_request uuid, p_decision text, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_user uuid;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para revisar' USING ERRCODE = '42501';
  END IF;
  IF w.status <> 'submitted' THEN RAISE EXCEPTION 'No hay un reporte por revisar' USING ERRCODE = '55000'; END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(trim(coalesce(p_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Explica qué hay que corregir' USING ERRCODE = '22023';
  END IF;
  UPDATE public.work_reports SET decision = p_decision, review_note = left(trim(coalesce(p_note, '')), 500), reviewed_by = auth.uid(), reviewed_at = now()
  WHERE request_id = w.id AND decision IS NULL;
  UPDATE public.work_requests
  SET status = CASE WHEN p_decision = 'approved' THEN 'completed' ELSE 'rework' END,
      completed_at = CASE WHEN p_decision = 'approved' THEN now() END, updated_at = now()
  WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'review_' || p_decision, NULL, NULL, left(trim(coalesce(p_note, '')), 500));
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'work.' || p_decision, 'work_request', w.id::text, jsonb_build_object('title', w.title));
  SELECT user_id INTO v_user FROM public.external_members WHERE id = w.assigned_member_id;
  IF v_user IS NOT NULL THEN
    PERFORM public.notify(w.tenant_id, v_user, 'work',
      CASE WHEN p_decision = 'approved' THEN 'Trabajo aprobado: ' ELSE 'Trabajo con correcciones: ' END || w.title,
      left(trim(coalesce(p_note, '')), 300), 'work', w.id);
  END IF;
END;
$$;

CREATE FUNCTION public.cancel_work_request(p_request uuid, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_user uuid;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para cancelar' USING ERRCODE = '42501';
  END IF;
  IF w.status IN ('completed', 'canceled') THEN RAISE EXCEPTION 'La solicitud ya está cerrada' USING ERRCODE = '55000'; END IF;
  IF char_length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Indica el motivo' USING ERRCODE = '22023'; END IF;
  UPDATE public.work_requests SET status = 'canceled', updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'canceled', NULL, NULL, left(trim(p_note), 500));
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'work.canceled', 'work_request', w.id::text, jsonb_build_object('title', w.title, 'note', left(trim(p_note), 500)));
  SELECT user_id INTO v_user FROM public.external_members WHERE id = w.assigned_member_id;
  IF v_user IS NOT NULL THEN
    PERFORM public.notify(w.tenant_id, v_user, 'work', 'Trabajo cancelado: ' || w.title, left(trim(p_note), 300), 'work', w.id);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.work_requests, public.work_events, public.work_evidence, public.work_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.work_requests, public.work_events, public.work_evidence, public.work_reports TO authenticated;

REVOKE ALL ON FUNCTION public.member_is_apt(uuid, uuid, uuid), public.can_upload_evidence_path(text),
  public.work_log(uuid, uuid, text, double precision, double precision, text),
  public.work_notify_staff(uuid, text, text, uuid), public.work_for_assignee(uuid),
  public.work_check_geo(double precision, double precision) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_upload_evidence_path(text) TO authenticated;

REVOKE ALL ON FUNCTION
  public.create_work_request(uuid, text, text, text, text, date, text[], text),
  public.work_assignees(uuid), public.assign_work_request(uuid, uuid),
  public.work_check_in(uuid, double precision, double precision), public.work_check_out(uuid, double precision, double precision),
  public.work_add_evidence(uuid, text, text, text, int, text),
  public.submit_work_report(uuid, text, jsonb, text, text),
  public.review_work_request(uuid, text, text), public.cancel_work_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.create_work_request(uuid, text, text, text, text, date, text[], text),
  public.work_assignees(uuid), public.assign_work_request(uuid, uuid),
  public.work_check_in(uuid, double precision, double precision), public.work_check_out(uuid, double precision, double precision),
  public.work_add_evidence(uuid, text, text, text, int, text),
  public.submit_work_report(uuid, text, jsonb, text, text),
  public.review_work_request(uuid, text, text), public.cancel_work_request(uuid, text) TO authenticated;
