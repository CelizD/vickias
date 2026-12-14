-- Ola 1 de endurecimiento de seguridad:
-- C1: corrige lógica ternaria NULL y permisos por rol en revoke_invitation.
-- C2 / H1: protege políticas DELETE/SELECT de Storage con helpers SECURITY DEFINER y mfa_ok().
-- C3 / H4: revoca escritura directa en tenant_members y audit_logs para authenticated.
-- C4: expone user_requires_mfa(uuid) solo a service_role para validación aal2 en /api/*.
-- H2: exige membresía activa y mfa_ok() en incidentes y sus adjuntos.
-- H5: bloquea tenant FOR UPDATE en protect_last_admin y permite cascada al borrar auth.users.
-- H6: filtra qss_outbox_claim y qss_poll_targets por p_tenant opcional.

-- ---------------------------------------------------------------------------
-- C1. revoke_invitation: evita bypass por NULL, valida rol y registra auditoría solo si revocó.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.revoke_invitation(p_invitation uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
  v_allowed boolean := false;
BEGIN
  SELECT * INTO v_inv FROM public.invitations WHERE id = p_invitation FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitación no encontrada' USING ERRCODE = 'P0002';
  END IF;

  IF v_inv.kind = 'member' THEN
    v_allowed := public.has_tenant_role(v_inv.tenant_id, ARRAY['admin']);
  ELSE
    v_allowed := public.has_tenant_role(v_inv.tenant_id, ARRAY['admin', 'coordinator'])
      OR (
        v_inv.external_company_id IS NOT NULL
        AND v_inv.role <> 'ext_admin'
        AND COALESCE(public.external_role(v_inv.external_company_id) = 'ext_admin', false)
      );
  END IF;

  IF NOT COALESCE(v_allowed, false) THEN
    RAISE EXCEPTION 'Sin permiso' USING ERRCODE = '42501';
  END IF;

  UPDATE public.invitations
     SET revoked_at = now()
   WHERE id = p_invitation AND accepted_at IS NULL AND revoked_at IS NULL;

  IF FOUND THEN
    INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id)
    VALUES (v_inv.tenant_id, auth.uid(), 'invitation.revoked', 'invitation', p_invitation::text);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- C3 & H4. Revocar escrituras directas en tenant_members y audit_logs.
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS members_insert ON public.tenant_members;
DROP POLICY IF EXISTS members_update ON public.tenant_members;
DROP POLICY IF EXISTS members_delete ON public.tenant_members;
REVOKE INSERT, UPDATE, DELETE ON public.tenant_members FROM authenticated;

DROP POLICY IF EXISTS audit_insert ON public.audit_logs;
REVOKE INSERT ON public.audit_logs FROM authenticated;

-- ---------------------------------------------------------------------------
-- H5. protect_last_admin: serializa con FOR UPDATE y permite cascada al borrar auth.users.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.protect_last_admin()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.role = 'admin' AND (TG_OP = 'DELETE' OR NEW.role <> 'admin') THEN
    PERFORM 1 FROM public.tenants WHERE id = OLD.tenant_id FOR UPDATE;
    IF FOUND
       AND EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.user_id)
       AND NOT EXISTS (
         SELECT 1 FROM public.tenant_members
         WHERE tenant_id = OLD.tenant_id AND role = 'admin' AND id <> OLD.id
       ) THEN
      RAISE EXCEPTION 'La empresa debe conservar al menos un administrador' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
REVOKE ALL ON FUNCTION public.protect_last_admin() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- C4. Helper de MFA para servidor (/api/*) y consistencia con empresas externas activas.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.user_requires_mfa(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p_user IS NOT NULL AND (
    public.mfa_enrolled(p_user)
    OR EXISTS (
      SELECT 1 FROM public.tenant_members m
      JOIN public.tenants t ON t.id = m.tenant_id
      WHERE m.user_id = p_user AND t.require_2fa
    )
    OR EXISTS (
      SELECT 1 FROM public.external_members m
      JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
      JOIN public.tenants t ON t.id = m.tenant_id
      WHERE m.user_id = p_user AND m.status = 'active' AND t.require_2fa
    )
  )
$$;
REVOKE ALL ON FUNCTION public.user_requires_mfa(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.user_requires_mfa(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.mfa_required()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.user_requires_mfa(auth.uid())
$$;

-- ---------------------------------------------------------------------------
-- H2. Incidentes y adjuntos: exigir membresía activa y mfa_ok() también para reported_by.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_see_incident(p_incident uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.incidents i
     WHERE i.id = p_incident AND public.mfa_ok() AND (
       public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator', 'viewer'])
       OR (
         i.reported_by = auth.uid()
         AND (
           public.is_tenant_member(i.tenant_id)
           OR (i.external_company_id IS NOT NULL AND public.external_role(i.external_company_id) IS NOT NULL)
         )
       )
       OR (i.external_company_id IS NOT NULL AND COALESCE(public.external_role(i.external_company_id) = 'ext_admin', false))
     )
  );
$$;

CREATE OR REPLACE FUNCTION public.add_incident_update(p_incident uuid, p_body text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_body text := btrim(COALESCE(p_body, '')); i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, status INTO i FROM public.incidents WHERE id = p_incident FOR UPDATE;
  IF NOT FOUND OR NOT public.can_see_incident(p_incident) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  IF NOT (
    public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator'])
    OR (i.external_company_id IS NOT NULL AND COALESCE(public.external_role(i.external_company_id) IN ('ext_admin', 'ext_technician'), false))
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  IF i.status = 'closed' THEN RAISE EXCEPTION 'El incidente está cerrado' USING ERRCODE = '22023'; END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'La nota debe tener entre 1 y 2000 caracteres' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.incident_updates (incident_id, tenant_id, author_id, kind, body) VALUES (p_incident, i.tenant_id, auth.uid(), 'note', v_body);
  UPDATE public.incidents SET updated_at = now() WHERE id = p_incident;
END $$;

CREATE OR REPLACE FUNCTION public.can_attach_to_entity(p_type text, p_entity uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_staff boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.mfa_ok() THEN RETURN false; END IF;
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  IF NOT FOUND THEN RETURN false; END IF;
  v_staff := public.has_tenant_role(e.tenant_id, ARRAY['admin', 'coordinator']);
  IF p_type IN ('contract', 'purchase_order') THEN RETURN v_staff; END IF;
  IF p_type IN ('quote', 'invoice') THEN
    RETURN v_staff OR (e.status = 'submitted' AND public.is_company_lead(e.tenant_id, e.company_id));
  END IF;
  RETURN e.status <> 'closed' AND public.can_see_incident(p_entity)
     AND (v_staff OR (e.company_id IS NOT NULL AND COALESCE(public.external_role(e.company_id) IN ('ext_admin', 'ext_technician'), false)));
END $$;

-- ---------------------------------------------------------------------------
-- C2 & H1. Políticas de Storage endurecidas: SECURITY DEFINER + mfa_ok() + sin lectura eterna por owner_id.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.can_delete_orphan_path(p_bucket text, p_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.mfa_ok() THEN RETURN false; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects o
     WHERE o.bucket_id = p_bucket AND o.name = p_name AND o.owner_id = auth.uid()::text
  ) THEN
    RETURN false;
  END IF;
  IF p_bucket = 'documents' THEN
    RETURN public.can_upload_document_path(p_name)
       AND NOT EXISTS (SELECT 1 FROM public.external_documents d WHERE d.file_path = p_name);
  ELSIF p_bucket = 'evidence' THEN
    RETURN public.can_upload_evidence_path(p_name)
       AND NOT EXISTS (SELECT 1 FROM public.work_evidence e WHERE e.file_path = p_name);
  ELSIF p_bucket = 'attachments' THEN
    RETURN public.can_upload_attachment_path(p_name)
       AND NOT EXISTS (SELECT 1 FROM public.attachments a WHERE a.file_path = p_name);
  END IF;
  RETURN false;
END $$;

CREATE FUNCTION public.can_access_avatar_path(p_name text, p_write boolean)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.mfa_ok() THEN RETURN false; END IF;
  IF p_write THEN
    RETURN split_part(p_name, '/', 1) = auth.uid()::text AND p_name ~ '^[^/]+/[^/]+$';
  END IF;
  RETURN split_part(p_name, '/', 1) = auth.uid()::text;
END $$;

CREATE OR REPLACE FUNCTION public.attachment_path_registered(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (
           SELECT 1 FROM storage.objects o
            WHERE o.bucket_id = 'attachments' AND o.name = p_name AND o.owner_id = auth.uid()::text
         )
      OR EXISTS (SELECT 1 FROM public.attachments a WHERE a.file_path = p_name)
$$;

REVOKE ALL ON FUNCTION public.can_delete_orphan_path(text, text), public.can_access_avatar_path(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_delete_orphan_path(text, text), public.can_access_avatar_path(text, boolean) TO authenticated;

-- Bucket documents
DROP POLICY IF EXISTS documents_insert ON storage.objects;
DROP POLICY IF EXISTS documents_select ON storage.objects;
DROP POLICY IF EXISTS documents_delete_orphan ON storage.objects;

CREATE POLICY documents_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'documents' AND public.can_upload_document_path(name));
CREATE POLICY documents_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'documents' AND (
      EXISTS (SELECT 1 FROM public.external_documents d WHERE d.file_path = storage.objects.name)
      OR (owner_id = auth.uid()::text AND public.can_delete_orphan_path('documents', name))
    )
  );
CREATE POLICY documents_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'documents' AND owner_id = auth.uid()::text
    AND public.can_delete_orphan_path('documents', name)
  );

-- Bucket evidence
DROP POLICY IF EXISTS evidence_insert ON storage.objects;
DROP POLICY IF EXISTS evidence_select ON storage.objects;
DROP POLICY IF EXISTS evidence_delete_orphan ON storage.objects;

CREATE POLICY evidence_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'evidence' AND public.can_upload_evidence_path(name));
CREATE POLICY evidence_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'evidence' AND (
      EXISTS (SELECT 1 FROM public.work_evidence e WHERE e.file_path = storage.objects.name)
      OR (owner_id = auth.uid()::text AND public.can_delete_orphan_path('evidence', name))
    )
  );
CREATE POLICY evidence_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'evidence' AND owner_id = auth.uid()::text
    AND public.can_delete_orphan_path('evidence', name)
  );

-- Bucket attachments
DROP POLICY IF EXISTS attachments_insert ON storage.objects;
DROP POLICY IF EXISTS attachments_select ON storage.objects;
DROP POLICY IF EXISTS attachments_delete_orphan ON storage.objects;

CREATE POLICY attachments_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'attachments' AND public.can_upload_attachment_path(name));
CREATE POLICY attachments_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'attachments' AND (
      public.can_read_attachment_path(name)
      OR (owner_id = auth.uid()::text AND public.can_delete_orphan_path('attachments', name))
    )
  );
CREATE POLICY attachments_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'attachments' AND owner_id = auth.uid()::text
    AND public.can_delete_orphan_path('attachments', name)
  );

-- Bucket avatars
DROP POLICY IF EXISTS avatars_insert ON storage.objects;
DROP POLICY IF EXISTS avatars_delete ON storage.objects;
DROP POLICY IF EXISTS avatars_select ON storage.objects;

CREATE POLICY avatars_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avatars' AND public.can_access_avatar_path(name, true));
CREATE POLICY avatars_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'avatars' AND public.can_access_avatar_path(name, false));
CREATE POLICY avatars_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'avatars' AND (
      public.can_access_avatar_path(name, false)
      OR (
        public.can_access_avatar_path(auth.uid()::text, false)
        AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.avatar_path = storage.objects.name)
      )
    )
  );

-- ---------------------------------------------------------------------------
-- H6. QSS outbox y poll_targets filtrables por tenant y respetando conexiones pausadas.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.qss_poll_targets();
CREATE FUNCTION public.qss_poll_targets(p_tenant uuid DEFAULT NULL)
RETURNS TABLE (tenant_id uuid, base_url text, api_key_enc text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.tenant_id, c.base_url, c.api_key_enc
    FROM public.qss_connections c
   WHERE c.status <> 'paused'
     AND (p_tenant IS NULL OR c.tenant_id = p_tenant)
   ORDER BY c.last_poll_at ASC NULLS FIRST;
$$;
REVOKE ALL ON FUNCTION public.qss_poll_targets(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qss_poll_targets(uuid) TO service_role;

DROP FUNCTION IF EXISTS public.qss_outbox_claim(int);
CREATE FUNCTION public.qss_outbox_claim(p_limit int, p_tenant uuid DEFAULT NULL)
RETURNS TABLE (id uuid, tenant_id uuid, action text, qss_order_id text, base_url text, api_key_enc text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH picked AS (
    SELECT o.id FROM public.qss_outbox o
    JOIN public.qss_connections c ON c.tenant_id = o.tenant_id AND c.writeback AND c.status <> 'paused'
    WHERE (p_tenant IS NULL OR o.tenant_id = p_tenant)
      AND (
        (o.state = 'pending' AND o.next_try_at <= now() AND o.attempts < 5)
        OR (o.state = 'sending' AND o.claimed_at < now() - interval '10 minutes' AND o.attempts < 5)
      )
    ORDER BY o.created_at LIMIT greatest(1, least(p_limit, 50)) FOR UPDATE OF o SKIP LOCKED
  ), marked AS (
    UPDATE public.qss_outbox o SET state = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM picked WHERE o.id = picked.id RETURNING o.*
  )
  SELECT m.id, m.tenant_id, m.action, q.qss_order_id, c.base_url, c.api_key_enc
  FROM marked m JOIN public.qss_orders q ON q.id = m.qss_order_id
  JOIN public.qss_connections c ON c.tenant_id = m.tenant_id AND c.writeback AND c.status <> 'paused';
$$;
REVOKE ALL ON FUNCTION public.qss_outbox_claim(int, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qss_outbox_claim(int, uuid) TO service_role;
