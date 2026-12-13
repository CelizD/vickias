-- Fase 13: archivos adjuntos en contratos, órdenes de compra, cotizaciones, facturas e incidentes.
-- Quién ve un adjunto lo decide el registro al que pertenece (mismas reglas que ya existen: finanzas del proveedor
-- o incidente visible). Quién adjunta: el personal (admin/coordinador) en todo; el responsable del proveedor solo en
-- sus cotizaciones y facturas aún en revisión; en incidentes, quien puede escribir notas mientras no estén cerrados.
-- Sin acceso directo a la tabla. El bucket es privado: PDF, JPG, PNG o XML (factura electrónica), hasta 10 MB.

CREATE TABLE public.attachments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entity_type          text NOT NULL CHECK (entity_type IN ('contract', 'purchase_order', 'quote', 'invoice', 'incident')),
  entity_id            uuid NOT NULL,
  file_path            text NOT NULL UNIQUE,
  file_name            text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  mime_type            text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml')),
  size_bytes           integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  uploaded_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_attachments_entity ON public.attachments(entity_type, entity_id, created_at);
CREATE INDEX idx_attachments_tenant ON public.attachments(tenant_id);

ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.attachments FROM PUBLIC, anon, authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('attachments', 'attachments', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml'];

-- Datos del registro al que se adjunta (vacío si no existe).
CREATE FUNCTION public.attachment_entity(p_type text, p_entity uuid)
RETURNS TABLE (tenant_id uuid, company_id uuid, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_type = 'contract' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.contracts x WHERE x.id = p_entity;
  ELSIF p_type = 'purchase_order' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.purchase_orders x WHERE x.id = p_entity;
  ELSIF p_type = 'quote' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.quotes x WHERE x.id = p_entity;
  ELSIF p_type = 'invoice' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.invoices x WHERE x.id = p_entity;
  ELSIF p_type = 'incident' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.incidents x WHERE x.id = p_entity;
  END IF;
END $$;

CREATE FUNCTION public.can_see_attachment_entity(p_type text, p_entity uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_type = 'incident' THEN RETURN public.can_see_incident(p_entity); END IF;
  RETURN public.can_read_company_finance(e.tenant_id, e.company_id);
END $$;

CREATE FUNCTION public.can_attach_to_entity(p_type text, p_entity uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_staff boolean;
BEGIN
  IF auth.uid() IS NULL THEN RETURN false; END IF;
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  IF NOT FOUND THEN RETURN false; END IF;
  v_staff := public.has_tenant_role(e.tenant_id, ARRAY['admin', 'coordinator']);
  IF p_type IN ('contract', 'purchase_order') THEN RETURN v_staff; END IF;
  IF p_type IN ('quote', 'invoice') THEN
    RETURN v_staff OR (e.status = 'submitted' AND public.is_company_lead(e.tenant_id, e.company_id));
  END IF;
  -- Incidente: abierto, visible y con permiso de escribir (el lector del personal no escribe).
  RETURN e.status <> 'closed' AND public.can_see_incident(p_entity)
     AND (v_staff OR NOT public.has_tenant_role(e.tenant_id, ARRAY['viewer']));
END $$;

-- Ruta obligatoria: <tenant>/<tipo>/<registro>/<archivo>
CREATE FUNCTION public.can_upload_attachment_path(p_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_parts text[] := string_to_array(p_name, '/');
  e record;
BEGIN
  IF array_length(v_parts, 1) IS DISTINCT FROM 4
     OR v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[2] NOT IN ('contract', 'purchase_order', 'quote', 'invoice', 'incident')
     OR v_parts[3] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[4] !~ '^[A-Za-z0-9._-]{1,200}$' THEN
    RETURN false;
  END IF;
  SELECT * INTO e FROM public.attachment_entity(v_parts[2], v_parts[3]::uuid);
  IF NOT FOUND OR e.tenant_id <> v_parts[1]::uuid THEN RETURN false; END IF;
  RETURN public.can_attach_to_entity(v_parts[2], v_parts[3]::uuid);
END $$;

CREATE FUNCTION public.can_read_attachment_path(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.attachments a
                  WHERE a.file_path = p_name AND public.can_see_attachment_entity(a.entity_type, a.entity_id))
$$;

CREATE FUNCTION public.attachment_path_registered(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.attachments a WHERE a.file_path = p_name)
$$;

CREATE POLICY attachments_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'attachments' AND public.can_upload_attachment_path(name));
-- Quien sube lo ve (para subir y limpiar si falla el registro); el resto, solo si puede ver el registro.
CREATE POLICY attachments_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'attachments' AND (owner_id = auth.uid()::text OR public.can_read_attachment_path(name)));
CREATE POLICY attachments_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'attachments' AND owner_id = auth.uid()::text
         AND NOT public.attachment_path_registered(name));

CREATE FUNCTION public.add_attachment(p_type text, p_entity uuid, p_path text, p_file_name text, p_mime text, p_size integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_id uuid; v_name text := left(btrim(COALESCE(p_file_name, '')), 200);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  IF NOT FOUND OR NOT public.can_attach_to_entity(p_type, p_entity) THEN
    RAISE EXCEPTION 'No puedes adjuntar archivos aquí' USING ERRCODE = '42501';
  END IF;
  IF p_path !~ ('^' || e.tenant_id::text || '/' || p_type || '/' || p_entity::text || '/[A-Za-z0-9._-]{1,200}$') THEN
    RAISE EXCEPTION 'Ruta de archivo inválida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'attachments' AND name = p_path) THEN
    RAISE EXCEPTION 'El archivo no se subió correctamente' USING ERRCODE = '22023';
  END IF;
  IF p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml') THEN
    RAISE EXCEPTION 'Solo se aceptan PDF, JPG, PNG o XML' USING ERRCODE = '22023';
  END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN
    RAISE EXCEPTION 'El archivo debe pesar hasta 10 MB' USING ERRCODE = '22023';
  END IF;
  IF v_name = '' THEN RAISE EXCEPTION 'Falta el nombre del archivo' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.attachments WHERE entity_type = p_type AND entity_id = p_entity) >= 10 THEN
    RAISE EXCEPTION 'Se permiten hasta 10 archivos por registro' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.attachments (tenant_id, entity_type, entity_id, file_path, file_name, mime_type, size_bytes, uploaded_by)
  VALUES (e.tenant_id, p_type, p_entity, p_path, v_name, p_mime, p_size, auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (e.tenant_id, auth.uid(), 'attachment.added', p_type, p_entity::text, jsonb_build_object('file', v_name, 'attachment', v_id));
  RETURN v_id;
END $$;

CREATE FUNCTION public.list_attachments(p_type text, p_entity uuid)
RETURNS TABLE (id uuid, file_path text, file_name text, mime_type text, size_bytes integer, created_at timestamptz,
               uploader text, can_remove boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_staff boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.can_see_attachment_entity(p_type, p_entity) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  v_staff := public.has_tenant_role(e.tenant_id, ARRAY['admin', 'coordinator']);
  RETURN QUERY
  SELECT a.id, a.file_path, a.file_name, a.mime_type, a.size_bytes, a.created_at,
         COALESCE(NULLIF(p.full_name, ''), p.email, ''),
         v_staff OR (a.uploaded_by = auth.uid() AND public.can_attach_to_entity(p_type, p_entity))
    FROM public.attachments a LEFT JOIN public.profiles p ON p.id = a.uploaded_by
   WHERE a.entity_type = p_type AND a.entity_id = p_entity
   ORDER BY a.created_at;
END $$;

-- Quita el adjunto: el personal (admin/coordinador) o quien lo subió mientras aún pueda adjuntar al registro.
-- El archivo queda huérfano en el almacenamiento (inaccesible); el cliente lo borra si es quien lo subió.
CREATE FUNCTION public.remove_attachment(p_attachment uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT * INTO a FROM public.attachments WHERE id = p_attachment FOR UPDATE;
  IF NOT FOUND
     OR NOT (public.has_tenant_role(a.tenant_id, ARRAY['admin', 'coordinator'])
             OR (a.uploaded_by = auth.uid() AND public.can_attach_to_entity(a.entity_type, a.entity_id))) THEN
    RAISE EXCEPTION 'No puedes quitar este archivo' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.attachments WHERE id = p_attachment;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (a.tenant_id, auth.uid(), 'attachment.removed', a.entity_type, a.entity_id::text, jsonb_build_object('file', a.file_name));
END $$;

REVOKE ALL ON FUNCTION public.attachment_entity(text, uuid), public.can_see_attachment_entity(text, uuid), public.can_attach_to_entity(text, uuid),
  public.can_upload_attachment_path(text), public.can_read_attachment_path(text), public.attachment_path_registered(text),
  public.add_attachment(text, uuid, text, text, text, integer), public.list_attachments(text, uuid), public.remove_attachment(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_attachment(text, uuid, text, text, text, integer), public.list_attachments(text, uuid),
  public.remove_attachment(uuid), public.can_upload_attachment_path(text), public.can_read_attachment_path(text),
  public.attachment_path_registered(text) TO authenticated;
