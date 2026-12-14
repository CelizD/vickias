-- QSS Communication · Migración 30: write-back hacia QSS cuando se ofrece, acepta o rechaza
-- una orden de mantenimiento por un contratista externo (además de iniciar y completar).

ALTER TABLE public.qss_outbox
  ADD COLUMN IF NOT EXISTS payload jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.qss_outbox DROP CONSTRAINT IF EXISTS qss_outbox_action_check;
ALTER TABLE public.qss_outbox ADD CONSTRAINT qss_outbox_action_check
  CHECK (action IN ('offered', 'accepted', 'declined', 'start', 'complete'));

CREATE OR REPLACE FUNCTION public.qss_enqueue_writeback()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_company_name text;
BEGIN
  IF NEW.qss_order_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.qss_connections
    WHERE tenant_id = NEW.tenant_id AND writeback AND status <> 'paused'
  ) THEN
    RETURN NEW;
  END IF;

  SELECT c.name INTO v_company_name
  FROM public.external_companies c
  WHERE c.id = NEW.external_company_id;

  -- 1) Orden recién ligada/ofrecida desde QSS
  IF OLD.qss_order_id IS NULL AND NEW.offer_status = 'pending' THEN
    INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
    VALUES (
      NEW.tenant_id, NEW.id, NEW.qss_order_id, 'offered',
      jsonb_build_object('contractorName', coalesce(v_company_name, ''))
    )
    ON CONFLICT (work_request_id, action) DO NOTHING;
  END IF;

  -- 2) Contratista externo acepta o rechaza la orden ofrecida
  IF OLD.offer_status IS DISTINCT FROM NEW.offer_status THEN
    IF NEW.offer_status = 'accepted' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
      VALUES (
        NEW.tenant_id, NEW.id, NEW.qss_order_id, 'accepted',
        jsonb_build_object('contractorName', coalesce(v_company_name, ''))
      )
      ON CONFLICT (work_request_id, action) DO NOTHING;
    ELSIF NEW.offer_status = 'declined' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
      VALUES (
        NEW.tenant_id, NEW.id, NEW.qss_order_id, 'declined',
        jsonb_build_object(
          'contractorName', coalesce(v_company_name, ''),
          'reason', coalesce(NEW.declined_reason, '')
        )
      )
      ON CONFLICT (work_request_id, action) DO NOTHING;
    END IF;
  END IF;

  -- 3) Avance operativo del técnico externo (iniciar / completar)
  IF OLD.status IS DISTINCT FROM NEW.status THEN
    IF NEW.status = 'in_progress' AND OLD.status = 'assigned' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action)
      VALUES (NEW.tenant_id, NEW.id, NEW.qss_order_id, 'start')
      ON CONFLICT (work_request_id, action) DO NOTHING;
    ELSIF NEW.status = 'completed' THEN
      INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action)
      VALUES (NEW.tenant_id, NEW.id, NEW.qss_order_id, 'complete')
      ON CONFLICT (work_request_id, action) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_qss_writeback ON public.work_requests;
CREATE TRIGGER trg_qss_writeback
  AFTER UPDATE OF status, offer_status, qss_order_id ON public.work_requests
  FOR EACH ROW
  WHEN (
    NEW.qss_order_id IS NOT NULL
    AND (
      OLD.status IS DISTINCT FROM NEW.status
      OR OLD.offer_status IS DISTINCT FROM NEW.offer_status
      OR OLD.qss_order_id IS DISTINCT FROM NEW.qss_order_id
    )
  )
  EXECUTE FUNCTION public.qss_enqueue_writeback();

DROP FUNCTION IF EXISTS public.qss_outbox_claim(int, uuid);
CREATE FUNCTION public.qss_outbox_claim(p_limit int, p_tenant uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid, tenant_id uuid, action text, qss_order_id text,
  base_url text, api_key_enc text, payload jsonb
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.qss_outbox o
     SET state = 'failed', claimed_at = NULL, last_error = COALESCE(NULLIF(o.last_error, ''), 'Tiempo agotado')
   WHERE o.state = 'sending' AND o.claimed_at < now() - interval '10 minutes' AND o.attempts >= 5
     AND (p_tenant IS NULL OR o.tenant_id = p_tenant);

  RETURN QUERY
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
  SELECT m.id, m.tenant_id, m.action, q.qss_order_id, c.base_url, c.api_key_enc, m.payload
  FROM marked m JOIN public.qss_orders q ON q.id = m.qss_order_id
  JOIN public.qss_connections c ON c.tenant_id = m.tenant_id AND c.writeback AND c.status <> 'paused';
END;
$$;

REVOKE ALL ON FUNCTION public.qss_enqueue_writeback(), public.qss_outbox_claim(int, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qss_outbox_claim(int, uuid) TO service_role;
