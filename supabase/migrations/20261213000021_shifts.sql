-- Fase 15: turnos y disponibilidad de las personas externas.
-- Turnos: los programa el personal (admin/coordinador) o el responsable del proveedor; la persona los ve y recibe aviso.
-- No disponible (vacaciones, incapacidad, capacitación...): lo registra la propia persona o su responsable.
-- Privacidad: el personal de la empresa cliente ve solo "no disponible" y las fechas; el tipo y la nota
-- (por ejemplo una incapacidad) los ven únicamente la persona y el responsable de su proveedor.
-- Horas en hora local del sitio (timestamp sin zona): un turno de 22:00 a 06:00 cruza la medianoche.
-- Sin acceso directo a las tablas.

CREATE TABLE public.availability_blocks (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  member_id            uuid NOT NULL REFERENCES public.external_members(id) ON DELETE CASCADE,
  starts_on            date NOT NULL,
  ends_on              date NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('vacation', 'sick', 'training', 'other')),
  note                 text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on AND ends_on - starts_on <= 365)
);
CREATE INDEX idx_blocks_member ON public.availability_blocks(member_id, starts_on);
CREATE INDEX idx_blocks_tenant ON public.availability_blocks(tenant_id, starts_on);

CREATE TABLE public.shifts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  member_id            uuid NOT NULL REFERENCES public.external_members(id) ON DELETE CASCADE,
  work_request_id      uuid REFERENCES public.work_requests(id) ON DELETE SET NULL,
  starts_at            timestamp NOT NULL,
  ends_at              timestamp NOT NULL,
  location             text NOT NULL DEFAULT '' CHECK (char_length(location) <= 200),
  notes                text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 500),
  status               text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  cancel_reason        text NOT NULL DEFAULT '' CHECK (char_length(cancel_reason) <= 300),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  cancelled_at         timestamptz,
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '16 hours')
);
CREATE INDEX idx_shifts_member ON public.shifts(member_id, starts_at);
CREATE INDEX idx_shifts_tenant ON public.shifts(tenant_id, starts_at);

ALTER TABLE public.availability_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.availability_blocks FORCE ROW LEVEL SECURITY;
ALTER TABLE public.shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shifts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.availability_blocks, public.shifts FROM PUBLIC, anon, authenticated;

-- Programa turnos: personal (admin/coordinador) o responsable activo del proveedor.
CREATE FUNCTION public.can_manage_shifts(p_tenant uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) OR public.is_company_lead(p_tenant, p_company)
$$;

-- Registra o quita "no disponible": la propia persona (activa) o el responsable de su proveedor. El personal no.
CREATE FUNCTION public.can_manage_blocks(p_tenant uuid, p_company uuid, p_member_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.is_company_lead(p_tenant, p_company)
      OR (p_member_user = auth.uid() AND COALESCE(public.external_role(p_company) IN ('ext_admin', 'ext_technician'), false))
$$;

-- Nivel de visibilidad sobre la agenda de una persona: 0 nada, 1 general (sin tipo ni nota), 2 completo.
CREATE FUNCTION public.schedule_level(p_tenant uuid, p_company uuid, p_member_user uuid)
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT GREATEST(
    CASE WHEN public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer']) THEN 1 ELSE 0 END,
    CASE WHEN COALESCE(public.external_role(p_company), '') = 'ext_viewer' THEN 1 ELSE 0 END,
    CASE WHEN COALESCE(public.external_role(p_company), '') = 'ext_admin' THEN 2 ELSE 0 END,
    CASE WHEN p_member_user = auth.uid() AND public.external_role(p_company) IS NOT NULL THEN 2 ELSE 0 END)
$$;

CREATE FUNCTION public.create_shift(p_member uuid, p_starts timestamp, p_ends timestamp, p_work uuid, p_location text, p_notes text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m record; v_id uuid; v_loc text := btrim(COALESCE(p_location, '')); v_notes text := btrim(COALESCE(p_notes, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT x.id, x.tenant_id, x.external_company_id AS company_id, x.user_id, x.role, x.status, c.status AS company_status
    INTO m FROM public.external_members x JOIN public.external_companies c ON c.id = x.external_company_id
   WHERE x.id = p_member FOR UPDATE OF x;
  IF NOT FOUND OR NOT public.can_manage_shifts(m.tenant_id, m.company_id) THEN
    RAISE EXCEPTION 'No tienes permiso para programar turnos' USING ERRCODE = '42501';
  END IF;
  IF m.status <> 'active' OR m.company_status <> 'active' OR m.role NOT IN ('ext_admin', 'ext_technician') THEN
    RAISE EXCEPTION 'Esa persona no puede recibir turnos' USING ERRCODE = '22023';
  END IF;
  IF p_starts IS NULL OR p_ends IS NULL OR p_ends <= p_starts THEN
    RAISE EXCEPTION 'La salida debe ser posterior a la entrada' USING ERRCODE = '22023';
  END IF;
  IF p_ends - p_starts > interval '16 hours' THEN RAISE EXCEPTION 'Un turno dura hasta 16 horas' USING ERRCODE = '22023'; END IF;
  IF p_starts > now()::timestamp + interval '2 years' THEN RAISE EXCEPTION 'La fecha del turno es demasiado lejana' USING ERRCODE = '22023'; END IF;
  IF char_length(v_loc) > 200 THEN RAISE EXCEPTION 'El lugar admite hasta 200 caracteres' USING ERRCODE = '22023'; END IF;
  IF char_length(v_notes) > 500 THEN RAISE EXCEPTION 'Las notas admiten hasta 500 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_work IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.work_requests w WHERE w.id = p_work AND w.tenant_id = m.tenant_id AND w.external_company_id = m.company_id) THEN
    RAISE EXCEPTION 'Ese trabajo no es de este proveedor' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shifts s WHERE s.member_id = p_member AND s.status = 'scheduled' AND s.starts_at < p_ends AND s.ends_at > p_starts) THEN
    RAISE EXCEPTION 'La persona ya tiene un turno que se cruza con ese horario' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.availability_blocks b WHERE b.member_id = p_member AND b.starts_on <= p_ends::date AND b.ends_on >= p_starts::date) THEN
    RAISE EXCEPTION 'La persona no está disponible en esas fechas' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.shifts (tenant_id, external_company_id, member_id, work_request_id, starts_at, ends_at, location, notes, created_by)
  VALUES (m.tenant_id, m.company_id, p_member, p_work, p_starts, p_ends, v_loc, v_notes, auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (m.tenant_id, auth.uid(), 'shift.created', 'shift', v_id::text, jsonb_build_object('member', p_member, 'starts_at', p_starts, 'ends_at', p_ends));
  IF m.user_id <> auth.uid() THEN
    PERFORM public.notify(m.tenant_id, m.user_id, 'work', 'Nuevo turno: ' || to_char(p_starts, 'YYYY-MM-DD HH24:MI') || ' a ' || to_char(p_ends, 'HH24:MI'),
                          v_loc, 'work', p_work);
  END IF;
  RETURN v_id;
END $$;

CREATE FUNCTION public.cancel_shift(p_shift uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s record; v_user uuid; v_reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT * INTO s FROM public.shifts WHERE id = p_shift FOR UPDATE;
  IF NOT FOUND OR NOT public.can_manage_shifts(s.tenant_id, s.external_company_id) THEN
    RAISE EXCEPTION 'No tienes permiso para cancelar este turno' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'scheduled' THEN RAISE EXCEPTION 'El turno ya está cancelado' USING ERRCODE = '22023'; END IF;
  IF char_length(v_reason) > 300 THEN RAISE EXCEPTION 'El motivo admite hasta 300 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.shifts SET status = 'cancelled', cancelled_at = now(), cancel_reason = v_reason WHERE id = p_shift;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (s.tenant_id, auth.uid(), 'shift.cancelled', 'shift', p_shift::text, jsonb_build_object('member', s.member_id));
  SELECT user_id INTO v_user FROM public.external_members WHERE id = s.member_id;
  IF v_user IS NOT NULL AND v_user <> auth.uid() THEN
    PERFORM public.notify(s.tenant_id, v_user, 'work', 'Turno cancelado: ' || to_char(s.starts_at, 'YYYY-MM-DD HH24:MI'), v_reason, 'work', s.work_request_id);
  END IF;
END $$;

-- Devuelve {id, affected_shifts}. Si hay turnos programados en esas fechas avisa al personal (sin decir el motivo).
CREATE FUNCTION public.add_availability_block(p_member uuid, p_from date, p_to date, p_kind text, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m record; v_id uuid; v_note text := btrim(COALESCE(p_note, '')); v_aff int; v_name text; r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT x.id, x.tenant_id, x.external_company_id AS company_id, x.user_id, x.status
    INTO m FROM public.external_members x WHERE x.id = p_member FOR UPDATE;
  IF NOT FOUND OR m.status <> 'active' OR NOT public.can_manage_blocks(m.tenant_id, m.company_id, m.user_id) THEN
    RAISE EXCEPTION 'No tienes permiso para registrar la disponibilidad de esta persona' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('vacation', 'sick', 'training', 'other') THEN RAISE EXCEPTION 'Tipo inválido' USING ERRCODE = '22023'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN RAISE EXCEPTION 'La fecha final no puede ser anterior a la inicial' USING ERRCODE = '22023'; END IF;
  IF p_to - p_from > 365 THEN RAISE EXCEPTION 'El periodo admite hasta 365 días' USING ERRCODE = '22023'; END IF;
  IF p_from < current_date - 30 THEN RAISE EXCEPTION 'No se puede registrar con más de 30 días de atraso' USING ERRCODE = '22023'; END IF;
  IF p_to > current_date + 730 THEN RAISE EXCEPTION 'La fecha es demasiado lejana' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 300 THEN RAISE EXCEPTION 'La nota admite hasta 300 caracteres' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.availability_blocks b WHERE b.member_id = p_member AND b.starts_on <= p_to AND b.ends_on >= p_from) THEN
    RAISE EXCEPTION 'Ya hay un periodo no disponible que se cruza con esas fechas' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.availability_blocks (tenant_id, external_company_id, member_id, starts_on, ends_on, kind, note, created_by)
  VALUES (m.tenant_id, m.company_id, p_member, p_from, p_to, p_kind, v_note, auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (m.tenant_id, auth.uid(), 'availability.added', 'availability_block', v_id::text, jsonb_build_object('member', p_member, 'from', p_from, 'to', p_to));
  SELECT count(*) INTO v_aff FROM public.shifts s
   WHERE s.member_id = p_member AND s.status = 'scheduled' AND s.starts_at::date <= p_to AND s.ends_at::date >= p_from;
  IF v_aff > 0 THEN
    SELECT COALESCE(NULLIF(p.full_name, ''), p.email, '') INTO v_name FROM public.profiles p WHERE p.id = m.user_id;
    FOR r IN SELECT DISTINCT user_id FROM public.tenant_members WHERE tenant_id = m.tenant_id AND role IN ('admin', 'coordinator') AND user_id <> auth.uid() LOOP
      PERFORM public.notify(m.tenant_id, r.user_id, 'work', 'Cambio de disponibilidad: ' || v_name,
                            v_aff || ' turno(s) programado(s) entre ' || p_from || ' y ' || p_to, 'work', NULL);
    END LOOP;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'affected_shifts', v_aff);
END $$;

CREATE FUNCTION public.remove_availability_block(p_block uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE b record; v_user uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT * INTO b FROM public.availability_blocks WHERE id = p_block FOR UPDATE;
  IF FOUND THEN SELECT user_id INTO v_user FROM public.external_members WHERE id = b.member_id; END IF;
  IF NOT FOUND OR NOT public.can_manage_blocks(b.tenant_id, b.external_company_id, v_user) THEN
    RAISE EXCEPTION 'No tienes permiso para quitar este periodo' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.availability_blocks WHERE id = p_block;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (b.tenant_id, auth.uid(), 'availability.removed', 'availability_block', p_block::text, jsonb_build_object('member', b.member_id));
END $$;

-- Agenda del rango [p_from, p_to] (hasta 62 días): turnos y periodos no disponibles que cada quien puede ver.
-- Los periodos salen con ends_at exclusivo (el día siguiente a las 00:00). `kind` y `note` solo con visibilidad completa.
CREATE FUNCTION public.list_schedule(p_tenant uuid, p_from date, p_to date)
RETURNS TABLE (entry text, id uuid, member_id uuid, member_name text, company_id uuid, company_name text,
               starts_at timestamp, ends_at timestamp, status text, kind text, note text, work_title text, location text,
               conflict boolean, can_edit boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN RAISE EXCEPTION 'Rango de fechas inválido' USING ERRCODE = '22023'; END IF;
  IF p_to - p_from > 62 THEN RAISE EXCEPTION 'El rango admite hasta 62 días' USING ERRCODE = '22023'; END IF;
  RETURN QUERY
  SELECT * FROM (
    SELECT 'shift'::text AS entry, s.id, s.member_id, COALESCE(NULLIF(p.full_name, ''), p.email, '') AS member_name,
           s.external_company_id AS company_id, c.name AS company_name, s.starts_at, s.ends_at, s.status,
           NULL::text AS kind, NULL::text AS note,
           (SELECT w.title FROM public.work_requests w WHERE w.id = s.work_request_id) AS work_title, s.location,
           (s.status = 'scheduled' AND EXISTS (SELECT 1 FROM public.availability_blocks b WHERE b.member_id = s.member_id AND b.starts_on <= s.ends_at::date AND b.ends_on >= s.starts_at::date)) AS conflict,
           public.can_manage_shifts(s.tenant_id, s.external_company_id) AS can_edit
      FROM public.shifts s
      JOIN public.external_members m ON m.id = s.member_id
      JOIN public.external_companies c ON c.id = s.external_company_id
      LEFT JOIN public.profiles p ON p.id = m.user_id
     WHERE s.tenant_id = p_tenant AND s.starts_at < (p_to + 1)::timestamp AND s.ends_at > p_from::timestamp
       AND public.schedule_level(s.tenant_id, s.external_company_id, m.user_id) >= 1
    UNION ALL
    SELECT 'block'::text, b.id, b.member_id, COALESCE(NULLIF(p.full_name, ''), p.email, ''), b.external_company_id, c.name,
           b.starts_on::timestamp, (b.ends_on + 1)::timestamp, 'unavailable'::text,
           CASE WHEN public.schedule_level(b.tenant_id, b.external_company_id, m.user_id) >= 2 THEN b.kind END,
           CASE WHEN public.schedule_level(b.tenant_id, b.external_company_id, m.user_id) >= 2 THEN b.note END,
           NULL::text, ''::text,
           EXISTS (SELECT 1 FROM public.shifts s WHERE s.member_id = b.member_id AND s.status = 'scheduled' AND s.starts_at::date <= b.ends_on AND s.ends_at::date >= b.starts_on),
           public.can_manage_blocks(b.tenant_id, b.external_company_id, m.user_id)
      FROM public.availability_blocks b
      JOIN public.external_members m ON m.id = b.member_id
      JOIN public.external_companies c ON c.id = b.external_company_id
      LEFT JOIN public.profiles p ON p.id = m.user_id
     WHERE b.tenant_id = p_tenant AND b.starts_on <= p_to AND b.ends_on >= p_from
       AND public.schedule_level(b.tenant_id, b.external_company_id, m.user_id) >= 1
  ) x ORDER BY x.starts_at, x.member_name LIMIT 1000;
END $$;

-- Retención y exportación de datos personales: se incluyen turnos y disponibilidad.
CREATE OR REPLACE FUNCTION public.export_my_data()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN jsonb_build_object(
    'exported_at', now(),
    'profile', (SELECT to_jsonb(p) FROM public.profiles p WHERE p.id = v_uid),
    'staff_memberships', COALESCE((SELECT jsonb_agg(jsonb_build_object('tenant_id', m.tenant_id, 'role', m.role, 'created_at', m.created_at))
                                     FROM public.tenant_members m WHERE m.user_id = v_uid), '[]'::jsonb),
    'external_memberships', COALESCE((SELECT jsonb_agg(jsonb_build_object('tenant_id', e.tenant_id, 'company_id', e.external_company_id,
                                                                          'role', e.role, 'status', e.status, 'created_at', e.created_at))
                                        FROM public.external_members e WHERE e.user_id = v_uid), '[]'::jsonb),
    'shifts', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT s.starts_at, s.ends_at, s.location, s.notes, s.status FROM public.shifts s
          JOIN public.external_members e ON e.id = s.member_id WHERE e.user_id = v_uid ORDER BY s.starts_at DESC LIMIT 1000) x), '[]'::jsonb),
    'unavailability', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT b.starts_on, b.ends_on, b.kind, b.note FROM public.availability_blocks b
          JOIN public.external_members e ON e.id = b.member_id WHERE e.user_id = v_uid ORDER BY b.starts_on DESC LIMIT 1000) x), '[]'::jsonb),
    'notifications', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT kind, title, body, read_at, created_at FROM public.notifications
         WHERE user_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb),
    'activity', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT action, entity_type, entity_id, created_at FROM public.audit_logs
         WHERE actor_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb)
  );
END $$;

-- Los turnos terminados hace más de 2 años y los periodos no disponibles terminados hace más de 1 año se borran.
CREATE OR REPLACE FUNCTION public.retention_cleanup()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n_notif int; n_events int; n_outbox int; n_rate int; n_inv int; n_access int; n_shifts int; n_blocks int;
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

  DELETE FROM public.shifts WHERE ends_at < now()::timestamp - interval '2 years';
  GET DIAGNOSTICS n_shifts = ROW_COUNT;

  DELETE FROM public.availability_blocks WHERE ends_on < current_date - 365;
  GET DIAGNOSTICS n_blocks = ROW_COUNT;

  RETURN jsonb_build_object('notifications', n_notif, 'qss_events', n_events, 'qss_outbox', n_outbox,
                            'rate_limits', n_rate, 'invitations', n_inv, 'access_events', n_access,
                            'shifts', n_shifts, 'availability_blocks', n_blocks);
END $$;

REVOKE ALL ON FUNCTION public.can_manage_shifts(uuid, uuid), public.can_manage_blocks(uuid, uuid, uuid), public.schedule_level(uuid, uuid, uuid),
  public.create_shift(uuid, timestamp, timestamp, uuid, text, text), public.cancel_shift(uuid, text),
  public.add_availability_block(uuid, date, date, text, text), public.remove_availability_block(uuid),
  public.list_schedule(uuid, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shift(uuid, timestamp, timestamp, uuid, text, text), public.cancel_shift(uuid, text),
  public.add_availability_block(uuid, date, date, text, text), public.remove_availability_block(uuid),
  public.list_schedule(uuid, date, date) TO authenticated;
REVOKE ALL ON FUNCTION public.retention_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retention_cleanup() TO service_role;
