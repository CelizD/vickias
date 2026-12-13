-- Fase 10: incidentes y accidentes. Los reportan el personal y las personas de los proveedores;
-- el personal (admin/coordinador) los gestiona. Sin acceso directo a las tablas.

CREATE TABLE public.incidents (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid REFERENCES public.external_companies(id) ON DELETE SET NULL,
  work_request_id      uuid REFERENCES public.work_requests(id) ON DELETE SET NULL,
  reported_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind                 text NOT NULL CHECK (kind IN ('injury', 'near_miss', 'property_damage', 'environmental', 'other')),
  severity             text NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  title                text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  location             text NOT NULL DEFAULT '' CHECK (char_length(location) <= 200),
  occurred_at          timestamptz NOT NULL,
  status               text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'closed')),
  closed_at            timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_incidents_tenant ON public.incidents(tenant_id, status, created_at DESC);
CREATE INDEX idx_incidents_company ON public.incidents(external_company_id);

CREATE TABLE public.incident_updates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id  uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  author_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind         text NOT NULL CHECK (kind IN ('note', 'status')),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_incident_updates_incident ON public.incident_updates(incident_id, created_at);

ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents FORCE ROW LEVEL SECURITY;
ALTER TABLE public.incident_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_updates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.incidents, public.incident_updates FROM PUBLIC, anon, authenticated;

-- ¿Quien llama puede ver este incidente? Personal: todos. Responsable del proveedor: los de su proveedor.
-- Resto de personas del proveedor: solo los que reportaron ellas.
CREATE FUNCTION public.can_see_incident(p_incident uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.incidents i
     WHERE i.id = p_incident AND (
       public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator', 'viewer'])
       OR i.reported_by = auth.uid()
       OR (i.external_company_id IS NOT NULL AND COALESCE(public.external_role(i.external_company_id) = 'ext_admin', false))
     )
  );
$$;

CREATE FUNCTION public.report_incident(
  p_tenant uuid, p_company uuid, p_work uuid, p_kind text, p_severity text, p_title text,
  p_description text, p_location text, p_occurred_at timestamptz
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_staff boolean;
  v_company uuid := p_company;
  v_id uuid;
  v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  v_staff := public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']);
  IF NOT v_staff THEN
    -- Persona de un proveedor activo (no lector): el incidente queda siempre a nombre de su proveedor.
    SELECT m.external_company_id INTO v_company FROM public.external_members m
     JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
     WHERE m.tenant_id = p_tenant AND m.user_id = v_uid AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
     LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'No tienes permiso para reportar incidentes' USING ERRCODE = '42501'; END IF;
  ELSIF v_company IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = v_company AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Proveedor inválido' USING ERRCODE = '22023';
  END IF;
  IF p_work IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.work_requests w WHERE w.id = p_work AND w.tenant_id = p_tenant AND (v_company IS NULL OR w.external_company_id = v_company)
  ) THEN
    RAISE EXCEPTION 'Trabajo inválido' USING ERRCODE = '22023';
  END IF;
  IF p_kind NOT IN ('injury', 'near_miss', 'property_damage', 'environmental', 'other') OR p_severity NOT IN ('low', 'medium', 'high', 'critical') THEN
    RAISE EXCEPTION 'Tipo o gravedad inválidos' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_occurred_at IS NULL OR p_occurred_at > now() + interval '1 hour' THEN
    RAISE EXCEPTION 'La fecha del incidente no puede ser futura' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.incidents (tenant_id, external_company_id, work_request_id, reported_by, kind, severity, title, description, location, occurred_at)
  VALUES (p_tenant, v_company, p_work, v_uid, p_kind, p_severity, v_title, btrim(COALESCE(p_description, '')), btrim(COALESCE(p_location, '')), p_occurred_at)
  RETURNING id INTO v_id;
  -- Avisa al personal que gestiona (menos a quien lo reportó).
  PERFORM public.notify(p_tenant, t.user_id, 'work',
      CASE WHEN p_severity IN ('high', 'critical') THEN 'Incidente grave: ' ELSE 'Incidente: ' END || v_title, '', 'work', v_id)
    FROM public.tenant_members t WHERE t.tenant_id = p_tenant AND t.role IN ('admin', 'coordinator') AND t.user_id <> v_uid;
  RETURN v_id;
END $$;

CREATE FUNCTION public.add_incident_update(p_incident uuid, p_body text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_body text := btrim(COALESCE(p_body, '')); i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status INTO i FROM public.incidents WHERE id = p_incident;
  IF NOT FOUND OR NOT public.can_see_incident(p_incident) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  -- Quien solo puede ver como lector del personal no escribe.
  IF NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) AND public.has_tenant_role(i.tenant_id, ARRAY['viewer']) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  IF i.status = 'closed' THEN RAISE EXCEPTION 'El incidente está cerrado' USING ERRCODE = '22023'; END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'La nota debe tener entre 1 y 2000 caracteres' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.incident_updates (incident_id, tenant_id, author_id, kind, body) VALUES (p_incident, i.tenant_id, auth.uid(), 'note', v_body);
  UPDATE public.incidents SET updated_at = now() WHERE id = p_incident;
END $$;

-- Cambia el estado (solo admin/coordinador). Cerrar exige una nota; reabrir está permitido.
CREATE FUNCTION public.set_incident_status(p_incident uuid, p_status text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status, title, reported_by INTO i FROM public.incidents WHERE id = p_incident;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar este incidente' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('open', 'investigating', 'closed') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  IF p_status = i.status THEN RAISE EXCEPTION 'El incidente ya está en ese estado' USING ERRCODE = '22023'; END IF;
  IF p_status = 'closed' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para cerrar escribe cómo se resolvió' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.incidents SET status = p_status, closed_at = CASE WHEN p_status = 'closed' THEN now() END, updated_at = now() WHERE id = p_incident;
  INSERT INTO public.incident_updates (incident_id, tenant_id, author_id, kind, body)
  VALUES (p_incident, i.tenant_id, auth.uid(), 'status',
          CASE p_status WHEN 'closed' THEN 'Cerrado' WHEN 'investigating' THEN 'En investigación' ELSE 'Reabierto' END
          || CASE WHEN v_note <> '' THEN ': ' || v_note ELSE '' END);
  IF i.reported_by IS NOT NULL AND i.reported_by <> auth.uid() THEN
    PERFORM public.notify(i.tenant_id, i.reported_by, 'work', 'Incidente actualizado: ' || i.title, '', 'work', p_incident);
  END IF;
END $$;

CREATE FUNCTION public.list_incidents(p_tenant uuid, p_status text DEFAULT NULL)
RETURNS TABLE (id uuid, title text, kind text, severity text, status text, location text, occurred_at timestamptz,
               company_id uuid, company_name text, reporter text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT i.id, i.title, i.kind, i.severity, i.status, i.location, i.occurred_at, i.external_company_id, c.name,
         COALESCE(NULLIF(p.full_name, ''), p.email, ''), i.created_at
    FROM public.incidents i
    LEFT JOIN public.external_companies c ON c.id = i.external_company_id
    LEFT JOIN public.profiles p ON p.id = i.reported_by
   WHERE i.tenant_id = p_tenant AND (p_status IS NULL OR i.status = p_status) AND public.can_see_incident(i.id)
   ORDER BY (i.status = 'closed'), i.occurred_at DESC LIMIT 300;
END $$;

CREATE FUNCTION public.incident_detail(p_incident uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.can_see_incident(p_incident) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  SELECT * INTO i FROM public.incidents WHERE id = p_incident;
  RETURN jsonb_build_object(
    'id', i.id, 'title', i.title, 'kind', i.kind, 'severity', i.severity, 'status', i.status,
    'description', i.description, 'location', i.location, 'occurred_at', i.occurred_at, 'closed_at', i.closed_at,
    'company_name', (SELECT c.name FROM public.external_companies c WHERE c.id = i.external_company_id),
    'work_title', (SELECT w.title FROM public.work_requests w WHERE w.id = i.work_request_id),
    'reporter', (SELECT COALESCE(NULLIF(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = i.reported_by),
    'updates', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', u.kind, 'body', u.body, 'created_at', u.created_at,
                  'author', (SELECT COALESCE(NULLIF(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = u.author_id)) ORDER BY u.created_at)
                FROM public.incident_updates u WHERE u.incident_id = i.id), '[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION public.can_see_incident(uuid), public.report_incident(uuid, uuid, uuid, text, text, text, text, text, timestamptz),
  public.add_incident_update(uuid, text), public.set_incident_status(uuid, text, text), public.list_incidents(uuid, text),
  public.incident_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_incident(uuid, uuid, uuid, text, text, text, text, text, timestamptz),
  public.add_incident_update(uuid, text), public.set_incident_status(uuid, text, text), public.list_incidents(uuid, text),
  public.incident_detail(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.can_see_incident(uuid) FROM authenticated;
