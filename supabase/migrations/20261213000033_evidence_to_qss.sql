-- QSS Communication · Migración 33: las evidencias del trabajo se envían a la orden de QSS.
-- Cada evidencia nueva de un trabajo ligado a una OT (con la escritura activada) se encola; el servidor
-- la descarga y la publica en QSS como comentario con foto (JPG/PNG chicos) o con una nota (PDF o archivos grandes).

ALTER TABLE public.qss_outbox DROP CONSTRAINT IF EXISTS qss_outbox_action_check;
ALTER TABLE public.qss_outbox ADD CONSTRAINT qss_outbox_action_check
  CHECK (action IN ('offered', 'accepted', 'declined', 'start', 'complete')
         OR action ~ '^comment:[0-9a-f-]{36}$' OR action ~ '^evidence:[0-9a-f-]{36}$');

CREATE OR REPLACE FUNCTION public.qss_enqueue_evidence()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_order uuid;
  v_author text;
BEGIN
  SELECT qss_order_id INTO v_order FROM public.work_requests WHERE id = NEW.request_id;
  IF v_order IS NULL THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = NEW.tenant_id AND writeback AND status <> 'paused') THEN
    RETURN NEW;
  END IF;
  SELECT COALESCE(NULLIF(p.full_name, ''), split_part(p.email, '@', 1), 'Usuario') INTO v_author
    FROM public.profiles p WHERE p.id = NEW.uploaded_by;
  INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
  VALUES (NEW.tenant_id, NEW.request_id, v_order, 'evidence:' || NEW.id::text,
          jsonb_build_object('path', NEW.file_path, 'name', NEW.file_name, 'mime', NEW.mime_type, 'size', NEW.size_bytes,
                             'caption', NEW.caption, 'author', COALESCE(v_author, 'Usuario')))
  ON CONFLICT (work_request_id, action) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.qss_enqueue_evidence() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_qss_evidence ON public.work_evidence;
CREATE TRIGGER trg_qss_evidence
  AFTER INSERT ON public.work_evidence
  FOR EACH ROW EXECUTE FUNCTION public.qss_enqueue_evidence();
