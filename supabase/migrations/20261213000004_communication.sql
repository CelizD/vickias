-- QSS Communication · Fase 3: mensajes, comunicados con acuse de lectura y notificaciones.

ALTER TABLE public.invitations ADD COLUMN email_sent_at timestamptz;

-- ---------------------------------------------------------------------------
-- Notificaciones
-- ---------------------------------------------------------------------------
CREATE TABLE public.notification_preferences (
  user_id       uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email_enabled boolean NOT NULL DEFAULT true,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.notifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('message', 'announcement', 'document_review', 'document_alert')),
  title          text NOT NULL,
  body           text NOT NULL DEFAULT '',
  target         text NOT NULL CHECK (target IN ('messages', 'announcements', 'documents')),
  entity_id      uuid,
  read_at        timestamptz,
  email_state    text NOT NULL DEFAULT 'pending' CHECK (email_state IN ('pending', 'sent', 'skipped', 'failed')),
  email_attempts int NOT NULL DEFAULT 0,
  emailed_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user ON public.notifications(user_id, created_at DESC);
CREATE INDEX idx_notifications_email_pending ON public.notifications(created_at) WHERE email_state = 'pending';

-- Uso interno de las demás funciones. Respeta la preferencia de correo de cada persona.
CREATE FUNCTION public.notify(
  p_tenant uuid, p_user uuid, p_kind text, p_title text, p_body text, p_target text, p_entity uuid
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.notifications (tenant_id, user_id, kind, title, body, target, entity_id, email_state)
  VALUES (
    p_tenant, p_user, p_kind, left(p_title, 160), left(coalesce(p_body, ''), 300), p_target, p_entity,
    CASE WHEN COALESCE((SELECT email_enabled FROM public.notification_preferences WHERE user_id = p_user), true)
         THEN 'pending' ELSE 'skipped' END
  );
$$;
REVOKE ALL ON FUNCTION public.notify(uuid, uuid, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Mensajes
-- ---------------------------------------------------------------------------
CREATE TABLE public.threads (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  subject              text NOT NULL CHECK (char_length(subject) BETWEEN 2 AND 160),
  -- 'leads': el equipo de la empresa y los responsables externos. 'all': también técnicos y lectores de esa empresa externa.
  audience             text NOT NULL DEFAULT 'leads' CHECK (audience IN ('leads', 'all')),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  closed_at            timestamptz,
  last_message_at      timestamptz NOT NULL DEFAULT now(),
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_threads_tenant ON public.threads(tenant_id, last_message_at DESC);
CREATE INDEX idx_threads_company ON public.threads(external_company_id);

CREATE TABLE public.messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id    uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sender_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  sender_name  text NOT NULL DEFAULT '',
  sender_side  text NOT NULL CHECK (sender_side IN ('staff', 'external')),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_messages_thread ON public.messages(thread_id, created_at);

CREATE TABLE public.thread_reads (
  thread_id     uuid NOT NULL REFERENCES public.threads(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  last_read_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, user_id)
);

-- Quién puede ver un hilo: todo el equipo de la empresa; de la parte externa, los responsables,
-- quien lo creó y, si el hilo es para 'all', cualquier persona activa de esa empresa externa.
CREATE FUNCTION public.can_see_thread(p_thread uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.threads t
    WHERE t.id = p_thread
      AND (
        public.is_tenant_member(t.tenant_id)
        OR EXISTS (
          SELECT 1 FROM public.external_members m
          JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
          WHERE m.external_company_id = t.external_company_id AND m.user_id = auth.uid() AND m.status = 'active'
            AND (t.audience = 'all' OR m.role = 'ext_admin' OR t.created_by = auth.uid())
        )
      )
  );
$$;

-- Personas a las que hay que avisar de un hilo (uso interno).
CREATE FUNCTION public.thread_recipients(p_thread uuid)
RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT tm.user_id FROM public.threads t
  JOIN public.tenant_members tm ON tm.tenant_id = t.tenant_id AND tm.role IN ('admin', 'coordinator')
  WHERE t.id = p_thread
  UNION
  SELECT m.user_id FROM public.threads t
  JOIN public.external_companies c ON c.id = t.external_company_id AND c.status = 'active'
  JOIN public.external_members m ON m.external_company_id = t.external_company_id AND m.status = 'active'
  WHERE t.id = p_thread AND (t.audience = 'all' OR m.role = 'ext_admin' OR m.user_id = t.created_by);
$$;
REVOKE ALL ON FUNCTION public.thread_recipients(uuid) FROM PUBLIC, anon, authenticated;

-- Resuelve quién escribe: ('staff' | 'external', nombre) o falla si no tiene permiso para escribir.
CREATE FUNCTION public.message_author(p_tenant uuid, p_company uuid, OUT side text, OUT name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000';
  END IF;
  IF public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    side := 'staff';
  ELSIF public.external_role(p_company) IN ('ext_admin', 'ext_technician') THEN
    side := 'external';
  ELSE
    RAISE EXCEPTION 'No tienes permiso para escribir aquí' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(NULLIF(trim(full_name), ''), email, 'Usuario') INTO name FROM public.profiles WHERE id = auth.uid();
  name := COALESCE(name, 'Usuario');
END;
$$;
REVOKE ALL ON FUNCTION public.message_author(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.create_thread(p_company uuid, p_subject text, p_audience text, p_body text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant   uuid;
  v_author   record;
  v_audience text := p_audience;
  v_thread   uuid;
  v_body     text := trim(coalesce(p_body, ''));
  r          record;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_author FROM public.message_author(v_tenant, p_company);
  IF p_audience NOT IN ('leads', 'all') THEN
    RAISE EXCEPTION 'Audiencia inválida' USING ERRCODE = '22023';
  END IF;
  -- Un técnico no abre hilos para todo su equipo: solo para los responsables y la empresa cliente.
  IF v_author.side = 'external' AND public.external_role(p_company) <> 'ext_admin' THEN
    v_audience := 'leads';
  END IF;
  IF char_length(trim(coalesce(p_subject, ''))) < 2 OR char_length(trim(p_subject)) > 160 THEN
    RAISE EXCEPTION 'El asunto debe tener entre 2 y 160 caracteres' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 4000 THEN
    RAISE EXCEPTION 'El mensaje debe tener entre 1 y 4000 caracteres' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.threads (tenant_id, external_company_id, subject, audience, created_by)
  VALUES (v_tenant, p_company, trim(p_subject), v_audience, auth.uid()) RETURNING id INTO v_thread;
  INSERT INTO public.messages (thread_id, tenant_id, sender_id, sender_name, sender_side, body)
  VALUES (v_thread, v_tenant, auth.uid(), v_author.name, v_author.side, v_body);
  INSERT INTO public.thread_reads (thread_id, user_id) VALUES (v_thread, auth.uid());

  FOR r IN SELECT x.user_id FROM public.thread_recipients(v_thread) x WHERE x.user_id <> auth.uid() LOOP
    PERFORM public.notify(v_tenant, r.user_id, 'message', 'Nuevo mensaje: ' || trim(p_subject),
                          v_author.name || ': ' || v_body, 'messages', v_thread);
  END LOOP;
  RETURN v_thread;
END;
$$;

CREATE FUNCTION public.post_message(p_thread uuid, p_body text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_thread public.threads%ROWTYPE;
  v_author record;
  v_body   text := trim(coalesce(p_body, ''));
  v_msg    uuid;
  r        record;
BEGIN
  IF NOT public.can_see_thread(p_thread) THEN
    RAISE EXCEPTION 'Conversación no disponible' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_thread FROM public.threads WHERE id = p_thread FOR UPDATE;
  IF v_thread.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'La conversación está cerrada' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_author FROM public.message_author(v_thread.tenant_id, v_thread.external_company_id);
  IF char_length(v_body) < 1 OR char_length(v_body) > 4000 THEN
    RAISE EXCEPTION 'El mensaje debe tener entre 1 y 4000 caracteres' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.messages (thread_id, tenant_id, sender_id, sender_name, sender_side, body)
  VALUES (p_thread, v_thread.tenant_id, auth.uid(), v_author.name, v_author.side, v_body) RETURNING id INTO v_msg;
  UPDATE public.threads SET last_message_at = now() WHERE id = p_thread;
  INSERT INTO public.thread_reads (thread_id, user_id) VALUES (p_thread, auth.uid())
    ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at = now();

  FOR r IN SELECT x.user_id FROM public.thread_recipients(p_thread) x WHERE x.user_id <> auth.uid() LOOP
    -- Una sola notificación sin leer por conversación (evita inundar de correos).
    IF NOT EXISTS (
      SELECT 1 FROM public.notifications n
      WHERE n.user_id = r.user_id AND n.kind = 'message' AND n.entity_id = p_thread AND n.read_at IS NULL
    ) THEN
      PERFORM public.notify(v_thread.tenant_id, r.user_id, 'message', 'Nuevo mensaje: ' || v_thread.subject,
                            v_author.name || ': ' || v_body, 'messages', p_thread);
    END IF;
  END LOOP;
  RETURN v_msg;
END;
$$;

CREATE FUNCTION public.mark_thread_read(p_thread uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.can_see_thread(p_thread) THEN
    RAISE EXCEPTION 'Conversación no disponible' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.thread_reads (thread_id, user_id) VALUES (p_thread, auth.uid())
    ON CONFLICT (thread_id, user_id) DO UPDATE SET last_read_at = now();
  UPDATE public.notifications SET read_at = now()
  WHERE user_id = auth.uid() AND kind = 'message' AND entity_id = p_thread AND read_at IS NULL;
END;
$$;

CREATE FUNCTION public.set_thread_closed(p_thread uuid, p_closed boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.threads WHERE id = p_thread;
  IF NOT FOUND OR NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Sin permiso' USING ERRCODE = '42501';
  END IF;
  UPDATE public.threads SET closed_at = CASE WHEN p_closed THEN now() END WHERE id = p_thread;
END;
$$;

-- Mensajes sin leer por conversación (SECURITY INVOKER: solo cuenta lo que RLS deja ver).
CREATE FUNCTION public.thread_unread_counts()
RETURNS TABLE (thread_id uuid, unread int)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT m.thread_id, count(*)::int
  FROM public.messages m
  LEFT JOIN public.thread_reads r ON r.thread_id = m.thread_id AND r.user_id = auth.uid()
  WHERE m.sender_id IS DISTINCT FROM auth.uid() AND (r.last_read_at IS NULL OR m.created_at > r.last_read_at)
  GROUP BY m.thread_id;
$$;

-- ---------------------------------------------------------------------------
-- Comunicados con acuse de lectura
-- ---------------------------------------------------------------------------
CREATE TABLE public.announcements (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  title         text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  body          text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  severity      text NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'important', 'safety')),
  target        text NOT NULL CHECK (target IN ('all', 'companies')),
  requires_ack  boolean NOT NULL DEFAULT true,
  ack_due_on    date,
  created_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  published_at  timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz
);
CREATE INDEX idx_announcements_tenant ON public.announcements(tenant_id, published_at DESC);

CREATE TABLE public.announcement_targets (
  announcement_id      uuid NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  PRIMARY KEY (announcement_id, external_company_id)
);

CREATE TABLE public.announcement_acks (
  announcement_id  uuid NOT NULL REFERENCES public.announcements(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  acknowledged_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (announcement_id, user_id)
);

-- Personas externas activas que deben recibir un comunicado. `ack_only` = solo quienes deben firmar el acuse
-- (responsables y técnicos; los lectores lo ven pero no firman).
CREATE FUNCTION public.announcement_audience(p_announcement uuid, p_ack_only boolean)
RETURNS TABLE (user_id uuid, member_id uuid, external_company_id uuid, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.user_id, m.id, m.external_company_id, m.role
  FROM public.announcements a
  JOIN public.external_members m ON m.tenant_id = a.tenant_id AND m.status = 'active'
  JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
  WHERE a.id = p_announcement
    AND (NOT p_ack_only OR m.role IN ('ext_admin', 'ext_technician'))
    AND (a.target = 'all' OR EXISTS (
      SELECT 1 FROM public.announcement_targets t
      WHERE t.announcement_id = a.id AND t.external_company_id = m.external_company_id))
$$;
REVOKE ALL ON FUNCTION public.announcement_audience(uuid, boolean) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.can_read_announcement(p_announcement uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.announcements a
    WHERE a.id = p_announcement
      AND (
        public.is_tenant_member(a.tenant_id)
        OR (a.archived_at IS NULL AND EXISTS (
          SELECT 1 FROM public.announcement_audience(a.id, false) x WHERE x.user_id = auth.uid()))
      )
  );
$$;

CREATE FUNCTION public.publish_announcement(
  p_tenant uuid, p_title text, p_body text, p_severity text, p_requires_ack boolean,
  p_ack_due date, p_companies uuid[] DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id     uuid;
  v_target text := CASE WHEN p_companies IS NULL OR cardinality(p_companies) = 0 THEN 'all' ELSE 'companies' END;
  v_title  text := trim(coalesce(p_title, ''));
  v_body   text := trim(coalesce(p_body, ''));
  r        record;
BEGIN
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Solo el personal de la empresa puede publicar comunicados' USING ERRCODE = '42501';
  END IF;
  IF p_severity NOT IN ('info', 'important', 'safety') THEN
    RAISE EXCEPTION 'Importancia inválida' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) < 3 OR char_length(v_title) > 160 OR char_length(v_body) < 1 OR char_length(v_body) > 5000 THEN
    RAISE EXCEPTION 'Revisa el título (3-160) y el mensaje (hasta 5000 caracteres)' USING ERRCODE = '22023';
  END IF;
  IF p_ack_due IS NOT NULL AND p_ack_due < current_date THEN
    RAISE EXCEPTION 'La fecha límite ya pasó' USING ERRCODE = '22023';
  END IF;
  IF v_target = 'companies' AND (
    SELECT count(*) FROM public.external_companies WHERE tenant_id = p_tenant AND id = ANY (p_companies)
  ) <> cardinality(ARRAY(SELECT DISTINCT unnest(p_companies))) THEN
    RAISE EXCEPTION 'Alguna empresa externa no pertenece a esta empresa' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.announcements (tenant_id, title, body, severity, target, requires_ack, ack_due_on, created_by)
  VALUES (p_tenant, v_title, v_body, p_severity, v_target, p_requires_ack, p_ack_due, auth.uid())
  RETURNING id INTO v_id;
  IF v_target = 'companies' THEN
    INSERT INTO public.announcement_targets (announcement_id, external_company_id)
    SELECT v_id, s.cid FROM (SELECT DISTINCT unnest(p_companies) AS cid) s;
  END IF;

  FOR r IN SELECT DISTINCT x.user_id FROM public.announcement_audience(v_id, false) x LOOP
    PERFORM public.notify(p_tenant, r.user_id, 'announcement',
      CASE WHEN p_severity = 'safety' THEN 'Seguridad: ' ELSE 'Comunicado: ' END || v_title, v_body, 'announcements', v_id);
  END LOOP;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, auth.uid(), 'announcement.published', 'announcement', v_id::text,
          jsonb_build_object('severity', p_severity, 'target', v_target, 'requires_ack', p_requires_ack));
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.acknowledge_announcement(p_announcement uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.announcements WHERE id = p_announcement AND archived_at IS NULL;
  IF NOT FOUND OR NOT EXISTS (SELECT 1 FROM public.announcement_audience(p_announcement, true) x WHERE x.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'Este comunicado no requiere tu acuse' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.announcement_acks (announcement_id, user_id, tenant_id)
  VALUES (p_announcement, auth.uid(), v_tenant) ON CONFLICT DO NOTHING;
  UPDATE public.notifications SET read_at = now()
  WHERE user_id = auth.uid() AND kind = 'announcement' AND entity_id = p_announcement AND read_at IS NULL;
END;
$$;

CREATE FUNCTION public.archive_announcement(p_announcement uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.announcements WHERE id = p_announcement;
  IF NOT FOUND OR NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Sin permiso' USING ERRCODE = '42501';
  END IF;
  UPDATE public.announcements SET archived_at = now() WHERE id = p_announcement AND archived_at IS NULL;
END;
$$;

-- Quién ha firmado y quién falta, por comunicado (INVOKER: solo el personal ve a todos).
CREATE FUNCTION public.announcement_ack_rows(p_tenant uuid)
RETURNS TABLE (announcement_id uuid, user_id uuid, external_company_id uuid, role text, acknowledged_at timestamptz)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT a.id, m.user_id, m.external_company_id, m.role, k.acknowledged_at
  FROM public.announcements a
  JOIN public.external_members m ON m.tenant_id = a.tenant_id AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
  JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
  LEFT JOIN public.announcement_acks k ON k.announcement_id = a.id AND k.user_id = m.user_id
  WHERE a.tenant_id = p_tenant AND a.requires_ack
    AND (a.target = 'all' OR EXISTS (
      SELECT 1 FROM public.announcement_targets t
      WHERE t.announcement_id = a.id AND t.external_company_id = m.external_company_id));
$$;

-- ---------------------------------------------------------------------------
-- Notificaciones al revisar documentos y al vencer (reemplaza las funciones de la Fase 2)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.review_document(p_document uuid, p_decision text, p_note text DEFAULT '')
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_doc  public.external_documents%ROWTYPE;
  v_type text;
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

  SELECT name INTO v_type FROM public.document_types WHERE id = v_doc.document_type_id;
  IF v_doc.uploaded_by IS NOT NULL AND v_doc.uploaded_by <> auth.uid() THEN
    PERFORM public.notify(v_doc.tenant_id, v_doc.uploaded_by, 'document_review',
      CASE WHEN p_decision = 'approved' THEN 'Documento aprobado: ' ELSE 'Documento rechazado: ' END || v_type,
      CASE WHEN p_decision = 'rejected' THEN 'Motivo: ' || left(trim(p_note), 250) ELSE 'Ya cuenta como vigente.' END,
      'documents', p_document);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.generate_document_alerts()
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_count int := 0;
  a       record;
  u       record;
BEGIN
  FOR a IN
    WITH current_docs AS (
      SELECT DISTINCT ON (d.external_company_id, d.document_type_id, d.member_id)
             d.id, d.tenant_id, d.external_company_id, d.document_type_id, d.expires_on
      FROM public.external_documents d
      WHERE d.status = 'approved'
      ORDER BY d.external_company_id, d.document_type_id, d.member_id, d.created_at DESC
    ), due AS (
      SELECT id, tenant_id, external_company_id, document_type_id, expires_on,
        CASE WHEN expires_on < current_date THEN 'expired'
             WHEN expires_on <= current_date + 7 THEN 'd7'
             WHEN expires_on <= current_date + 15 THEN 'd15'
             WHEN expires_on <= current_date + 30 THEN 'd30' END AS kind
      FROM current_docs WHERE expires_on IS NOT NULL
    ), ins AS (
      INSERT INTO public.document_alerts (tenant_id, external_company_id, document_id, kind)
      SELECT tenant_id, external_company_id, id, kind FROM due WHERE kind IS NOT NULL
      ON CONFLICT (document_id, kind) DO NOTHING
      RETURNING id, tenant_id, external_company_id, document_id, kind
    )
    SELECT i.id AS alert_id, i.tenant_id, i.external_company_id, i.document_id, i.kind,
           t.name AS type_name, c.name AS company_name, d.expires_on
    FROM ins i
    JOIN public.external_documents d ON d.id = i.document_id
    JOIN public.document_types t ON t.id = d.document_type_id
    JOIN public.external_companies c ON c.id = i.external_company_id
  LOOP
    v_count := v_count + 1;
    FOR u IN
      SELECT tm.user_id FROM public.tenant_members tm WHERE tm.tenant_id = a.tenant_id AND tm.role IN ('admin', 'coordinator')
      UNION
      SELECT m.user_id FROM public.external_members m
      WHERE m.external_company_id = a.external_company_id AND m.status = 'active' AND m.role = 'ext_admin'
    LOOP
      PERFORM public.notify(a.tenant_id, u.user_id, 'document_alert',
        CASE WHEN a.kind = 'expired' THEN 'Documento vencido: ' ELSE 'Documento por vencer: ' END || a.type_name,
        a.company_name || ' · ' || CASE WHEN a.kind = 'expired' THEN 'venció el ' ELSE 'vence el ' END || to_char(a.expires_on, 'DD/MM/YYYY'),
        'documents', a.document_id);
    END LOOP;
    UPDATE public.document_alerts SET notified_at = now() WHERE id = a.alert_id;
  END LOOP;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.threads                  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.thread_reads             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcement_targets     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcement_acks        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE public.notifications            FORCE ROW LEVEL SECURITY;
ALTER TABLE public.threads                  FORCE ROW LEVEL SECURITY;
ALTER TABLE public.messages                 FORCE ROW LEVEL SECURITY;
ALTER TABLE public.thread_reads             FORCE ROW LEVEL SECURITY;
ALTER TABLE public.announcements            FORCE ROW LEVEL SECURITY;
ALTER TABLE public.announcement_targets     FORCE ROW LEVEL SECURITY;
ALTER TABLE public.announcement_acks        FORCE ROW LEVEL SECURITY;

CREATE POLICY prefs_all ON public.notification_preferences FOR ALL TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY notifications_select ON public.notifications FOR SELECT TO authenticated USING (user_id = auth.uid());
CREATE POLICY notifications_update ON public.notifications FOR UPDATE TO authenticated
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY threads_select ON public.threads FOR SELECT TO authenticated USING (public.can_see_thread(id));
CREATE POLICY messages_select ON public.messages FOR SELECT TO authenticated USING (public.can_see_thread(thread_id));
CREATE POLICY thread_reads_select ON public.thread_reads FOR SELECT TO authenticated USING (user_id = auth.uid());

CREATE POLICY announcements_select ON public.announcements FOR SELECT TO authenticated USING (public.can_read_announcement(id));
CREATE POLICY ann_targets_select ON public.announcement_targets FOR SELECT TO authenticated
  USING (public.can_read_announcement(announcement_id));
CREATE POLICY ann_acks_select ON public.announcement_acks FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.is_tenant_member(tenant_id));

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.notification_preferences, public.notifications, public.threads, public.messages,
  public.thread_reads, public.announcements, public.announcement_targets, public.announcement_acks FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.notification_preferences TO authenticated;
GRANT SELECT ON public.notifications TO authenticated;
GRANT UPDATE (read_at) ON public.notifications TO authenticated;
GRANT SELECT ON public.threads, public.messages, public.thread_reads,
  public.announcements, public.announcement_targets, public.announcement_acks TO authenticated;

REVOKE ALL ON FUNCTION
  public.can_see_thread(uuid), public.can_read_announcement(uuid),
  public.create_thread(uuid, text, text, text), public.post_message(uuid, text), public.mark_thread_read(uuid),
  public.set_thread_closed(uuid, boolean), public.thread_unread_counts(),
  public.publish_announcement(uuid, text, text, text, boolean, date, uuid[]),
  public.acknowledge_announcement(uuid), public.archive_announcement(uuid), public.announcement_ack_rows(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.can_see_thread(uuid), public.can_read_announcement(uuid),
  public.create_thread(uuid, text, text, text), public.post_message(uuid, text), public.mark_thread_read(uuid),
  public.set_thread_closed(uuid, boolean), public.thread_unread_counts(),
  public.publish_announcement(uuid, text, text, text, boolean, date, uuid[]),
  public.acknowledge_announcement(uuid), public.archive_announcement(uuid), public.announcement_ack_rows(uuid)
  TO authenticated;
