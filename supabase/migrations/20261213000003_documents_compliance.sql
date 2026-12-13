-- QSS Communication · Fase 2: documentos con vencimiento, requisitos, revisión, cumplimiento y alertas.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------
-- Catálogo de documentos que pide cada empresa cliente (seguro, IMSS, certificación, etc.).
CREATE TABLE public.document_types (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  description     text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  scope           text NOT NULL CHECK (scope IN ('company', 'person')),
  requires_expiry boolean NOT NULL DEFAULT true,
  required        boolean NOT NULL DEFAULT true,
  -- Tipos de empresa externa a los que aplica; vacío = todos.
  applies_to      text[] NOT NULL DEFAULT '{}' CHECK (applies_to <@ ARRAY['supplier', 'contractor', 'technician', 'mechanic']),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

-- Cada carga es una fila nueva: se conserva el historial. Vigente = la última aprobada.
CREATE TABLE public.external_documents (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  member_id            uuid REFERENCES public.external_members(id) ON DELETE CASCADE,
  document_type_id     uuid NOT NULL REFERENCES public.document_types(id) ON DELETE RESTRICT,
  file_path            text NOT NULL UNIQUE,
  file_name            text NOT NULL,
  mime_type            text NOT NULL,
  size_bytes           bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  issued_on            date,
  expires_on           date,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note          text NOT NULL DEFAULT '',
  reviewed_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at          timestamptz,
  uploaded_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_external_documents_slot ON public.external_documents(external_company_id, document_type_id, member_id, created_at DESC);
CREATE INDEX idx_external_documents_tenant_status ON public.external_documents(tenant_id, status);

-- Avisos de vencimiento generados por el cron diario (la Fase 3 los envía por correo).
CREATE TABLE public.document_alerts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  document_id          uuid NOT NULL REFERENCES public.external_documents(id) ON DELETE CASCADE,
  kind                 text NOT NULL CHECK (kind IN ('d30', 'd15', 'd7', 'expired')),
  notified_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, kind)
);
CREATE INDEX idx_document_alerts_tenant ON public.document_alerts(tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Almacenamiento (bucket privado, solo PDF / JPG / PNG hasta 10 MB)
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('documents', 'documents', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png'];

-- ¿Puede quien llama SUBIR a esta ruta? Formato obligatorio: <tenant>/<empresa externa>/<archivo>.
CREATE FUNCTION public.can_upload_document_path(p_name text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_parts   text[] := string_to_array(p_name, '/');
  v_tenant  uuid;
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
  RETURN public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator'])
      OR public.external_role(v_company) IN ('ext_admin', 'ext_technician');
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS de las tablas
-- ---------------------------------------------------------------------------
ALTER TABLE public.document_types      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_documents  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_alerts     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_types      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.external_documents  FORCE ROW LEVEL SECURITY;
ALTER TABLE public.document_alerts     FORCE ROW LEVEL SECURITY;

CREATE POLICY doc_types_select ON public.document_types FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id) OR public.is_external_of_tenant(tenant_id));
CREATE POLICY doc_types_insert ON public.document_types FOR INSERT TO authenticated
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']));
CREATE POLICY doc_types_update ON public.document_types FOR UPDATE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']));

-- Personal: todo. Responsable externo: todo de su empresa. Técnico o lector: lo de la empresa y lo suyo.
CREATE POLICY ext_docs_select ON public.external_documents FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    OR public.external_role(external_company_id) = 'ext_admin'
    OR (
      public.external_role(external_company_id) IS NOT NULL
      AND (member_id IS NULL OR member_id IN (SELECT id FROM public.external_members WHERE user_id = auth.uid()))
    )
  );

CREATE POLICY doc_alerts_select ON public.document_alerts FOR SELECT TO authenticated
  USING (
    public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator'])
    OR public.external_role(external_company_id) = 'ext_admin'
  );

-- Storage: subir solo a la ruta de su propia empresa; leer solo archivos cuyo documento pueda ver.
CREATE POLICY documents_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'documents' AND public.can_upload_document_path(name));
-- Quien sube un archivo lo ve (hace falta para subir y para limpiar si falla el registro); el resto,
-- solo si puede ver el documento al que pertenece.
CREATE POLICY documents_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'documents'
    AND (
      owner_id = auth.uid()::text
      OR EXISTS (SELECT 1 FROM public.external_documents d WHERE d.file_path = storage.objects.name)
    )
  );
-- Borrar solo archivos huérfanos propios (por ejemplo, si falló el registro del documento).
CREATE POLICY documents_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'documents' AND owner_id = auth.uid()::text
    AND NOT EXISTS (SELECT 1 FROM public.external_documents d WHERE d.file_path = storage.objects.name)
  );

-- ---------------------------------------------------------------------------
-- Funciones de escritura
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.submit_document(
  p_company uuid, p_member uuid, p_type uuid, p_path text, p_file_name text,
  p_mime text, p_size bigint, p_issued_on date, p_expires_on date
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user     uuid := auth.uid();
  v_tenant   uuid;
  v_type     public.document_types%ROWTYPE;
  v_staff    boolean;
  v_ext_role text;
  v_my_member uuid;
  v_status   text;
  v_id       uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000';
  END IF;
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_type FROM public.document_types WHERE id = p_type AND tenant_id = v_tenant AND active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tipo de documento inválido' USING ERRCODE = '22023';
  END IF;

  IF v_type.scope = 'company' THEN
    IF p_member IS NOT NULL THEN
      RAISE EXCEPTION 'Este documento es de la empresa, no de una persona' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF p_member IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.external_members
      WHERE id = p_member AND external_company_id = p_company AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'Indica a la persona dueña del documento' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_staff := public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']);
  IF NOT v_staff THEN
    v_ext_role := public.external_role(p_company);
    SELECT id INTO v_my_member FROM public.external_members
      WHERE external_company_id = p_company AND user_id = v_user AND status = 'active';
    IF v_ext_role IS NULL
       OR (v_ext_role = 'ext_viewer')
       OR (v_type.scope = 'company' AND v_ext_role <> 'ext_admin')
       OR (v_type.scope = 'person' AND v_ext_role <> 'ext_admin' AND p_member IS DISTINCT FROM v_my_member) THEN
      RAISE EXCEPTION 'No tienes permiso para subir este documento' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_path !~ ('^' || v_tenant::text || '/' || p_company::text || '/[A-Za-z0-9._-]{1,200}$') THEN
    RAISE EXCEPTION 'Ruta de archivo inválida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'documents' AND name = p_path) THEN
    RAISE EXCEPTION 'El archivo no se subió correctamente' USING ERRCODE = '22023';
  END IF;
  IF p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png') THEN
    RAISE EXCEPTION 'Solo se aceptan PDF, JPG o PNG' USING ERRCODE = '22023';
  END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN
    RAISE EXCEPTION 'El archivo debe pesar hasta 10 MB' USING ERRCODE = '22023';
  END IF;
  IF v_type.requires_expiry AND p_expires_on IS NULL THEN
    RAISE EXCEPTION 'Este documento requiere fecha de vencimiento' USING ERRCODE = '22023';
  END IF;
  IF p_expires_on IS NOT NULL AND p_expires_on < current_date THEN
    RAISE EXCEPTION 'El documento ya está vencido' USING ERRCODE = '22023';
  END IF;
  IF p_issued_on IS NOT NULL AND p_expires_on IS NOT NULL AND p_expires_on <= p_issued_on THEN
    RAISE EXCEPTION 'El vencimiento debe ser posterior a la emisión' USING ERRCODE = '22023';
  END IF;

  -- Lo que sube el personal de la empresa cliente se considera ya revisado por esa persona.
  v_status := CASE WHEN v_staff THEN 'approved' ELSE 'pending' END;
  INSERT INTO public.external_documents (
    tenant_id, external_company_id, member_id, document_type_id, file_path, file_name, mime_type, size_bytes,
    issued_on, expires_on, status, reviewed_by, reviewed_at, uploaded_by
  ) VALUES (
    v_tenant, p_company, p_member, p_type, p_path, left(trim(p_file_name), 200), p_mime, p_size,
    p_issued_on, p_expires_on, v_status,
    CASE WHEN v_staff THEN v_user END, CASE WHEN v_staff THEN now() END, v_user
  ) RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_tenant, v_user, 'document.submitted', 'external_document', v_id::text,
          jsonb_build_object('type', v_type.name, 'company', p_company, 'member', p_member, 'status', v_status));
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.review_document(p_document uuid, p_decision text, p_note text DEFAULT '')
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_doc public.external_documents%ROWTYPE;
BEGIN
  IF p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_doc FROM public.external_documents WHERE id = p_document FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Documento no encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.has_tenant_role(v_doc.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Solo el personal de la empresa puede revisar documentos' USING ERRCODE = '42501';
  END IF;
  IF v_doc.status <> 'pending' THEN
    RAISE EXCEPTION 'Este documento ya fue revisado' USING ERRCODE = '22023';
  END IF;
  IF p_decision = 'rejected' AND char_length(trim(coalesce(p_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Explica el motivo del rechazo' USING ERRCODE = '22023';
  END IF;
  UPDATE public.external_documents
  SET status = p_decision, review_note = left(trim(coalesce(p_note, '')), 500), reviewed_by = auth.uid(), reviewed_at = now()
  WHERE id = p_document;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_doc.tenant_id, auth.uid(), 'document.' || p_decision, 'external_document', p_document::text, '{}'::jsonb);
END;
$$;

-- ---------------------------------------------------------------------------
-- Cumplimiento (SECURITY INVOKER: cada quien ve solo lo que RLS le permite)
-- ---------------------------------------------------------------------------
-- Una fila por cada documento OBLIGATORIO que debe existir: por empresa externa o por persona.
-- Estados: missing, pending, rejected, valid, expiring (vence en ≤30 días), expired.
CREATE FUNCTION public.compliance_items(p_tenant uuid)
RETURNS TABLE (
  company_id uuid, member_id uuid, type_id uuid, type_name text, scope text,
  state text, document_id uuid, expires_on date, review_note text
)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH slots AS (
    SELECT c.id AS company_id, NULL::uuid AS member_id, t.id AS type_id, t.name AS type_name, t.scope
    FROM public.external_companies c
    JOIN public.document_types t ON t.tenant_id = c.tenant_id AND t.active AND t.required AND t.scope = 'company'
      AND (cardinality(t.applies_to) = 0 OR c.kind = ANY (t.applies_to))
    WHERE c.tenant_id = p_tenant AND c.status = 'active'
    UNION ALL
    SELECT c.id, m.id, t.id, t.name, t.scope
    FROM public.external_companies c
    JOIN public.external_members m ON m.external_company_id = c.id AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
    JOIN public.document_types t ON t.tenant_id = c.tenant_id AND t.active AND t.required AND t.scope = 'person'
      AND (cardinality(t.applies_to) = 0 OR c.kind = ANY (t.applies_to))
    WHERE c.tenant_id = p_tenant AND c.status = 'active'
  )
  SELECT s.company_id, s.member_id, s.type_id, s.type_name, s.scope,
    CASE
      WHEN a.id IS NOT NULL THEN
        CASE WHEN a.expires_on IS NULL THEN 'valid'
             WHEN a.expires_on < current_date THEN 'expired'
             WHEN a.expires_on <= current_date + 30 THEN 'expiring'
             ELSE 'valid' END
      WHEN l.status = 'pending' THEN 'pending'
      WHEN l.status = 'rejected' THEN 'rejected'
      ELSE 'missing'
    END,
    COALESCE(a.id, l.id), a.expires_on, COALESCE(l.review_note, '')
  FROM slots s
  LEFT JOIN LATERAL (
    SELECT d.id, d.expires_on FROM public.external_documents d
    WHERE d.external_company_id = s.company_id AND d.document_type_id = s.type_id
      AND d.member_id IS NOT DISTINCT FROM s.member_id AND d.status = 'approved'
    ORDER BY d.created_at DESC LIMIT 1
  ) a ON true
  LEFT JOIN LATERAL (
    SELECT d.id, d.status, d.review_note FROM public.external_documents d
    WHERE d.external_company_id = s.company_id AND d.document_type_id = s.type_id
      AND d.member_id IS NOT DISTINCT FROM s.member_id
    ORDER BY d.created_at DESC LIMIT 1
  ) l ON true;
$$;

-- Resumen por empresa externa. `compliant` = todo lo obligatorio está vigente (o por vencer).
CREATE FUNCTION public.compliance_summary(p_tenant uuid)
RETURNS TABLE (company_id uuid, total int, ok int, expiring int, expired int, missing int, pending int, rejected int, compliant boolean)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT c.id,
    count(i.state)::int,
    count(*) FILTER (WHERE i.state IN ('valid', 'expiring'))::int,
    count(*) FILTER (WHERE i.state = 'expiring')::int,
    count(*) FILTER (WHERE i.state = 'expired')::int,
    count(*) FILTER (WHERE i.state = 'missing')::int,
    count(*) FILTER (WHERE i.state = 'pending')::int,
    count(*) FILTER (WHERE i.state = 'rejected')::int,
    COALESCE(bool_and(i.state IN ('valid', 'expiring')), true)
  FROM public.external_companies c
  LEFT JOIN public.compliance_items(p_tenant) i ON i.company_id = c.id
  WHERE c.tenant_id = p_tenant
  GROUP BY c.id;
$$;

-- Genera avisos de vencimiento (idempotente). Solo para el cron con la clave de servicio.
CREATE FUNCTION public.generate_document_alerts()
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_count int;
BEGIN
  WITH current_docs AS (
    SELECT DISTINCT ON (d.external_company_id, d.document_type_id, d.member_id)
           d.id, d.tenant_id, d.external_company_id, d.expires_on
    FROM public.external_documents d
    WHERE d.status = 'approved'
    ORDER BY d.external_company_id, d.document_type_id, d.member_id, d.created_at DESC
  ), due AS (
    SELECT id, tenant_id, external_company_id,
      CASE WHEN expires_on < current_date THEN 'expired'
           WHEN expires_on <= current_date + 7 THEN 'd7'
           WHEN expires_on <= current_date + 15 THEN 'd15'
           WHEN expires_on <= current_date + 30 THEN 'd30' END AS kind
    FROM current_docs WHERE expires_on IS NOT NULL
  ), ins AS (
    INSERT INTO public.document_alerts (tenant_id, external_company_id, document_id, kind)
    SELECT tenant_id, external_company_id, id, kind FROM due WHERE kind IS NOT NULL
    ON CONFLICT (document_id, kind) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM ins;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.document_types, public.external_documents, public.document_alerts FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.document_types TO authenticated;
GRANT UPDATE (name, description, requires_expiry, required, applies_to, active) ON public.document_types TO authenticated;
GRANT SELECT ON public.external_documents, public.document_alerts TO authenticated;

REVOKE ALL ON FUNCTION public.can_upload_document_path(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_document_path(text) TO authenticated;
REVOKE ALL ON FUNCTION
  public.submit_document(uuid, uuid, uuid, text, text, text, bigint, date, date),
  public.review_document(uuid, text, text),
  public.compliance_items(uuid),
  public.compliance_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.submit_document(uuid, uuid, uuid, text, text, text, bigint, date, date),
  public.review_document(uuid, text, text),
  public.compliance_items(uuid),
  public.compliance_summary(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.generate_document_alerts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_document_alerts() TO service_role;
