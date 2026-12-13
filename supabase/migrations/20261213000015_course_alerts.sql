-- Fase 10: avisos de vencimiento de cursos de seguridad (30 días, 7 días y vencido).
-- Los genera el cron diario; es idempotente. Avisan al técnico y al responsable de su proveedor.

CREATE TABLE public.course_alerts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  completion_id  uuid NOT NULL REFERENCES public.safety_completions(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('d30', 'd7', 'expired')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (completion_id, kind)
);
ALTER TABLE public.course_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_alerts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.course_alerts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.generate_course_alerts()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
  v_n int := 0;
  v_rows int;
  v_title text;
  v_body text;
BEGIN
  FOR r IN
    WITH cur AS (
      -- Solo la última aprobación de cada persona y curso: una renovación reemplaza a la vencida.
      SELECT DISTINCT ON (x.course_id, x.user_id) x.id, x.tenant_id, x.course_id, x.user_id, x.expires_at
        FROM public.safety_completions x
       WHERE x.passed
       ORDER BY x.course_id, x.user_id, x.completed_at DESC, x.id
    )
    SELECT cur.id, cur.tenant_id, cur.user_id, cur.expires_at, c.title,
           CASE WHEN cur.expires_at < current_date THEN 'expired'
                WHEN cur.expires_at <= current_date + 7 THEN 'd7'
                WHEN cur.expires_at <= current_date + 30 THEN 'd30' END AS kind,
           COALESCE((SELECT p.full_name FROM public.profiles p WHERE p.id = cur.user_id), '') AS person
      FROM cur JOIN public.safety_courses c ON c.id = cur.course_id AND c.active
     WHERE cur.expires_at IS NOT NULL AND cur.expires_at <= current_date + 30
  LOOP
    INSERT INTO public.course_alerts (tenant_id, completion_id, kind) VALUES (r.tenant_id, r.id, r.kind)
    ON CONFLICT (completion_id, kind) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    CONTINUE WHEN v_rows = 0;
    v_n := v_n + 1;
    v_title := CASE r.kind WHEN 'expired' THEN 'Curso vencido: ' WHEN 'd7' THEN 'Curso por vencer (7 días): ' ELSE 'Curso por vencer (30 días): ' END || r.title;
    v_body := CASE WHEN r.person <> '' THEN r.person || ' · ' ELSE '' END ||
              CASE WHEN r.kind = 'expired' THEN 'venció el ' ELSE 'vence el ' END || to_char(r.expires_at, 'DD/MM/YYYY');
    -- La persona y los responsables activos de su proveedor (cada uno una sola vez).
    PERFORM public.notify(r.tenant_id, uid, 'document_alert', v_title, v_body, 'documents', r.id)
      FROM (
        SELECT r.user_id AS uid
        UNION
        SELECT lead.user_id
          FROM public.external_members me
          JOIN public.external_members lead ON lead.external_company_id = me.external_company_id
                                          AND lead.role = 'ext_admin' AND lead.status = 'active'
         WHERE me.user_id = r.user_id AND me.tenant_id = r.tenant_id AND me.status = 'active'
      ) recipients;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.generate_course_alerts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_course_alerts() TO service_role;
