-- QSS Communication · Fase 1: empresas externas, sus técnicos e invitaciones.

CREATE TABLE public.external_companies (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 160),
  kind           text NOT NULL DEFAULT 'supplier' CHECK (kind IN ('supplier', 'contractor', 'technician', 'mechanic')),
  tax_id         text NOT NULL DEFAULT '',
  contact_name   text NOT NULL DEFAULT '',
  contact_email  text NOT NULL DEFAULT '',
  contact_phone  text NOT NULL DEFAULT '',
  notes          text NOT NULL DEFAULT '',
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_by     uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);
ALTER TABLE public.external_companies ALTER COLUMN created_by SET DEFAULT auth.uid();
CREATE INDEX idx_external_companies_tenant ON public.external_companies(tenant_id);

-- Personas externas con cuenta (se crean al aceptar una invitación).
CREATE TABLE public.external_members (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  user_id              uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role                 text NOT NULL CHECK (role IN ('ext_admin', 'ext_technician', 'ext_viewer')),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (external_company_id, user_id)
);
CREATE INDEX idx_external_members_user ON public.external_members(user_id);
CREATE INDEX idx_external_members_tenant ON public.external_members(tenant_id);

CREATE TABLE public.invitations (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind                 text NOT NULL CHECK (kind IN ('member', 'external')),
  role                 text NOT NULL,
  external_company_id  uuid REFERENCES public.external_companies(id) ON DELETE CASCADE,
  email                text NOT NULL CHECK (email = lower(email) AND position('@' IN email) > 1),
  token_hash           text NOT NULL UNIQUE,
  expires_at           timestamptz NOT NULL,
  accepted_at          timestamptz,
  accepted_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  revoked_at           timestamptz,
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (kind = 'member'   AND external_company_id IS NULL AND role IN ('admin', 'coordinator', 'viewer')) OR
    (kind = 'external' AND external_company_id IS NOT NULL AND role IN ('ext_admin', 'ext_technician', 'ext_viewer'))
  )
);
CREATE INDEX idx_invitations_tenant ON public.invitations(tenant_id, created_at DESC);

CREATE TRIGGER trg_external_companies_touch BEFORE UPDATE ON public.external_companies
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Funciones auxiliares
-- ---------------------------------------------------------------------------
-- Rol externo activo del usuario actual en una empresa externa (NULL si no aplica o está suspendida/deshabilitado).
CREATE FUNCTION public.external_role(p_company uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT m.role FROM public.external_members m
  JOIN public.external_companies c ON c.id = m.external_company_id
  WHERE m.external_company_id = p_company AND m.user_id = auth.uid()
    AND m.status = 'active' AND c.status = 'active'
  LIMIT 1;
$$;

CREATE FUNCTION public.is_external_of_tenant(p_tenant uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.external_members m
    JOIN public.external_companies c ON c.id = m.external_company_id
    WHERE m.tenant_id = p_tenant AND m.user_id = auth.uid()
      AND m.status = 'active' AND c.status = 'active'
  );
$$;

CREATE FUNCTION public.hash_invitation_token(p_token text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;

-- ---------------------------------------------------------------------------
-- Invitaciones (todas las escrituras pasan por funciones que validan permisos)
-- ---------------------------------------------------------------------------
-- Devuelve el token en claro UNA sola vez; en base de datos solo se guarda su hash.
CREATE FUNCTION public.create_invitation(
  p_tenant uuid, p_kind text, p_role text, p_email text, p_company uuid DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user   uuid := auth.uid();
  v_email  text := lower(trim(p_email));
  v_token  text;
  v_id     uuid;
  v_staff  boolean;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000';
  END IF;
  IF v_email IS NULL OR position('@' IN v_email) < 2 THEN
    RAISE EXCEPTION 'Correo inválido' USING ERRCODE = '22023';
  END IF;

  IF p_kind = 'member' THEN
    IF NOT public.has_tenant_role(p_tenant, ARRAY['admin']) THEN
      RAISE EXCEPTION 'Solo un administrador puede invitar al equipo' USING ERRCODE = '42501';
    END IF;
    IF p_company IS NOT NULL OR p_role NOT IN ('admin', 'coordinator', 'viewer') THEN
      RAISE EXCEPTION 'Rol inválido para el equipo' USING ERRCODE = '22023';
    END IF;
  ELSIF p_kind = 'external' THEN
    IF p_company IS NULL OR p_role NOT IN ('ext_admin', 'ext_technician', 'ext_viewer') THEN
      RAISE EXCEPTION 'Datos de invitación externa inválidos' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = p_tenant) THEN
      RAISE EXCEPTION 'La empresa externa no pertenece a esta empresa' USING ERRCODE = '42501';
    END IF;
    v_staff := public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']);
    IF NOT v_staff THEN
      -- Un responsable externo solo puede sumar técnicos o lectores a su propia empresa.
      IF public.external_role(p_company) IS DISTINCT FROM 'ext_admin' OR p_role = 'ext_admin' THEN
        RAISE EXCEPTION 'No tienes permiso para esta invitación' USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'Tipo de invitación inválido' USING ERRCODE = '22023';
  END IF;

  -- Una sola invitación vigente por destinatario y destino.
  UPDATE public.invitations SET revoked_at = now()
  WHERE tenant_id = p_tenant AND email = v_email AND kind = p_kind
    AND external_company_id IS NOT DISTINCT FROM p_company
    AND accepted_at IS NULL AND revoked_at IS NULL;

  v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  INSERT INTO public.invitations (tenant_id, kind, role, external_company_id, email, token_hash, expires_at, created_by)
  VALUES (p_tenant, p_kind, p_role, p_company, v_email, public.hash_invitation_token(v_token), now() + interval '7 days', v_user)
  RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, v_user, 'invitation.created', 'invitation', v_id::text,
          jsonb_build_object('kind', p_kind, 'role', p_role, 'email', v_email, 'company', p_company));
  RETURN v_token;
END;
$$;

CREATE FUNCTION public.revoke_invitation(p_invitation uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_inv public.invitations%ROWTYPE;
BEGIN
  SELECT * INTO v_inv FROM public.invitations WHERE id = p_invitation;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitación no encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF NOT (
    public.has_tenant_role(v_inv.tenant_id, ARRAY['admin', 'coordinator'])
    OR (v_inv.external_company_id IS NOT NULL AND public.external_role(v_inv.external_company_id) = 'ext_admin')
  ) THEN
    RAISE EXCEPTION 'Sin permiso' USING ERRCODE = '42501';
  END IF;
  UPDATE public.invitations SET revoked_at = now() WHERE id = p_invitation AND accepted_at IS NULL AND revoked_at IS NULL;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id)
  VALUES (v_inv.tenant_id, auth.uid(), 'invitation.revoked', 'invitation', p_invitation::text);
END;
$$;

-- Vista previa para la pantalla de invitación (antes de iniciar sesión). Solo con el token en mano.
CREATE FUNCTION public.invitation_preview(p_token text)
RETURNS TABLE (tenant_name text, kind text, role text, company_name text, email text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.name, i.kind, i.role, c.name, i.email
  FROM public.invitations i
  JOIN public.tenants t ON t.id = i.tenant_id
  LEFT JOIN public.external_companies c ON c.id = i.external_company_id
  WHERE i.token_hash = public.hash_invitation_token(p_token)
    AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
$$;

CREATE FUNCTION public.accept_invitation(p_token text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user  uuid := auth.uid();
  v_email text;
  v_inv   public.invitations%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000';
  END IF;

  SELECT * INTO v_inv FROM public.invitations
  WHERE token_hash = public.hash_invitation_token(p_token)
    AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitación inválida o vencida' USING ERRCODE = 'P0002';
  END IF;

  SELECT lower(email) INTO v_email FROM auth.users WHERE id = v_user;
  IF v_email IS DISTINCT FROM v_inv.email THEN
    RAISE EXCEPTION 'Esta invitación es para otro correo' USING ERRCODE = '42501';
  END IF;

  IF v_inv.kind = 'member' THEN
    INSERT INTO public.tenant_members (tenant_id, user_id, role)
    VALUES (v_inv.tenant_id, v_user, v_inv.role)
    ON CONFLICT (tenant_id, user_id) DO NOTHING;
  ELSE
    INSERT INTO public.external_members (tenant_id, external_company_id, user_id, role)
    VALUES (v_inv.tenant_id, v_inv.external_company_id, v_user, v_inv.role)
    ON CONFLICT (external_company_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = 'active';
  END IF;

  UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = v_inv.id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_inv.tenant_id, v_user, 'invitation.accepted', 'invitation', v_inv.id::text,
          jsonb_build_object('kind', v_inv.kind, 'role', v_inv.role));
  RETURN jsonb_build_object('tenant_id', v_inv.tenant_id, 'kind', v_inv.kind, 'role', v_inv.role,
                            'external_company_id', v_inv.external_company_id);
END;
$$;

-- Activar o deshabilitar a una persona externa. Personal de la empresa: cualquiera.
-- Responsable externo: solo técnicos y lectores de su propia empresa (no a otros responsables ni a sí mismo).
CREATE FUNCTION public.set_external_member_status(p_member uuid, p_status text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_m public.external_members%ROWTYPE;
BEGIN
  IF p_status NOT IN ('active', 'disabled') THEN
    RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_m FROM public.external_members WHERE id = p_member;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Persona no encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.has_tenant_role(v_m.tenant_id, ARRAY['admin', 'coordinator']) THEN
    IF public.external_role(v_m.external_company_id) IS DISTINCT FROM 'ext_admin'
       OR v_m.role = 'ext_admin' OR v_m.user_id = auth.uid() THEN
      RAISE EXCEPTION 'Sin permiso' USING ERRCODE = '42501';
    END IF;
  END IF;
  UPDATE public.external_members SET status = p_status WHERE id = p_member;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_m.tenant_id, auth.uid(), 'external_member.' || p_status, 'external_member', p_member::text, '{}'::jsonb);
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS
-- ---------------------------------------------------------------------------
ALTER TABLE public.external_companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_members   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invitations        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_companies FORCE ROW LEVEL SECURITY;
ALTER TABLE public.external_members   FORCE ROW LEVEL SECURITY;
ALTER TABLE public.invitations        FORCE ROW LEVEL SECURITY;

-- Los externos activos pueden ver el nombre de la empresa cliente para la que trabajan.
DROP POLICY tenants_select ON public.tenants;
CREATE POLICY tenants_select ON public.tenants FOR SELECT TO authenticated
  USING (public.is_tenant_member(id) OR public.is_external_of_tenant(id));

CREATE POLICY ext_companies_select ON public.external_companies FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id) OR public.external_role(id) IS NOT NULL);
CREATE POLICY ext_companies_insert ON public.external_companies FOR INSERT TO authenticated
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']) AND created_by = auth.uid());
CREATE POLICY ext_companies_update ON public.external_companies FOR UPDATE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']));
CREATE POLICY ext_companies_delete ON public.external_companies FOR DELETE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']));

CREATE POLICY ext_members_select ON public.external_members FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    OR user_id = auth.uid()
    OR public.external_role(external_company_id) = 'ext_admin'
  );
CREATE POLICY ext_members_update ON public.external_members FOR UPDATE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']));
CREATE POLICY ext_members_delete ON public.external_members FOR DELETE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']));

CREATE POLICY invitations_select ON public.invitations FOR SELECT TO authenticated
  USING (
    public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator'])
    OR (external_company_id IS NOT NULL AND public.external_role(external_company_id) = 'ext_admin')
  );

-- El personal de la empresa ve el perfil de las personas externas de sus empresas externas,
-- y un responsable externo ve el de su propio equipo.
CREATE POLICY profiles_select_externals ON public.profiles FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.external_members em
    WHERE em.user_id = profiles.id
      AND (public.is_tenant_member(em.tenant_id) OR public.external_role(em.external_company_id) = 'ext_admin')
  ));

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.external_companies, public.external_members, public.invitations FROM PUBLIC, anon;
GRANT SELECT, INSERT, DELETE ON public.external_companies TO authenticated;
GRANT UPDATE (name, kind, tax_id, contact_name, contact_email, contact_phone, notes, status) ON public.external_companies TO authenticated;
GRANT SELECT, DELETE ON public.external_members TO authenticated;
GRANT UPDATE (role, status) ON public.external_members TO authenticated;
-- El hash del token no se expone nunca al cliente.
GRANT SELECT (id, tenant_id, kind, role, external_company_id, email, expires_at, accepted_at, revoked_at, created_at)
  ON public.invitations TO authenticated;

REVOKE ALL ON FUNCTION public.hash_invitation_token(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.external_role(uuid), public.is_external_of_tenant(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.external_role(uuid), public.is_external_of_tenant(uuid) TO authenticated;

REVOKE ALL ON FUNCTION
  public.create_invitation(uuid, text, text, text, uuid),
  public.revoke_invitation(uuid),
  public.accept_invitation(text),
  public.set_external_member_status(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.create_invitation(uuid, text, text, text, uuid),
  public.revoke_invitation(uuid),
  public.accept_invitation(text),
  public.set_external_member_status(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.invitation_preview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.invitation_preview(text) TO anon, authenticated;
