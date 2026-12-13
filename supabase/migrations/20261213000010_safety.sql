-- QSS Communication · Fase 8: seguridad e inducciones.
--   1) Cursos/inducciones con examen calificado en el servidor; los obligatorios cuentan para «Apto».
--   2) Permisos de trabajo (altura, espacio confinado, etc.) que se exigen antes de registrar la entrada.
--   3) Pase de acceso (código/QR) que el personal verifica en la puerta, con bitácora de entradas y salidas.
-- Las tablas solo se leen; todo se escribe con funciones. Las respuestas correctas nunca llegan al navegador.

-- ---------------------------------------------------------------------------
-- Cursos
-- ---------------------------------------------------------------------------
CREATE TABLE public.safety_courses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  title           text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description     text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  material        text NOT NULL DEFAULT '' CHECK (char_length(material) <= 8000),
  validity_months int CHECK (validity_months IS NULL OR validity_months BETWEEN 1 AND 120),
  pass_score      int CHECK (pass_score IS NULL OR pass_score BETWEEN 1 AND 100), -- NULL = solo acuse de lectura
  required        boolean NOT NULL DEFAULT false,
  active          boolean NOT NULL DEFAULT true,
  created_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_safety_courses_tenant ON public.safety_courses(tenant_id, active);

CREATE TABLE public.safety_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id     uuid NOT NULL REFERENCES public.safety_courses(id) ON DELETE CASCADE,
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  pos           int NOT NULL CHECK (pos >= 1),
  question      text NOT NULL CHECK (char_length(question) BETWEEN 3 AND 300),
  options       jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 6),
  correct_index int NOT NULL CHECK (correct_index >= 0),
  UNIQUE (course_id, pos)
);

CREATE TABLE public.safety_completions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  course_id    uuid NOT NULL REFERENCES public.safety_courses(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  member_id    uuid REFERENCES public.external_members(id) ON DELETE SET NULL,
  method       text NOT NULL CHECK (method IN ('online', 'in_person')),
  score        int CHECK (score IS NULL OR score BETWEEN 0 AND 100),
  passed       boolean NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  expires_at   date,
  recorded_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  note         text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300)
);
CREATE INDEX idx_safety_completions_lookup ON public.safety_completions(course_id, user_id, completed_at DESC);

-- ---------------------------------------------------------------------------
-- Permisos de trabajo
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_requests
  ADD COLUMN permit_kinds text[] NOT NULL DEFAULT '{}'
  CHECK (permit_kinds <@ ARRAY['height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other']);

CREATE TABLE public.work_permits (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  request_id   uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other')),
  hazards      text NOT NULL CHECK (char_length(hazards) BETWEEN 5 AND 1000),
  measures     text NOT NULL CHECK (char_length(measures) BETWEEN 5 AND 1000),
  status       text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'closed', 'canceled')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at  timestamptz,
  review_note  text NOT NULL DEFAULT '' CHECK (char_length(review_note) <= 500),
  valid_from   timestamptz,
  valid_until  timestamptz,
  closed_at    timestamptz,
  CHECK (status NOT IN ('approved') OR (valid_from IS NOT NULL AND valid_until > valid_from))
);
CREATE INDEX idx_work_permits_request ON public.work_permits(request_id, status);
-- Un solo permiso abierto por tipo y trabajo.
CREATE UNIQUE INDEX uq_work_permits_open ON public.work_permits(request_id, kind) WHERE status IN ('requested', 'approved');

-- ---------------------------------------------------------------------------
-- Pase de acceso y bitácora de entradas
-- ---------------------------------------------------------------------------
CREATE TABLE public.access_passes (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-F]{16}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.access_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  member_id  uuid REFERENCES public.external_members(id) ON DELETE SET NULL,
  company_id uuid REFERENCES public.external_companies(id) ON DELETE SET NULL,
  kind       text NOT NULL CHECK (kind IN ('entry', 'exit', 'denied', 'invalid')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_access_events_tenant ON public.access_events(tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- RLS (solo lectura; las tablas sensibles no se leen directamente)
-- ---------------------------------------------------------------------------
ALTER TABLE public.safety_courses     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.safety_questions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.safety_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_permits       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_passes      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.safety_courses     FORCE ROW LEVEL SECURITY;
ALTER TABLE public.safety_questions   FORCE ROW LEVEL SECURITY;
ALTER TABLE public.safety_completions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_permits       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.access_passes      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.access_events      FORCE ROW LEVEL SECURITY;

CREATE POLICY safety_courses_select ON public.safety_courses FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id) OR (active AND public.is_external_of_tenant(tenant_id)));
CREATE POLICY safety_completions_select ON public.safety_completions FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id) OR user_id = auth.uid());
CREATE POLICY work_permits_select ON public.work_permits FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));

REVOKE ALL ON public.safety_courses, public.safety_questions, public.safety_completions, public.work_permits,
  public.access_passes, public.access_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.safety_courses, public.safety_completions, public.work_permits TO authenticated;

CREATE TRIGGER trg_writable_safety_courses BEFORE INSERT ON public.safety_courses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_work_permits BEFORE INSERT ON public.work_permits
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

-- ---------------------------------------------------------------------------
-- Estado de un curso para una persona (interno)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.course_status_for(p_course uuid, p_user uuid)
RETURNS TABLE (state text, completed_at timestamptz, expires_at date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT
    CASE WHEN v.id IS NOT NULL THEN
           CASE WHEN v.expires_at IS NOT NULL AND v.expires_at <= current_date + 30 THEN 'expiring' ELSE 'valid' END
         WHEN x.id IS NOT NULL THEN 'expired'
         ELSE 'missing' END,
    COALESCE(v.completed_at, x.completed_at),
    COALESCE(v.expires_at, x.expires_at)
  FROM (SELECT 1) one
  LEFT JOIN LATERAL (
    SELECT id, completed_at, expires_at FROM public.safety_completions
    WHERE course_id = p_course AND user_id = p_user AND passed AND (expires_at IS NULL OR expires_at >= current_date)
    ORDER BY completed_at DESC LIMIT 1
  ) v ON true
  LEFT JOIN LATERAL (
    SELECT id, completed_at, expires_at FROM public.safety_completions
    WHERE course_id = p_course AND user_id = p_user AND passed AND expires_at < current_date
    ORDER BY completed_at DESC LIMIT 1
  ) x ON true;
$$;

-- Cursos obligatorios que le faltan o tiene vencidos a un miembro externo.
CREATE FUNCTION public.member_course_gaps(p_tenant uuid, p_member uuid)
RETURNS TABLE (course_id uuid, title text, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, c.title, s.state
  FROM public.external_members m
  JOIN public.safety_courses c ON c.tenant_id = m.tenant_id AND c.active AND c.required
  CROSS JOIN LATERAL public.course_status_for(c.id, m.user_id) s
  WHERE m.id = p_member AND m.tenant_id = p_tenant AND m.role IN ('ext_admin', 'ext_technician')
    AND s.state IN ('missing', 'expired');
$$;

-- «Apto» ahora también exige los cursos obligatorios vigentes.
CREATE OR REPLACE FUNCTION public.member_is_apt(p_tenant uuid, p_company uuid, p_member uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.compliance_items(p_tenant) i
    WHERE i.company_id = p_company AND (i.member_id IS NULL OR i.member_id = p_member)
      AND i.state NOT IN ('valid', 'expiring')
  ) AND NOT EXISTS (SELECT 1 FROM public.member_course_gaps(p_tenant, p_member));
$$;

-- ---------------------------------------------------------------------------
-- Administración de cursos (personal admin/coordinador)
-- ---------------------------------------------------------------------------
-- p_questions: [{"question": "...", "options": ["a","b"], "correct": 0}, ...]
CREATE FUNCTION public.save_safety_course(
  p_tenant uuid, p_id uuid, p_title text, p_description text, p_material text,
  p_validity_months int, p_pass_score int, p_required boolean, p_active boolean, p_questions jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
  q record;
  v_n int := 0;
  v_opts int;
BEGIN
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para administrar cursos' USING ERRCODE = '42501';
  END IF;
  IF p_questions IS NOT NULL AND jsonb_typeof(p_questions) <> 'array' THEN RAISE EXCEPTION 'Preguntas inválidas' USING ERRCODE = '22023'; END IF;
  v_n := CASE WHEN p_pass_score IS NULL THEN 0 ELSE COALESCE(jsonb_array_length(p_questions), 0) END;
  IF p_pass_score IS NOT NULL AND (v_n < 1 OR v_n > 30) THEN
    RAISE EXCEPTION 'Un curso con examen necesita de 1 a 30 preguntas' USING ERRCODE = '22023';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.safety_courses (tenant_id, title, description, material, validity_months, pass_score, required, active, created_by)
    VALUES (p_tenant, trim(p_title), trim(coalesce(p_description, '')), trim(coalesce(p_material, '')), p_validity_months, p_pass_score,
            COALESCE(p_required, false), COALESCE(p_active, true), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.safety_courses SET title = trim(p_title), description = trim(coalesce(p_description, '')), material = trim(coalesce(p_material, '')),
      validity_months = p_validity_months, pass_score = p_pass_score, required = COALESCE(p_required, false), active = COALESCE(p_active, true), updated_at = now()
    WHERE id = p_id AND tenant_id = p_tenant RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002'; END IF;
  END IF;

  DELETE FROM public.safety_questions WHERE course_id = v_id;
  IF v_n > 0 THEN
    FOR q IN SELECT e.value AS j, e.ordinality AS pos FROM jsonb_array_elements(p_questions) WITH ORDINALITY e(value, ordinality) LOOP
      IF jsonb_typeof(q.j -> 'options') IS DISTINCT FROM 'array' OR jsonb_typeof(q.j -> 'question') IS DISTINCT FROM 'string'
         OR jsonb_typeof(q.j -> 'correct') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'Pregunta % inválida', q.pos USING ERRCODE = '22023';
      END IF;
      v_opts := jsonb_array_length(q.j -> 'options');
      IF (q.j ->> 'correct')::numeric % 1 <> 0 OR (q.j ->> 'correct')::int NOT BETWEEN 0 AND v_opts - 1 THEN
        RAISE EXCEPTION 'La respuesta correcta de la pregunta % no coincide con sus opciones', q.pos USING ERRCODE = '22023';
      END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(q.j -> 'options') o WHERE jsonb_typeof(o) <> 'string' OR char_length(trim(o #>> '{}')) NOT BETWEEN 1 AND 200) THEN
        RAISE EXCEPTION 'Las opciones de la pregunta % deben ser texto de hasta 200 caracteres', q.pos USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.safety_questions (course_id, tenant_id, pos, question, options, correct_index)
      VALUES (v_id, p_tenant, q.pos::int, trim(q.j ->> 'question'), q.j -> 'options', (q.j ->> 'correct')::int);
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, auth.uid(), CASE WHEN p_id IS NULL THEN 'safety.course_created' ELSE 'safety.course_updated' END, 'safety_course', v_id::text,
          jsonb_build_object('title', trim(p_title), 'required', COALESCE(p_required, false)));
  RETURN v_id;
END;
$$;

-- Preguntas con su respuesta correcta, solo para quien edita.
CREATE FUNCTION public.course_questions_staff(p_course uuid)
RETURNS TABLE (pos int, question text, options jsonb, correct_index int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.safety_courses WHERE id = p_course;
  IF v_tenant IS NULL OR NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT q.pos, q.question, q.options, q.correct_index FROM public.safety_questions q WHERE q.course_id = p_course ORDER BY q.pos;
END;
$$;

-- Preguntas SIN respuesta correcta, para quien toma el curso.
CREATE FUNCTION public.course_questions_to_take(p_course uuid)
RETURNS TABLE (pos int, question text, options jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.safety_courses WHERE id = p_course AND active;
  IF v_tenant IS NULL OR NOT public.is_external_of_tenant(v_tenant) THEN
    RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT q.pos, q.question, q.options FROM public.safety_questions q WHERE q.course_id = p_course ORDER BY q.pos;
END;
$$;

-- ---------------------------------------------------------------------------
-- Tomar un curso (calificación en el servidor)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.submit_course_attempt(p_course uuid, p_answers int[])
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c public.safety_courses;
  v_user uuid := auth.uid();
  v_member uuid;
  n int;
  v_ok int;
  v_score int;
  v_passed boolean;
  v_exp date;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  SELECT * INTO c FROM public.safety_courses WHERE id = p_course AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Curso no disponible' USING ERRCODE = 'P0002'; END IF;
  SELECT m.id INTO v_member FROM public.external_members m JOIN public.external_companies ec ON ec.id = m.external_company_id
  WHERE m.tenant_id = c.tenant_id AND m.user_id = v_user AND m.status = 'active' AND ec.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
  ORDER BY m.created_at LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Curso no disponible' USING ERRCODE = 'P0002'; END IF;

  IF c.pass_score IS NULL THEN
    v_passed := true;
    v_score := NULL;
  ELSE
    -- Evita adivinar a base de intentos.
    IF (SELECT count(*) FROM public.safety_completions WHERE course_id = c.id AND user_id = v_user AND method = 'online' AND completed_at > now() - interval '24 hours') >= 6 THEN
      RAISE EXCEPTION 'Llegaste al máximo de intentos de hoy. Inténtalo mañana.' USING ERRCODE = '55000';
    END IF;
    SELECT count(*) INTO n FROM public.safety_questions WHERE course_id = c.id;
    IF p_answers IS NULL OR cardinality(p_answers) <> n THEN RAISE EXCEPTION 'Responde todas las preguntas' USING ERRCODE = '22023'; END IF;
    SELECT count(*) INTO v_ok FROM public.safety_questions q WHERE q.course_id = c.id AND p_answers[q.pos] = q.correct_index;
    v_score := round(100.0 * v_ok / n)::int;
    v_passed := v_score >= c.pass_score;
  END IF;
  v_exp := CASE WHEN v_passed AND c.validity_months IS NOT NULL THEN (current_date + make_interval(months => c.validity_months))::date END;

  INSERT INTO public.safety_completions (tenant_id, course_id, user_id, member_id, method, score, passed, expires_at)
  VALUES (c.tenant_id, c.id, v_user, v_member, 'online', v_score, v_passed, v_exp);
  RETURN jsonb_build_object('passed', v_passed, 'score', v_score, 'expires_at', v_exp);
END;
$$;

-- Inducción presencial: la registra el personal.
CREATE FUNCTION public.record_course_completion(p_course uuid, p_member uuid, p_date date, p_note text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c public.safety_courses;
  m public.external_members;
  v_id uuid;
  v_date date := COALESCE(p_date, current_date);
BEGIN
  SELECT * INTO c FROM public.safety_courses WHERE id = p_course;
  IF NOT FOUND OR NOT public.has_tenant_role(c.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO m FROM public.external_members WHERE id = p_member AND tenant_id = c.tenant_id AND status = 'active' AND role IN ('ext_admin', 'ext_technician');
  IF NOT FOUND THEN RAISE EXCEPTION 'Persona no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF v_date > current_date OR v_date < current_date - 1825 THEN RAISE EXCEPTION 'Fecha inválida' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.safety_completions (tenant_id, course_id, user_id, member_id, method, passed, completed_at, expires_at, recorded_by, note)
  VALUES (c.tenant_id, c.id, m.user_id, m.id, 'in_person', true, v_date::timestamptz,
          CASE WHEN c.validity_months IS NOT NULL THEN (v_date + make_interval(months => c.validity_months))::date END,
          auth.uid(), left(trim(coalesce(p_note, '')), 300))
  RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (c.tenant_id, auth.uid(), 'safety.completion_recorded', 'safety_course', c.id::text, jsonb_build_object('member', m.id, 'date', v_date));
  RETURN v_id;
END;
$$;

-- Mis cursos y su estado (persona externa).
CREATE FUNCTION public.my_safety_status(p_tenant uuid)
RETURNS TABLE (course_id uuid, title text, description text, required boolean, validity_months int, has_quiz boolean,
               state text, completed_at timestamptz, expires_at date, attempts_today int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_external_of_tenant(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT c.id, c.title, c.description, c.required, c.validity_months, c.pass_score IS NOT NULL,
         s.state, s.completed_at, s.expires_at,
         (SELECT count(*)::int FROM public.safety_completions x WHERE x.course_id = c.id AND x.user_id = auth.uid() AND x.method = 'online' AND x.completed_at > now() - interval '24 hours')
  FROM public.safety_courses c
  CROSS JOIN LATERAL public.course_status_for(c.id, auth.uid()) s
  WHERE c.tenant_id = p_tenant AND c.active
  ORDER BY c.required DESC, c.title;
END;
$$;

-- Matriz de cumplimiento para el personal.
CREATE FUNCTION public.safety_overview(p_tenant uuid)
RETURNS TABLE (company_id uuid, company_name text, member_id uuid, member_name text, course_id uuid, course_title text,
               required boolean, state text, expires_at date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_tenant_member(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT ec.id, ec.name, m.id, COALESCE(NULLIF(p.full_name, ''), p.email), c.id, c.title, c.required, s.state, s.expires_at
  FROM public.external_members m
  JOIN public.external_companies ec ON ec.id = m.external_company_id AND ec.status = 'active'
  JOIN public.profiles p ON p.id = m.user_id
  JOIN public.safety_courses c ON c.tenant_id = m.tenant_id AND c.active
  CROSS JOIN LATERAL public.course_status_for(c.id, m.user_id) s
  WHERE m.tenant_id = p_tenant AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
  ORDER BY ec.name, 4, c.title;
END;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de trabajo: funciones
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.set_work_permit_kinds(p_request uuid, p_kinds text[])
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests; v_kinds text[];
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF w.status NOT IN ('open', 'assigned', 'rework') THEN RAISE EXCEPTION 'Ya no se pueden cambiar los permisos requeridos' USING ERRCODE = '55000'; END IF;
  v_kinds := COALESCE((SELECT array_agg(DISTINCT k ORDER BY k) FROM unnest(COALESCE(p_kinds, ARRAY[]::text[])) k), ARRAY[]::text[]);
  IF NOT (v_kinds <@ ARRAY['height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other']) THEN
    RAISE EXCEPTION 'Tipo de permiso inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE public.work_requests SET permit_kinds = v_kinds, updated_at = now() WHERE id = w.id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'safety.permits_required', 'work_request', w.id::text, jsonb_build_object('kinds', v_kinds));
END;
$$;

CREATE FUNCTION public.request_work_permit(p_request uuid, p_kind text, p_hazards text, p_measures text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests; v_id uuid;
BEGIN
  w := public.work_for_assignee(p_request);
  IF w.status NOT IN ('assigned', 'in_progress', 'rework') THEN RAISE EXCEPTION 'No puedes pedir permisos en este estado' USING ERRCODE = '55000'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other') THEN
    RAISE EXCEPTION 'Tipo de permiso inválido' USING ERRCODE = '22023';
  END IF;
  IF char_length(trim(coalesce(p_hazards, ''))) < 5 OR char_length(trim(coalesce(p_measures, ''))) < 5 THEN
    RAISE EXCEPTION 'Describe los riesgos y las medidas de control' USING ERRCODE = '22023';
  END IF;
  -- Un permiso aprobado que ya venció se cierra para poder pedir otro.
  UPDATE public.work_permits SET status = 'closed', closed_at = now()
   WHERE request_id = w.id AND kind = p_kind AND status = 'approved' AND valid_until <= now();
  IF EXISTS (SELECT 1 FROM public.work_permits WHERE request_id = w.id AND kind = p_kind AND status IN ('requested', 'approved')) THEN
    RAISE EXCEPTION 'Ya hay un permiso de este tipo en curso' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.work_permits (tenant_id, request_id, kind, hazards, measures, requested_by)
  VALUES (w.tenant_id, w.id, p_kind, trim(p_hazards), trim(p_measures), auth.uid())
  RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'safety.permit_requested', 'work_permit', v_id::text, jsonb_build_object('request', w.id, 'kind', p_kind));
  PERFORM public.work_notify_staff(w.tenant_id, 'Permiso de trabajo por revisar: ' || w.title, 'Un técnico pidió un permiso.', w.id);
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.review_work_permit(p_permit uuid, p_approve boolean, p_note text, p_hours int DEFAULT 12)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.work_permits; w public.work_requests; v_user uuid;
BEGIN
  SELECT * INTO p FROM public.work_permits WHERE id = p_permit FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(p.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Permiso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF p.status <> 'requested' THEN RAISE EXCEPTION 'Este permiso ya fue revisado' USING ERRCODE = '55000'; END IF;
  IF p_approve IS NULL THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF p_approve THEN
    IF p_hours IS NULL OR p_hours NOT BETWEEN 1 AND 168 THEN RAISE EXCEPTION 'La vigencia debe ser de 1 a 168 horas' USING ERRCODE = '22023'; END IF;
    UPDATE public.work_permits SET status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), review_note = left(trim(coalesce(p_note, '')), 500),
      valid_from = now(), valid_until = now() + make_interval(hours => p_hours) WHERE id = p.id;
  ELSE
    IF char_length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Indica el motivo del rechazo' USING ERRCODE = '22023'; END IF;
    UPDATE public.work_permits SET status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), review_note = left(trim(p_note), 500) WHERE id = p.id;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p.tenant_id, auth.uid(), CASE WHEN p_approve THEN 'safety.permit_approved' ELSE 'safety.permit_rejected' END, 'work_permit', p.id::text,
          jsonb_build_object('request', p.request_id, 'kind', p.kind));
  SELECT * INTO w FROM public.work_requests WHERE id = p.request_id;
  SELECT m.user_id INTO v_user FROM public.external_members m WHERE m.id = w.assigned_member_id;
  IF v_user IS NOT NULL THEN
    PERFORM public.notify(p.tenant_id, v_user, 'work', CASE WHEN p_approve THEN 'Permiso aprobado: ' ELSE 'Permiso rechazado: ' END || w.title, '', 'work', w.id);
  END IF;
END;
$$;

-- Lo cierra el personal o quien tiene asignado el trabajo (si no se había aprobado, se cancela).
CREATE FUNCTION public.close_work_permit(p_permit uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.work_permits; w public.work_requests; v_staff boolean; v_assignee boolean;
BEGIN
  SELECT * INTO p FROM public.work_permits WHERE id = p_permit FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permiso no encontrado' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO w FROM public.work_requests WHERE id = p.request_id;
  v_staff := public.has_tenant_role(p.tenant_id, ARRAY['admin', 'coordinator']);
  v_assignee := EXISTS (SELECT 1 FROM public.external_members m WHERE m.id = w.assigned_member_id AND m.user_id = auth.uid() AND m.status = 'active');
  IF NOT (v_staff OR v_assignee) THEN RAISE EXCEPTION 'Permiso no encontrado' USING ERRCODE = 'P0002'; END IF;
  IF p.status = 'approved' THEN
    UPDATE public.work_permits SET status = 'closed', closed_at = now() WHERE id = p.id;
  ELSIF p.status = 'requested' THEN
    UPDATE public.work_permits SET status = 'canceled', closed_at = now() WHERE id = p.id;
  ELSE
    RAISE EXCEPTION 'Este permiso ya no está activo' USING ERRCODE = '55000';
  END IF;
END;
$$;

-- Entrada: además de Apto, exige los permisos requeridos aprobados y vigentes.
CREATE OR REPLACE FUNCTION public.work_check_in(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_at timestamptz;
  v_missing text;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.check_in_at IS NOT NULL THEN RETURN; END IF; -- ya registrada (reintento)
  IF w.status <> 'assigned' THEN RAISE EXCEPTION 'No puedes registrar entrada en este estado' USING ERRCODE = '55000'; END IF;
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, w.assigned_member_id) THEN
    RAISE EXCEPTION 'No puedes iniciar: tienes documentos o cursos obligatorios vencidos o faltantes (no eres Apto)' USING ERRCODE = '55000';
  END IF;
  SELECT string_agg(k, ', ') INTO v_missing FROM unnest(w.permit_kinds) k
  WHERE NOT EXISTS (
    SELECT 1 FROM public.work_permits p
    WHERE p.request_id = w.id AND p.kind = k AND p.status = 'approved' AND p.valid_from <= now() AND p.valid_until > now()
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Falta un permiso de trabajo aprobado y vigente (%)', v_missing USING ERRCODE = '55000';
  END IF;
  v_at := greatest(public.work_bounded_time(p_at), w.assigned_at);
  UPDATE public.work_requests SET status = 'in_progress', check_in_at = v_at, updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_in', p_lat, p_lng, '', p_at);
END;
$$;

-- Salida: los permisos aprobados se cierran solos.
CREATE OR REPLACE FUNCTION public.work_check_out(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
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
  UPDATE public.work_permits SET status = 'closed', closed_at = now() WHERE request_id = w.id AND status IN ('approved', 'requested');
  PERFORM public.work_log(w.id, w.tenant_id, 'check_out', p_lat, p_lng, '', p_at);
END;
$$;

-- ---------------------------------------------------------------------------
-- Pase de acceso
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.my_access_pass()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_code text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.external_members m JOIN public.external_companies c ON c.id = m.external_company_id
    WHERE m.user_id = auth.uid() AND m.status = 'active' AND c.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.access_passes (user_id, code) VALUES (auth.uid(), upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)))
  ON CONFLICT (user_id) DO NOTHING;
  SELECT code INTO v_code FROM public.access_passes WHERE user_id = auth.uid();
  RETURN v_code;
END;
$$;

-- Si se pierde o se comparte el código, se cambia por uno nuevo.
CREATE FUNCTION public.rotate_my_access_pass()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.my_access_pass();
  UPDATE public.access_passes SET code = upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)), created_at = now() WHERE user_id = auth.uid();
  RETURN (SELECT code FROM public.access_passes WHERE user_id = auth.uid());
END;
$$;

-- p_action: 'check' (solo consulta), 'entry' o 'exit' (registran en la bitácora).
CREATE FUNCTION public.verify_access_pass(p_tenant uuid, p_code text, p_action text DEFAULT 'check')
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Fa-f]', '', 'g'));
  v_user uuid;
  m public.external_members;
  v_company text;
  v_name text;
  v_apt boolean;
  v_issues jsonb;
  v_allowed boolean;
BEGIN
  IF NOT public.is_tenant_member(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  IF p_action NOT IN ('check', 'entry', 'exit') THEN RAISE EXCEPTION 'Acción inválida' USING ERRCODE = '22023'; END IF;
  IF p_action <> 'check' AND NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para registrar accesos' USING ERRCODE = '42501';
  END IF;
  -- Freno a quien prueba códigos al azar.
  IF (SELECT count(*) FROM public.access_events WHERE tenant_id = p_tenant AND created_by = auth.uid() AND kind = 'invalid' AND created_at > now() - interval '10 minutes') >= 10 THEN
    RAISE EXCEPTION 'Demasiados códigos inválidos. Espera unos minutos.' USING ERRCODE = '55000';
  END IF;

  SELECT user_id INTO v_user FROM public.access_passes WHERE code = v_code;
  IF v_user IS NOT NULL THEN
    SELECT m2.* INTO m FROM public.external_members m2 JOIN public.external_companies c ON c.id = m2.external_company_id
    WHERE m2.user_id = v_user AND m2.tenant_id = p_tenant AND m2.status = 'active' AND c.status = 'active' AND m2.role IN ('ext_admin', 'ext_technician')
    ORDER BY m2.created_at LIMIT 1;
  END IF;
  IF v_user IS NULL OR m.id IS NULL THEN
    INSERT INTO public.access_events (tenant_id, kind, created_by) VALUES (p_tenant, 'invalid', auth.uid());
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT c.name INTO v_company FROM public.external_companies c WHERE c.id = m.external_company_id;
  SELECT COALESCE(NULLIF(p.full_name, ''), p.email) INTO v_name FROM public.profiles p WHERE p.id = v_user;
  v_apt := public.member_is_apt(p_tenant, m.external_company_id, m.id);
  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v_issues FROM (
    SELECT 'document' AS kind, i.type_name AS name, i.state
      FROM public.compliance_items(p_tenant) i
      WHERE i.company_id = m.external_company_id AND (i.member_id IS NULL OR i.member_id = m.id) AND i.state NOT IN ('valid', 'expiring')
    UNION ALL
    SELECT 'course', g.title, g.state FROM public.member_course_gaps(p_tenant, m.id) g
  ) x;

  v_allowed := CASE p_action WHEN 'entry' THEN v_apt ELSE true END;
  IF p_action = 'entry' THEN
    INSERT INTO public.access_events (tenant_id, user_id, member_id, company_id, kind, created_by)
    VALUES (p_tenant, v_user, m.id, m.external_company_id, CASE WHEN v_apt THEN 'entry' ELSE 'denied' END, auth.uid());
  ELSIF p_action = 'exit' THEN
    INSERT INTO public.access_events (tenant_id, user_id, member_id, company_id, kind, created_by)
    VALUES (p_tenant, v_user, m.id, m.external_company_id, 'exit', auth.uid());
  END IF;
  RETURN jsonb_build_object('found', true, 'member_id', m.id, 'name', v_name, 'company', v_company, 'role', m.role,
                            'apt', v_apt, 'allowed', v_allowed, 'action', p_action, 'issues', v_issues);
END;
$$;

CREATE FUNCTION public.list_access_events(p_tenant uuid, p_limit int DEFAULT 50)
RETURNS TABLE (id uuid, kind text, person text, company text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_tenant_member(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT e.id, e.kind, COALESCE(NULLIF(p.full_name, ''), p.email), c.name, e.created_at
  FROM public.access_events e
  LEFT JOIN public.profiles p ON p.id = e.user_id
  LEFT JOIN public.external_companies c ON c.id = e.company_id
  WHERE e.tenant_id = p_tenant AND e.kind <> 'invalid'
  ORDER BY e.created_at DESC
  LIMIT least(greatest(COALESCE(p_limit, 50), 1), 200);
END;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de ejecución
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.course_status_for(uuid, uuid), public.member_course_gaps(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION
  public.save_safety_course(uuid, uuid, text, text, text, int, int, boolean, boolean, jsonb),
  public.course_questions_staff(uuid), public.course_questions_to_take(uuid),
  public.submit_course_attempt(uuid, int[]), public.record_course_completion(uuid, uuid, date, text),
  public.my_safety_status(uuid), public.safety_overview(uuid),
  public.set_work_permit_kinds(uuid, text[]), public.request_work_permit(uuid, text, text, text),
  public.review_work_permit(uuid, boolean, text, int), public.close_work_permit(uuid),
  public.my_access_pass(), public.rotate_my_access_pass(),
  public.verify_access_pass(uuid, text, text), public.list_access_events(uuid, int)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.save_safety_course(uuid, uuid, text, text, text, int, int, boolean, boolean, jsonb),
  public.course_questions_staff(uuid), public.course_questions_to_take(uuid),
  public.submit_course_attempt(uuid, int[]), public.record_course_completion(uuid, uuid, date, text),
  public.my_safety_status(uuid), public.safety_overview(uuid),
  public.set_work_permit_kinds(uuid, text[]), public.request_work_permit(uuid, text, text, text),
  public.review_work_permit(uuid, boolean, text, int), public.close_work_permit(uuid),
  public.my_access_pass(), public.rotate_my_access_pass(),
  public.verify_access_pass(uuid, text, text), public.list_access_events(uuid, int)
  TO authenticated;

-- Retención: la bitácora de accesos (quién entró y cuándo) se conserva 1 año; los intentos con código inválido, 30 días.
CREATE OR REPLACE FUNCTION public.retention_cleanup()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n_notif int; n_events int; n_outbox int; n_rate int; n_inv int; n_access int;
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

  RETURN jsonb_build_object('notifications', n_notif, 'qss_events', n_events, 'qss_outbox', n_outbox,
                            'rate_limits', n_rate, 'invitations', n_inv, 'access_events', n_access);
END $$;
