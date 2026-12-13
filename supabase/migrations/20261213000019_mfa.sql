-- Fase 11: verificación en dos pasos (TOTP) con control en el servidor.
-- Regla: si una persona tiene un factor verificado, o pertenece a una empresa que exige 2FA,
-- solo una sesión con nivel «aal2» (código ya verificado) puede leer o escribir datos de empresas.
-- Se aplica en dos capas: (1) los ayudantes de pertenencia que usan las políticas RLS y la mayoría de
-- las funciones, y (2) un «pre-request» de PostgREST que rechaza TODA petición sin aal2 (salvo my_mfa_state).

ALTER TABLE public.tenants ADD COLUMN require_2fa boolean NOT NULL DEFAULT false;

-- Antes un admin podía actualizar cualquier columna de su empresa (incluido el estado de la cuenta o esta
-- exigencia) con una petición directa. El cliente solo necesita cambiar el nombre.
REVOKE UPDATE ON public.tenants FROM authenticated;
GRANT UPDATE (name) ON public.tenants TO authenticated;

-- ¿Tiene esta persona un factor TOTP verificado? (interno)
CREATE FUNCTION public.mfa_enrolled(p_user uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM auth.mfa_factors f WHERE f.user_id = p_user AND f.status = 'verified')
$$;

-- ¿Se le exige 2FA a la persona de la sesión? (interno)
CREATE FUNCTION public.mfa_required()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NOT NULL AND (
    public.mfa_enrolled(auth.uid())
    OR EXISTS (SELECT 1 FROM public.tenant_members m JOIN public.tenants t ON t.id = m.tenant_id
                WHERE m.user_id = auth.uid() AND t.require_2fa)
    OR EXISTS (SELECT 1 FROM public.external_members m JOIN public.tenants t ON t.id = m.tenant_id
                WHERE m.user_id = auth.uid() AND m.status = 'active' AND t.require_2fa)
  )
$$;

-- ¿La sesión cumple? Sí si no se exige 2FA o si el token ya es aal2. Sin sesión: no aplica (otros controles niegan).
CREATE FUNCTION public.mfa_ok()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT auth.uid() IS NULL
      OR COALESCE(auth.jwt() ->> 'aal', '') = 'aal2'
      OR NOT public.mfa_required()
$$;

-- Capa 1: los ayudantes de pertenencia exigen que la sesión cumpla.
CREATE OR REPLACE FUNCTION public.is_tenant_member(p_tenant uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.tenant_members WHERE tenant_id = p_tenant AND user_id = auth.uid())
     AND public.mfa_ok()
$$;
CREATE OR REPLACE FUNCTION public.has_tenant_role(p_tenant uuid, p_roles text[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.tenant_members WHERE tenant_id = p_tenant AND user_id = auth.uid() AND role = ANY (p_roles))
     AND public.mfa_ok()
$$;
CREATE OR REPLACE FUNCTION public.external_role(p_company uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.role FROM public.external_members m
  JOIN public.external_companies c ON c.id = m.external_company_id
  WHERE m.external_company_id = p_company AND m.user_id = auth.uid()
    AND m.status = 'active' AND c.status = 'active'
    AND public.mfa_ok()
  LIMIT 1;
$$;
CREATE OR REPLACE FUNCTION public.is_external_of_tenant(p_tenant uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.external_members m
    JOIN public.external_companies c ON c.id = m.external_company_id
    WHERE m.tenant_id = p_tenant AND m.user_id = auth.uid()
      AND m.status = 'active' AND c.status = 'active'
  ) AND public.mfa_ok();
$$;
CREATE OR REPLACE FUNCTION public.is_platform_operator()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_operators WHERE user_id = auth.uid()) AND public.mfa_ok();
$$;

-- Capa 2: pre-request de PostgREST. Rechaza cualquier petición de una sesión que debe tener 2FA y no lo ha verificado,
-- salvo la consulta de estado que el cliente necesita para mostrar el código. Cubre también las funciones que
-- consultan las tablas de miembros directamente.
CREATE FUNCTION public.enforce_mfa()
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN; END IF;
  IF COALESCE(current_setting('request.path', true), '') = '/rpc/my_mfa_state' THEN RETURN; END IF;
  IF NOT public.mfa_ok() THEN
    RAISE EXCEPTION 'Se requiere verificación en dos pasos' USING ERRCODE = 'PT403', HINT = 'mfa_required';
  END IF;
END $$;

-- Estado para el cliente: ok = puede entrar; required = se le exige; enrolled = ya tiene un factor.
CREATE FUNCTION public.my_mfa_state()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN jsonb_build_object(
    'ok', public.mfa_ok(),
    'required', public.mfa_required(),
    'enrolled', public.mfa_enrolled(auth.uid()),
    'aal', COALESCE(auth.jwt() ->> 'aal', 'aal1'));
END $$;

-- Un admin exige (o deja de exigir) 2FA a toda la gente de su empresa. Para exigirlo, él mismo debe tener ya 2FA activo
-- (si no, se encerraría fuera). Queda en la bitácora.
CREATE FUNCTION public.set_tenant_2fa_required(p_tenant uuid, p_required boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin']) THEN
    RAISE EXCEPTION 'Solo un administrador puede cambiar esto' USING ERRCODE = '42501';
  END IF;
  IF p_required IS NULL THEN RAISE EXCEPTION 'Valor inválido' USING ERRCODE = '22023'; END IF;
  IF p_required AND NOT public.mfa_enrolled(auth.uid()) THEN
    RAISE EXCEPTION 'Activa primero tu propia verificación en dos pasos' USING ERRCODE = '22023';
  END IF;
  UPDATE public.tenants SET require_2fa = p_required WHERE id = p_tenant;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, auth.uid(), CASE WHEN p_required THEN 'security.2fa_required' ELSE 'security.2fa_optional' END, 'tenant', p_tenant::text, '{}'::jsonb);
END $$;

-- Panel del admin: si se exige y cuánta gente ya lo activó.
CREATE FUNCTION public.tenant_2fa_status(p_tenant uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin']) THEN
    RAISE EXCEPTION 'Solo un administrador puede ver esto' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'required', (SELECT t.require_2fa FROM public.tenants t WHERE t.id = p_tenant),
    'staff_total', (SELECT count(*) FROM public.tenant_members m WHERE m.tenant_id = p_tenant),
    'staff_enrolled', (SELECT count(*) FROM public.tenant_members m WHERE m.tenant_id = p_tenant AND public.mfa_enrolled(m.user_id)),
    'externals_total', (SELECT count(*) FROM public.external_members m WHERE m.tenant_id = p_tenant AND m.status = 'active'),
    'externals_enrolled', (SELECT count(*) FROM public.external_members m WHERE m.tenant_id = p_tenant AND m.status = 'active' AND public.mfa_enrolled(m.user_id)));
END $$;

REVOKE ALL ON FUNCTION public.mfa_enrolled(uuid), public.mfa_required(), public.mfa_ok(), public.enforce_mfa(),
  public.my_mfa_state(), public.set_tenant_2fa_required(uuid, boolean), public.tenant_2fa_status(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.my_mfa_state(), public.set_tenant_2fa_required(uuid, boolean), public.tenant_2fa_status(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_mfa() TO anon, authenticated, service_role;

-- Activa el pre-request en PostgREST (Supabase). Si no hay permiso, avisa: hay que correr esa línea a mano.
-- Para quitarlo en una emergencia: alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config';
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticator') THEN
    ALTER ROLE authenticator SET pgrst.db_pre_request = 'public.enforce_mfa';
    PERFORM pg_notify('pgrst', 'reload config');
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Sin permiso para activar el pre-request: ejecuta  alter role authenticator set pgrst.db_pre_request = ''public.enforce_mfa''; notify pgrst, ''reload config'';';
END $$;
