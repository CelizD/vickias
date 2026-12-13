-- Fase 9 (B): solicitud de baja de cuenta. No borra nada por sí sola: un operador revisa la
-- solicitud y elimina al usuario en Supabase (Authentication → Users); sus datos personales caen en cascada.

CREATE TABLE public.account_deletion_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email         text NOT NULL DEFAULT '',
  reason        text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 500),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancelled')),
  requested_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
-- Una sola solicitud pendiente por usuario.
CREATE UNIQUE INDEX uq_deletion_pending ON public.account_deletion_requests(user_id) WHERE status = 'pending';

ALTER TABLE public.account_deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY deletion_select_own ON public.account_deletion_requests FOR SELECT TO authenticated USING (user_id = auth.uid());
REVOKE ALL ON public.account_deletion_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.account_deletion_requests TO authenticated;

-- Pide la baja (idempotente: si ya hay una pendiente, devuelve esa).
CREATE FUNCTION public.request_account_deletion(p_reason text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_id uuid; v_reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF char_length(v_reason) > 500 THEN RAISE EXCEPTION 'El motivo admite hasta 500 caracteres.' USING ERRCODE = '22023'; END IF;
  SELECT id INTO v_id FROM public.account_deletion_requests WHERE user_id = v_uid AND status = 'pending';
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.account_deletion_requests (user_id, email, reason)
  VALUES (v_uid, COALESCE((SELECT email FROM public.profiles WHERE id = v_uid), ''), v_reason)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Retira la solicitud pendiente. Devuelve true si había una.
CREATE FUNCTION public.cancel_account_deletion()
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_n int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  UPDATE public.account_deletion_requests SET status = 'cancelled', resolved_at = now()
   WHERE user_id = v_uid AND status = 'pending';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END $$;

CREATE FUNCTION public.my_deletion_request()
RETURNS timestamptz LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN (SELECT requested_at FROM public.account_deletion_requests WHERE user_id = v_uid AND status = 'pending');
END $$;

-- Consola del operador: solicitudes pendientes, las más antiguas primero.
CREATE FUNCTION public.operator_list_deletion_requests()
RETURNS TABLE (id uuid, email text, reason text, requested_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN RAISE EXCEPTION 'Sin permiso' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT r.id, r.email, r.reason, r.requested_at
    FROM public.account_deletion_requests r WHERE r.status = 'pending' ORDER BY r.requested_at;
END $$;

REVOKE ALL ON FUNCTION public.request_account_deletion(text), public.cancel_account_deletion(), public.my_deletion_request(),
  public.operator_list_deletion_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_account_deletion(text), public.cancel_account_deletion(), public.my_deletion_request(),
  public.operator_list_deletion_requests() TO authenticated;
