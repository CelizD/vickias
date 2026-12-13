-- Fase 9 (C): especialidades y experiencia en el perfil, preferencias de aviso por categoría
-- y ficha del técnico para la empresa que contrata.

-- ---------------------------------------------------------------------------
-- Perfil: especialidades y años de experiencia
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN skills           text[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 10),
  ADD COLUMN years_experience smallint CHECK (years_experience BETWEEN 0 AND 60);
GRANT SELECT (skills, years_experience) ON public.profiles TO authenticated;

DROP FUNCTION public.update_my_profile(text, text, text, text, text);
CREATE FUNCTION public.update_my_profile(
  p_full_name text, p_phone text, p_job_title text, p_emergency_name text, p_emergency_phone text,
  p_skills text[], p_years int
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_full_name, ''));
  v_skills text[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF char_length(v_name) NOT BETWEEN 2 AND 120 THEN
    RAISE EXCEPTION 'El nombre debe tener entre 2 y 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF p_years IS NOT NULL AND p_years NOT BETWEEN 0 AND 60 THEN
    RAISE EXCEPTION 'Los años de experiencia van de 0 a 60.' USING ERRCODE = '22023';
  END IF;
  -- Limpia espacios, descarta vacías y repetidas (sin distinguir mayúsculas), conserva el orden.
  SELECT COALESCE(array_agg(s ORDER BY ord), '{}') INTO v_skills FROM (
    SELECT DISTINCT ON (lower(s)) s, ord FROM (
      SELECT btrim(x) AS s, ord FROM unnest(COALESCE(p_skills, '{}')) WITH ORDINALITY AS t(x, ord)
    ) a WHERE s <> '' ORDER BY lower(s), ord
  ) b;
  IF cardinality(v_skills) > 10 THEN RAISE EXCEPTION 'Máximo 10 especialidades.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_skills) x WHERE char_length(x) > 40) THEN
    RAISE EXCEPTION 'Cada especialidad admite hasta 40 caracteres.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles SET
    full_name = v_name,
    phone = btrim(COALESCE(p_phone, '')),
    job_title = btrim(COALESCE(p_job_title, '')),
    emergency_name = btrim(COALESCE(p_emergency_name, '')),
    emergency_phone = btrim(COALESCE(p_emergency_phone, '')),
    skills = v_skills,
    years_experience = p_years
  WHERE id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Perfil no encontrado' USING ERRCODE = 'P0002'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.my_profile()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN (SELECT jsonb_build_object(
    'id', p.id, 'email', p.email, 'full_name', p.full_name, 'phone', p.phone, 'job_title', p.job_title,
    'emergency_name', p.emergency_name, 'emergency_phone', p.emergency_phone, 'avatar_path', p.avatar_path,
    'skills', to_jsonb(p.skills), 'years_experience', p.years_experience)
    FROM public.profiles p WHERE p.id = v_uid);
END $$;

REVOKE ALL ON FUNCTION public.update_my_profile(text, text, text, text, text, text[], int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_profile(text, text, text, text, text, text[], int) TO authenticated;

-- ---------------------------------------------------------------------------
-- Preferencias de aviso: correo, push y categorías silenciadas.
-- Silenciar una categoría solo apaga correo y push; el aviso sigue en la campana de la app.
-- ---------------------------------------------------------------------------
ALTER TABLE public.notification_preferences
  ADD COLUMN push_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN muted_kinds  text[] NOT NULL DEFAULT '{}'
    CHECK (muted_kinds <@ ARRAY['message', 'announcement', 'document_review', 'document_alert', 'work']);

CREATE OR REPLACE FUNCTION public.notify(
  p_tenant uuid, p_user uuid, p_kind text, p_title text, p_body text, p_target text, p_entity uuid
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.notifications (tenant_id, user_id, kind, title, body, target, entity_id, email_state, push_state)
  SELECT p_tenant, p_user, p_kind, left(p_title, 160), left(coalesce(p_body, ''), 300), p_target, p_entity,
    CASE WHEN COALESCE(pr.email_enabled, true) AND NOT COALESCE(p_kind = ANY (pr.muted_kinds), false)
         THEN 'pending' ELSE 'skipped' END,
    CASE WHEN COALESCE(pr.push_enabled, true) AND NOT COALESCE(p_kind = ANY (pr.muted_kinds), false)
              AND EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = p_user)
         THEN 'pending' ELSE 'skipped' END
  FROM (SELECT 1) one
  LEFT JOIN public.notification_preferences pr ON pr.user_id = p_user;
$$;
REVOKE ALL ON FUNCTION public.notify(uuid, uuid, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Ficha del técnico (para el personal de la empresa y el responsable de su proveedor).
-- No incluye el contacto de emergencia: ese dato es solo de su dueño.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.technician_card(p_tenant uuid, p_member uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m record;
  v_works boolean;
BEGIN
  SELECT em.id, em.user_id, em.role, em.status, em.external_company_id AS company_id, c.name AS company_name
    INTO m
    FROM public.external_members em
    JOIN public.external_companies c ON c.id = em.external_company_id
   WHERE em.id = p_member AND em.tenant_id = p_tenant;
  -- COALESCE: external_role devuelve NULL para quien no es del proveedor, y NOT (false OR NULL) sería NULL (= pasaría).
  IF NOT FOUND OR NOT (
       public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer'])
       OR COALESCE(public.external_role(m.company_id) = 'ext_admin', false)
     ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  v_works := m.role IN ('ext_admin', 'ext_technician');
  RETURN jsonb_build_object(
    'member', jsonb_build_object('id', m.id, 'role', m.role, 'status', m.status, 'company_id', m.company_id, 'company_name', m.company_name),
    'profile', (SELECT jsonb_build_object('full_name', p.full_name, 'email', p.email, 'phone', p.phone, 'job_title', p.job_title,
                  'avatar_path', p.avatar_path, 'skills', to_jsonb(p.skills), 'years_experience', p.years_experience)
                FROM public.profiles p WHERE p.id = m.user_id),
    'apt', CASE WHEN v_works THEN public.member_is_apt(p_tenant, m.company_id, m.id) ELSE NULL END,
    'documents', CASE WHEN v_works THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('type_name', i.type_name, 'state', i.state, 'expires_on', i.expires_on) ORDER BY i.type_name)
        FROM public.compliance_items(p_tenant) i WHERE i.company_id = m.company_id AND i.member_id = m.id), '[]'::jsonb)
      ELSE '[]'::jsonb END,
    'courses', CASE WHEN v_works THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('title', c.title, 'required', c.required, 'state', s.state, 'expires_at', s.expires_at)
                         ORDER BY c.required DESC, c.title)
        FROM public.safety_courses c
        CROSS JOIN LATERAL public.course_status_for(c.id, m.user_id) s
        WHERE c.tenant_id = p_tenant AND c.active), '[]'::jsonb)
      ELSE '[]'::jsonb END
  );
END $$;
REVOKE ALL ON FUNCTION public.technician_card(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.technician_card(uuid, uuid) TO authenticated;
