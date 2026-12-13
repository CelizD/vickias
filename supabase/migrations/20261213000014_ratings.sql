-- Fase 10: evaluación de proveedores. Una evaluación por trabajo completado, hecha por el personal.
-- Sin acceso directo a la tabla: todo pasa por funciones.

CREATE TABLE public.work_ratings (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  work_request_id      uuid NOT NULL UNIQUE REFERENCES public.work_requests(id) ON DELETE CASCADE,
  quality              smallint NOT NULL CHECK (quality BETWEEN 1 AND 5),
  punctuality          smallint NOT NULL CHECK (punctuality BETWEEN 1 AND 5),
  safety               smallint NOT NULL CHECK (safety BETWEEN 1 AND 5),
  comment              text NOT NULL DEFAULT '' CHECK (char_length(comment) <= 1000),
  rated_by             uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_ratings_company ON public.work_ratings(tenant_id, external_company_id, created_at DESC);
ALTER TABLE public.work_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_ratings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_ratings FROM PUBLIC, anon, authenticated;

-- Califica (o corrige) un trabajo completado. Solo admin y coordinador.
CREATE FUNCTION public.rate_work(p_request uuid, p_quality int, p_punctuality int, p_safety int, p_comment text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w record;
  v_id uuid;
  v_comment text := btrim(COALESCE(p_comment, ''));
  v_new boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, title, status INTO w FROM public.work_requests WHERE id = p_request;
  IF NOT FOUND OR NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para evaluar este trabajo' USING ERRCODE = '42501';
  END IF;
  IF w.status <> 'completed' THEN RAISE EXCEPTION 'Solo se evalúan trabajos completados' USING ERRCODE = '22023'; END IF;
  IF COALESCE(p_quality, 0) NOT BETWEEN 1 AND 5 OR COALESCE(p_punctuality, 0) NOT BETWEEN 1 AND 5 OR COALESCE(p_safety, 0) NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Las calificaciones van de 1 a 5' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_comment) > 1000 THEN RAISE EXCEPTION 'El comentario admite hasta 1000 caracteres' USING ERRCODE = '22023'; END IF;
  SELECT NOT EXISTS (SELECT 1 FROM public.work_ratings WHERE work_request_id = p_request) INTO v_new;
  INSERT INTO public.work_ratings (tenant_id, external_company_id, work_request_id, quality, punctuality, safety, comment, rated_by)
  VALUES (w.tenant_id, w.external_company_id, p_request, p_quality, p_punctuality, p_safety, v_comment, auth.uid())
  ON CONFLICT (work_request_id) DO UPDATE SET quality = EXCLUDED.quality, punctuality = EXCLUDED.punctuality,
    safety = EXCLUDED.safety, comment = EXCLUDED.comment, rated_by = EXCLUDED.rated_by, updated_at = now()
  RETURNING id INTO v_id;
  IF v_new THEN
    PERFORM public.notify(w.tenant_id, m.user_id, 'work', 'Nueva evaluación: ' || w.title, '', 'work', p_request)
      FROM public.external_members m
     WHERE m.external_company_id = w.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
  END IF;
  RETURN v_id;
END $$;

-- Trabajos completados que aún no tienen evaluación.
CREATE FUNCTION public.unrated_work(p_tenant uuid)
RETURNS TABLE (request_id uuid, title text, company_id uuid, company_name text, completed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT w.id, w.title, c.id, c.name, w.completed_at
    FROM public.work_requests w JOIN public.external_companies c ON c.id = w.external_company_id
   WHERE w.tenant_id = p_tenant AND w.status = 'completed'
     AND NOT EXISTS (SELECT 1 FROM public.work_ratings r WHERE r.work_request_id = w.id)
   ORDER BY w.completed_at DESC NULLS LAST;
END $$;

-- Promedios por proveedor (todo el personal) o solo el propio (responsable del proveedor).
CREATE FUNCTION public.rating_summary(p_tenant uuid)
RETURNS TABLE (company_id uuid, company_name text, ratings int, quality numeric, punctuality numeric, safety numeric, overall numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_staff boolean := public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer']);
BEGIN
  IF NOT v_staff AND NOT EXISTS (
    SELECT 1 FROM public.external_members m WHERE m.tenant_id = p_tenant AND m.user_id = auth.uid() AND m.role = 'ext_admin' AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.id, c.name, count(r.id)::int,
         round(avg(r.quality), 2), round(avg(r.punctuality), 2), round(avg(r.safety), 2),
         round(avg((r.quality + r.punctuality + r.safety) / 3.0), 2)
    FROM public.external_companies c
    JOIN public.work_ratings r ON r.external_company_id = c.id
   WHERE c.tenant_id = p_tenant AND (v_staff OR COALESCE(public.external_role(c.id) = 'ext_admin', false))
   GROUP BY c.id, c.name
   ORDER BY round(avg((r.quality + r.punctuality + r.safety) / 3.0), 2) DESC, c.name;
END $$;

-- Historial de evaluaciones (más recientes primero); p_company NULL = todos los visibles.
CREATE FUNCTION public.list_work_ratings(p_tenant uuid, p_company uuid DEFAULT NULL)
RETURNS TABLE (id uuid, request_id uuid, title text, company_id uuid, company_name text, quality int, punctuality int, safety int, comment text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_staff boolean := public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer']);
BEGIN
  IF NOT v_staff AND NOT EXISTS (
    SELECT 1 FROM public.external_members m WHERE m.tenant_id = p_tenant AND m.user_id = auth.uid() AND m.role = 'ext_admin' AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, w.id, w.title, c.id, c.name, r.quality::int, r.punctuality::int, r.safety::int, r.comment, r.created_at
    FROM public.work_ratings r
    JOIN public.work_requests w ON w.id = r.work_request_id
    JOIN public.external_companies c ON c.id = r.external_company_id
   WHERE r.tenant_id = p_tenant AND (p_company IS NULL OR r.external_company_id = p_company)
     AND (v_staff OR COALESCE(public.external_role(c.id) = 'ext_admin', false))
   ORDER BY r.created_at DESC LIMIT 200;
END $$;

REVOKE ALL ON FUNCTION public.rate_work(uuid, int, int, int, text), public.unrated_work(uuid), public.rating_summary(uuid),
  public.list_work_ratings(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rate_work(uuid, int, int, int, text), public.unrated_work(uuid), public.rating_summary(uuid),
  public.list_work_ratings(uuid, uuid) TO authenticated;
