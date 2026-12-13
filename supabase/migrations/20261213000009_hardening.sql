-- Fase 7: límites de uso, retención de datos y exportación de datos personales.

-- Límite de peticiones (ventana fija). Solo lo usa el servidor (service_role).
CREATE TABLE public.rate_limits (
  key          text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 200),
  window_start timestamptz NOT NULL,
  hits         int NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.rate_limits FROM PUBLIC, anon, authenticated;

-- true = permitido; false = excedido. Atómico (un solo UPSERT).
CREATE FUNCTION public.rate_limit_hit(p_key text, p_limit int, p_window_seconds int)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_start timestamptz;
  v_hits  int;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_window_seconds IS NULL OR p_window_seconds < 1 THEN
    RAISE EXCEPTION 'Parámetros inválidos' USING ERRCODE = '22023';
  END IF;
  v_start := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  INSERT INTO public.rate_limits AS r (key, window_start, hits)
  VALUES (p_key, v_start, 1)
  ON CONFLICT (key, window_start) DO UPDATE SET hits = r.hits + 1
  RETURNING r.hits INTO v_hits;
  RETURN v_hits <= p_limit;
END $$;
REVOKE ALL ON FUNCTION public.rate_limit_hit(text, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rate_limit_hit(text, int, int) TO service_role;

-- Retención: borra datos operativos viejos. La bitácora de auditoría y los trabajos NO se tocan.
CREATE FUNCTION public.retention_cleanup()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n_notif int; n_events int; n_outbox int; n_rate int; n_inv int;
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

  -- Invitaciones sin usar (vencidas o revocadas) hace más de 90 días; las aceptadas se conservan.
  DELETE FROM public.invitations
   WHERE accepted_at IS NULL
     AND COALESCE(revoked_at, expires_at) < now() - interval '90 days';
  GET DIAGNOSTICS n_inv = ROW_COUNT;

  RETURN jsonb_build_object('notifications', n_notif, 'qss_events', n_events, 'qss_outbox', n_outbox,
                            'rate_limits', n_rate, 'invitations', n_inv);
END $$;
REVOKE ALL ON FUNCTION public.retention_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retention_cleanup() TO service_role;

-- Exportación de los datos personales de quien llama (derecho de acceso). Solo lo propio.
CREATE FUNCTION public.export_my_data()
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
    'notifications', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT kind, title, body, read_at, created_at FROM public.notifications
         WHERE user_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb),
    'activity', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT action, entity_type, entity_id, created_at FROM public.audit_logs
         WHERE actor_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb)
  );
END $$;
REVOKE ALL ON FUNCTION public.export_my_data() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.export_my_data() TO authenticated;
