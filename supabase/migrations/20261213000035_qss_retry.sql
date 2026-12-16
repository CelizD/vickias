-- QSS Communication · Migración 35: avisar y reintentar los envíos a QSS que se agotaron.
-- · Cuando un envío pasa a «fallido» (5 intentos) se avisa una sola vez al personal.
-- · qss_outbox_retry: el administrador vuelve a poner en cola los envíos fallidos de su empresa.

CREATE OR REPLACE FUNCTION public.qss_outbox_failed_notice()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.work_notify_staff(NEW.tenant_id, 'No se pudo enviar un cambio a QSS',
    left(coalesce(nullif(NEW.last_error, ''), 'QSS no respondió.'), 200) || ' Revisa Integración con QSS y reintenta.', NEW.work_request_id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qss_outbox_failed ON public.qss_outbox;
CREATE TRIGGER trg_qss_outbox_failed
  AFTER UPDATE OF state ON public.qss_outbox
  FOR EACH ROW
  WHEN (NEW.state = 'failed' AND OLD.state IS DISTINCT FROM 'failed')
  EXECUTE FUNCTION public.qss_outbox_failed_notice();

CREATE OR REPLACE FUNCTION public.qss_outbox_retry(p_tenant uuid)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_n int;
BEGIN
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin']) THEN
    RAISE EXCEPTION 'No tienes permiso para reintentar envíos' USING ERRCODE = '42501';
  END IF;
  UPDATE public.qss_outbox
     SET state = 'pending', attempts = 0, next_try_at = now(), claimed_at = NULL, last_error = NULL
   WHERE tenant_id = p_tenant AND state = 'failed';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, auth.uid(), 'qss.retry', 'qss_outbox', p_tenant::text, jsonb_build_object('count', v_n));
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.qss_outbox_failed_notice() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.qss_outbox_retry(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.qss_outbox_retry(uuid) TO authenticated;
