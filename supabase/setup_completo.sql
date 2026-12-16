-- QSS Communication: instalación completa (migraciones 1 a 35 en orden).
-- Pégalo ENTERO en Supabase → SQL Editor → New query → Run, en un proyecto NUEVO y vacío.
-- Si ya aplicaste migraciones con la CLI (supabase db push), NO lo ejecutes: volvería a crear lo existente.

-- ===== 20261213000001_base_tenants_rls.sql =====
-- QSS Communication · Fase 0: esquema base multi-empresa con RLS.
-- Requiere el esquema `auth` de Supabase (auth.users, auth.uid()).

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------
CREATE TABLE public.profiles (
  id          uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email       text NOT NULL DEFAULT '',
  full_name   text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$'),
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('trial', 'active', 'past_due', 'suspended', 'cancelled')),
  created_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Equipo de la empresa cliente (admin, coordinador, solo lectura).
CREATE TABLE public.tenant_members (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('admin', 'coordinator', 'viewer')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX idx_tenant_members_user ON public.tenant_members(user_id);

-- Bitácora inmutable: solo se inserta y se lee; nunca se edita ni se borra.
CREATE TABLE public.audit_logs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  actor_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  action      text NOT NULL,
  entity_type text NOT NULL DEFAULT '',
  entity_id   text NOT NULL DEFAULT '',
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_logs_tenant ON public.audit_logs(tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Funciones auxiliares (SECURITY DEFINER para evitar recursión en las políticas)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.is_tenant_member(p_tenant uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_members
    WHERE tenant_id = p_tenant AND user_id = auth.uid()
  );
$$;

CREATE FUNCTION public.has_tenant_role(p_tenant uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_members
    WHERE tenant_id = p_tenant AND user_id = auth.uid() AND role = ANY (p_roles)
  );
$$;

-- Alta de empresa: crea el tenant y deja al creador como admin, con bitácora.
CREATE FUNCTION public.create_tenant(p_name text, p_slug text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user   uuid := auth.uid();
  v_tenant uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000';
  END IF;
  INSERT INTO public.tenants (name, slug, created_by)
  VALUES (trim(p_name), lower(trim(p_slug)), v_user)
  RETURNING id INTO v_tenant;
  INSERT INTO public.tenant_members (tenant_id, user_id, role) VALUES (v_tenant, v_user, 'admin');
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id)
  VALUES (v_tenant, v_user, 'tenant.created', 'tenant', v_tenant::text);
  RETURN v_tenant;
END;
$$;

-- Crea el perfil al registrarse un usuario en auth.users.
CREATE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (NEW.id, COALESCE(NEW.email, ''), COALESCE(NEW.raw_user_meta_data ->> 'full_name', ''))
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Nunca dejar una empresa sin administrador.
CREATE FUNCTION public.protect_last_admin()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.role = 'admin'
     AND (TG_OP = 'DELETE' OR NEW.role <> 'admin')
     AND NOT EXISTS (
       SELECT 1 FROM public.tenant_members
       WHERE tenant_id = OLD.tenant_id AND role = 'admin' AND id <> OLD.id
     )
     AND EXISTS (SELECT 1 FROM public.tenants WHERE id = OLD.tenant_id) THEN
    RAISE EXCEPTION 'La empresa debe conservar al menos un administrador' USING ERRCODE = '23514';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE TRIGGER trg_protect_last_admin BEFORE UPDATE OR DELETE ON public.tenant_members
  FOR EACH ROW EXECUTE FUNCTION public.protect_last_admin();

CREATE FUNCTION public.touch_updated_at()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;
CREATE TRIGGER trg_profiles_touch BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
CREATE TRIGGER trg_tenants_touch  BEFORE UPDATE ON public.tenants  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security (deny-by-default)
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tenants        FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_members FORCE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs     FORCE ROW LEVEL SECURITY;

-- profiles: el propio usuario y quienes comparten empresa con él.
CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated USING (
  id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.tenant_members mine
    JOIN public.tenant_members theirs ON theirs.tenant_id = mine.tenant_id
    WHERE mine.user_id = auth.uid() AND theirs.user_id = profiles.id
  )
);
CREATE POLICY profiles_update_own ON public.profiles FOR UPDATE TO authenticated
  USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- tenants: lo ve cualquier miembro; solo un admin lo edita. El alta va por create_tenant().
CREATE POLICY tenants_select ON public.tenants FOR SELECT TO authenticated
  USING (public.is_tenant_member(id));
CREATE POLICY tenants_update ON public.tenants FOR UPDATE TO authenticated
  USING (public.has_tenant_role(id, ARRAY['admin']))
  WITH CHECK (public.has_tenant_role(id, ARRAY['admin']));

-- tenant_members: lo ven los miembros de la misma empresa; solo un admin lo gestiona.
CREATE POLICY members_select ON public.tenant_members FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY members_insert ON public.tenant_members FOR INSERT TO authenticated
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin']));
CREATE POLICY members_update ON public.tenant_members FOR UPDATE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin']));
CREATE POLICY members_delete ON public.tenant_members FOR DELETE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']));

-- audit_logs: lectura solo para admin; inserción propia de un miembro; sin UPDATE ni DELETE.
CREATE POLICY audit_select ON public.audit_logs FOR SELECT TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']));
CREATE POLICY audit_insert ON public.audit_logs FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_member(tenant_id) AND actor_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Privilegios: nada para anon; lo mínimo para authenticated.
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.profiles, public.tenants, public.tenant_members, public.audit_logs FROM PUBLIC, anon;
GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, UPDATE ON public.tenants TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.tenant_members TO authenticated;
GRANT SELECT, INSERT ON public.audit_logs TO authenticated;

REVOKE ALL ON FUNCTION public.create_tenant(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_tenant(text, text) TO authenticated;

-- ===== 20261213000002_externals_and_invitations.sql =====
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

-- ===== 20261213000003_documents_compliance.sql =====
-- QSS Communication · Fase 2: documentos con vencimiento, requisitos, revisión, cumplimiento y alertas.

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------
-- Catálogo de documentos que pide cada empresa cliente (seguro, IMSS, certificación, etc.).
CREATE TABLE public.document_types (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  description     text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  scope           text NOT NULL CHECK (scope IN ('company', 'person')),
  requires_expiry boolean NOT NULL DEFAULT true,
  required        boolean NOT NULL DEFAULT true,
  -- Tipos de empresa externa a los que aplica; vacío = todos.
  applies_to      text[] NOT NULL DEFAULT '{}' CHECK (applies_to <@ ARRAY['supplier', 'contractor', 'technician', 'mechanic']),
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name)
);

-- Cada carga es una fila nueva: se conserva el historial. Vigente = la última aprobada.
CREATE TABLE public.external_documents (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  member_id            uuid REFERENCES public.external_members(id) ON DELETE CASCADE,
  document_type_id     uuid NOT NULL REFERENCES public.document_types(id) ON DELETE RESTRICT,
  file_path            text NOT NULL UNIQUE,
  file_name            text NOT NULL,
  mime_type            text NOT NULL,
  size_bytes           bigint NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  issued_on            date,
  expires_on           date,
  status               text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note          text NOT NULL DEFAULT '',
  reviewed_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at          timestamptz,
  uploaded_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_external_documents_slot ON public.external_documents(external_company_id, document_type_id, member_id, created_at DESC);
CREATE INDEX idx_external_documents_tenant_status ON public.external_documents(tenant_id, status);

-- Avisos de vencimiento generados por el cron diario (la Fase 3 los envía por correo).
CREATE TABLE public.document_alerts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  document_id          uuid NOT NULL REFERENCES public.external_documents(id) ON DELETE CASCADE,
  kind                 text NOT NULL CHECK (kind IN ('d30', 'd15', 'd7', 'expired')),
  notified_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, kind)
);
CREATE INDEX idx_document_alerts_tenant ON public.document_alerts(tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Almacenamiento (bucket privado, solo PDF / JPG / PNG hasta 10 MB)
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('documents', 'documents', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png'];

-- ¿Puede quien llama SUBIR a esta ruta? Formato obligatorio: <tenant>/<empresa externa>/<archivo>.
CREATE FUNCTION public.can_upload_document_path(p_name text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_parts   text[] := string_to_array(p_name, '/');
  v_tenant  uuid;
  v_company uuid;
BEGIN
  IF array_length(v_parts, 1) IS DISTINCT FROM 3
     OR v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[3] !~ '^[A-Za-z0-9._-]{1,200}$' THEN
    RETURN false;
  END IF;
  v_tenant := v_parts[1]::uuid;
  v_company := v_parts[2]::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = v_company AND tenant_id = v_tenant AND status = 'active') THEN
    RETURN false;
  END IF;
  RETURN public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator'])
      OR public.external_role(v_company) IN ('ext_admin', 'ext_technician');
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS de las tablas
-- ---------------------------------------------------------------------------
ALTER TABLE public.document_types      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.external_documents  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_alerts     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_types      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.external_documents  FORCE ROW LEVEL SECURITY;
ALTER TABLE public.document_alerts     FORCE ROW LEVEL SECURITY;

CREATE POLICY doc_types_select ON public.document_types FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id) OR public.is_external_of_tenant(tenant_id));
CREATE POLICY doc_types_insert ON public.document_types FOR INSERT TO authenticated
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']));
CREATE POLICY doc_types_update ON public.document_types FOR UPDATE TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator']));

-- Personal: todo. Responsable externo: todo de su empresa. Técnico o lector: lo de la empresa y lo suyo.
CREATE POLICY ext_docs_select ON public.external_documents FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    OR public.external_role(external_company_id) = 'ext_admin'
    OR (
      public.external_role(external_company_id) IS NOT NULL
      AND (member_id IS NULL OR member_id IN (SELECT id FROM public.external_members WHERE user_id = auth.uid()))
    )
  );

CREATE POLICY doc_alerts_select ON public.document_alerts FOR SELECT TO authenticated
  USING (
    public.has_tenant_role(tenant_id, ARRAY['admin', 'coordinator'])
    OR public.external_role(external_company_id) = 'ext_admin'
  );

-- Storage: subir solo a la ruta de su propia empresa; leer solo archivos cuyo documento pueda ver.
CREATE POLICY documents_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'documents' AND public.can_upload_document_path(name));
-- Quien sube un archivo lo ve (hace falta para subir y para limpiar si falla el registro); el resto,
-- solo si puede ver el documento al que pertenece.
CREATE POLICY documents_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'documents'
    AND (
      owner_id = auth.uid()::text
      OR EXISTS (SELECT 1 FROM public.external_documents d WHERE d.file_path = storage.objects.name)
    )
  );
-- Borrar solo archivos huérfanos propios (por ejemplo, si falló el registro del documento).
CREATE POLICY documents_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'documents' AND owner_id = auth.uid()::text
    AND NOT EXISTS (SELECT 1 FROM public.external_documents d WHERE d.file_path = storage.objects.name)
  );

-- ---------------------------------------------------------------------------
-- Funciones de escritura
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.submit_document(
  p_company uuid, p_member uuid, p_type uuid, p_path text, p_file_name text,
  p_mime text, p_size bigint, p_issued_on date, p_expires_on date
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user     uuid := auth.uid();
  v_tenant   uuid;
  v_type     public.document_types%ROWTYPE;
  v_staff    boolean;
  v_ext_role text;
  v_my_member uuid;
  v_status   text;
  v_id       uuid;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000';
  END IF;
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company AND status = 'active';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO v_type FROM public.document_types WHERE id = p_type AND tenant_id = v_tenant AND active;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tipo de documento inválido' USING ERRCODE = '22023';
  END IF;

  IF v_type.scope = 'company' THEN
    IF p_member IS NOT NULL THEN
      RAISE EXCEPTION 'Este documento es de la empresa, no de una persona' USING ERRCODE = '22023';
    END IF;
  ELSE
    IF p_member IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.external_members
      WHERE id = p_member AND external_company_id = p_company AND status = 'active'
    ) THEN
      RAISE EXCEPTION 'Indica a la persona dueña del documento' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_staff := public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']);
  IF NOT v_staff THEN
    v_ext_role := public.external_role(p_company);
    SELECT id INTO v_my_member FROM public.external_members
      WHERE external_company_id = p_company AND user_id = v_user AND status = 'active';
    IF v_ext_role IS NULL
       OR (v_ext_role = 'ext_viewer')
       OR (v_type.scope = 'company' AND v_ext_role <> 'ext_admin')
       OR (v_type.scope = 'person' AND v_ext_role <> 'ext_admin' AND p_member IS DISTINCT FROM v_my_member) THEN
      RAISE EXCEPTION 'No tienes permiso para subir este documento' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_path !~ ('^' || v_tenant::text || '/' || p_company::text || '/[A-Za-z0-9._-]{1,200}$') THEN
    RAISE EXCEPTION 'Ruta de archivo inválida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'documents' AND name = p_path) THEN
    RAISE EXCEPTION 'El archivo no se subió correctamente' USING ERRCODE = '22023';
  END IF;
  IF p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png') THEN
    RAISE EXCEPTION 'Solo se aceptan PDF, JPG o PNG' USING ERRCODE = '22023';
  END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN
    RAISE EXCEPTION 'El archivo debe pesar hasta 10 MB' USING ERRCODE = '22023';
  END IF;
  IF v_type.requires_expiry AND p_expires_on IS NULL THEN
    RAISE EXCEPTION 'Este documento requiere fecha de vencimiento' USING ERRCODE = '22023';
  END IF;
  IF p_expires_on IS NOT NULL AND p_expires_on < current_date THEN
    RAISE EXCEPTION 'El documento ya está vencido' USING ERRCODE = '22023';
  END IF;
  IF p_issued_on IS NOT NULL AND p_expires_on IS NOT NULL AND p_expires_on <= p_issued_on THEN
    RAISE EXCEPTION 'El vencimiento debe ser posterior a la emisión' USING ERRCODE = '22023';
  END IF;

  -- Lo que sube el personal de la empresa cliente se considera ya revisado por esa persona.
  v_status := CASE WHEN v_staff THEN 'approved' ELSE 'pending' END;
  INSERT INTO public.external_documents (
    tenant_id, external_company_id, member_id, document_type_id, file_path, file_name, mime_type, size_bytes,
    issued_on, expires_on, status, reviewed_by, reviewed_at, uploaded_by
  ) VALUES (
    v_tenant, p_company, p_member, p_type, p_path, left(trim(p_file_name), 200), p_mime, p_size,
    p_issued_on, p_expires_on, v_status,
    CASE WHEN v_staff THEN v_user END, CASE WHEN v_staff THEN now() END, v_user
  ) RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_tenant, v_user, 'document.submitted', 'external_document', v_id::text,
          jsonb_build_object('type', v_type.name, 'company', p_company, 'member', p_member, 'status', v_status));
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.review_document(p_document uuid, p_decision text, p_note text DEFAULT '')
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_doc public.external_documents%ROWTYPE;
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
END;
$$;

-- ---------------------------------------------------------------------------
-- Cumplimiento (SECURITY INVOKER: cada quien ve solo lo que RLS le permite)
-- ---------------------------------------------------------------------------
-- Una fila por cada documento OBLIGATORIO que debe existir: por empresa externa o por persona.
-- Estados: missing, pending, rejected, valid, expiring (vence en ≤30 días), expired.
CREATE FUNCTION public.compliance_items(p_tenant uuid)
RETURNS TABLE (
  company_id uuid, member_id uuid, type_id uuid, type_name text, scope text,
  state text, document_id uuid, expires_on date, review_note text
)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  WITH slots AS (
    SELECT c.id AS company_id, NULL::uuid AS member_id, t.id AS type_id, t.name AS type_name, t.scope
    FROM public.external_companies c
    JOIN public.document_types t ON t.tenant_id = c.tenant_id AND t.active AND t.required AND t.scope = 'company'
      AND (cardinality(t.applies_to) = 0 OR c.kind = ANY (t.applies_to))
    WHERE c.tenant_id = p_tenant AND c.status = 'active'
    UNION ALL
    SELECT c.id, m.id, t.id, t.name, t.scope
    FROM public.external_companies c
    JOIN public.external_members m ON m.external_company_id = c.id AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
    JOIN public.document_types t ON t.tenant_id = c.tenant_id AND t.active AND t.required AND t.scope = 'person'
      AND (cardinality(t.applies_to) = 0 OR c.kind = ANY (t.applies_to))
    WHERE c.tenant_id = p_tenant AND c.status = 'active'
  )
  SELECT s.company_id, s.member_id, s.type_id, s.type_name, s.scope,
    CASE
      WHEN a.id IS NOT NULL THEN
        CASE WHEN a.expires_on IS NULL THEN 'valid'
             WHEN a.expires_on < current_date THEN 'expired'
             WHEN a.expires_on <= current_date + 30 THEN 'expiring'
             ELSE 'valid' END
      WHEN l.status = 'pending' THEN 'pending'
      WHEN l.status = 'rejected' THEN 'rejected'
      ELSE 'missing'
    END,
    COALESCE(a.id, l.id), a.expires_on, COALESCE(l.review_note, '')
  FROM slots s
  LEFT JOIN LATERAL (
    SELECT d.id, d.expires_on FROM public.external_documents d
    WHERE d.external_company_id = s.company_id AND d.document_type_id = s.type_id
      AND d.member_id IS NOT DISTINCT FROM s.member_id AND d.status = 'approved'
    ORDER BY d.created_at DESC LIMIT 1
  ) a ON true
  LEFT JOIN LATERAL (
    SELECT d.id, d.status, d.review_note FROM public.external_documents d
    WHERE d.external_company_id = s.company_id AND d.document_type_id = s.type_id
      AND d.member_id IS NOT DISTINCT FROM s.member_id
    ORDER BY d.created_at DESC LIMIT 1
  ) l ON true;
$$;

-- Resumen por empresa externa. `compliant` = todo lo obligatorio está vigente (o por vencer).
CREATE FUNCTION public.compliance_summary(p_tenant uuid)
RETURNS TABLE (company_id uuid, total int, ok int, expiring int, expired int, missing int, pending int, rejected int, compliant boolean)
LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
  SELECT c.id,
    count(i.state)::int,
    count(*) FILTER (WHERE i.state IN ('valid', 'expiring'))::int,
    count(*) FILTER (WHERE i.state = 'expiring')::int,
    count(*) FILTER (WHERE i.state = 'expired')::int,
    count(*) FILTER (WHERE i.state = 'missing')::int,
    count(*) FILTER (WHERE i.state = 'pending')::int,
    count(*) FILTER (WHERE i.state = 'rejected')::int,
    COALESCE(bool_and(i.state IN ('valid', 'expiring')), true)
  FROM public.external_companies c
  LEFT JOIN public.compliance_items(p_tenant) i ON i.company_id = c.id
  WHERE c.tenant_id = p_tenant
  GROUP BY c.id;
$$;

-- Genera avisos de vencimiento (idempotente). Solo para el cron con la clave de servicio.
CREATE FUNCTION public.generate_document_alerts()
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_count int;
BEGIN
  WITH current_docs AS (
    SELECT DISTINCT ON (d.external_company_id, d.document_type_id, d.member_id)
           d.id, d.tenant_id, d.external_company_id, d.expires_on
    FROM public.external_documents d
    WHERE d.status = 'approved'
    ORDER BY d.external_company_id, d.document_type_id, d.member_id, d.created_at DESC
  ), due AS (
    SELECT id, tenant_id, external_company_id,
      CASE WHEN expires_on < current_date THEN 'expired'
           WHEN expires_on <= current_date + 7 THEN 'd7'
           WHEN expires_on <= current_date + 15 THEN 'd15'
           WHEN expires_on <= current_date + 30 THEN 'd30' END AS kind
    FROM current_docs WHERE expires_on IS NOT NULL
  ), ins AS (
    INSERT INTO public.document_alerts (tenant_id, external_company_id, document_id, kind)
    SELECT tenant_id, external_company_id, id, kind FROM due WHERE kind IS NOT NULL
    ON CONFLICT (document_id, kind) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM ins;
  RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- Privilegios
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.document_types, public.external_documents, public.document_alerts FROM PUBLIC, anon;
GRANT SELECT, INSERT ON public.document_types TO authenticated;
GRANT UPDATE (name, description, requires_expiry, required, applies_to, active) ON public.document_types TO authenticated;
GRANT SELECT ON public.external_documents, public.document_alerts TO authenticated;

REVOKE ALL ON FUNCTION public.can_upload_document_path(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_upload_document_path(text) TO authenticated;
REVOKE ALL ON FUNCTION
  public.submit_document(uuid, uuid, uuid, text, text, text, bigint, date, date),
  public.review_document(uuid, text, text),
  public.compliance_items(uuid),
  public.compliance_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.submit_document(uuid, uuid, uuid, text, text, text, bigint, date, date),
  public.review_document(uuid, text, text),
  public.compliance_items(uuid),
  public.compliance_summary(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.generate_document_alerts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_document_alerts() TO service_role;

-- ===== 20261213000004_communication.sql =====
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

-- ===== 20261213000005_billing.sql =====
-- QSS Communication · Fase 4: planes, suscripciones, límites y consola del operador.
-- El cobro lo hace Stripe; aquí vive el estado de la suscripción y se hacen cumplir los límites en la base de datos.

-- ---------------------------------------------------------------------------
-- Planes (los límites son datos, no código; el precio vive en Stripe)
-- ---------------------------------------------------------------------------
CREATE TABLE public.plans (
  code            text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,30}$'),
  name            text NOT NULL,
  max_externals   int  NOT NULL CHECK (max_externals > 0),
  sort_order      int  NOT NULL DEFAULT 0,
  purchasable     boolean NOT NULL DEFAULT true,
  stripe_price_id text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- Límites provisionales: "externos activos" = personas externas con acceso activo. Ajustar con el operador.
INSERT INTO public.plans (code, name, max_externals, sort_order, purchasable) VALUES
  ('trial',   'Prueba',  25,  0, false),
  ('starter', 'Starter', 25,  1, true),
  ('growth',  'Growth',  100, 2, true),
  ('scale',   'Scale',   500, 3, true);

CREATE TABLE public.subscriptions (
  tenant_id              uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  plan_code              text NOT NULL REFERENCES public.plans(code) DEFAULT 'trial',
  status                 text NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'canceled', 'suspended')),
  trial_ends_at          timestamptz,
  current_period_end     timestamptz,
  grace_ends_at          timestamptz,
  cancel_at_period_end   boolean NOT NULL DEFAULT false,
  stripe_customer_id     text UNIQUE,
  stripe_subscription_id text UNIQUE,
  last_event_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_subscriptions_touch BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

-- Registro de eventos de Stripe ya procesados (idempotencia). Solo lo toca el servidor.
CREATE TABLE public.stripe_events (
  id          text PRIMARY KEY,
  type        text NOT NULL,
  outcome     text,
  received_at timestamptz NOT NULL DEFAULT now()
);

-- Operadores del producto (tú). Se dan de alta solo por SQL con clave de servicio; ningún cliente puede leer ni escribir esta tabla.
CREATE TABLE public.platform_operators (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------------
-- Estado de la suscripción de cada empresa
-- ---------------------------------------------------------------------------
-- Toda empresa nueva nace con 14 días de prueba.
CREATE FUNCTION public.start_trial()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.subscriptions (tenant_id, plan_code, status, trial_ends_at)
  VALUES (NEW.id, 'trial', 'trialing', now() + interval '14 days')
  ON CONFLICT (tenant_id) DO NOTHING;
  RETURN NEW;
END;
$$;

-- Empresas que ya existían antes de esta migración.
INSERT INTO public.subscriptions (tenant_id, plan_code, status, trial_ends_at)
SELECT id, 'trial', 'trialing', now() + interval '14 days' FROM public.tenants
ON CONFLICT (tenant_id) DO NOTHING;

CREATE TRIGGER trg_tenants_start_trial AFTER INSERT ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.start_trial();

-- 'full' = se puede crear y cambiar datos. 'restricted' = solo consultar (no se crean datos nuevos).
CREATE FUNCTION public.tenant_access(p_tenant uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((
    SELECT CASE
      WHEN s.status = 'active' THEN 'full'
      WHEN s.status = 'trialing' AND s.trial_ends_at > now() THEN 'full'
      WHEN s.status = 'past_due' AND s.grace_ends_at > now() THEN 'full'
      WHEN s.status = 'canceled' AND s.current_period_end > now() THEN 'full'
      ELSE 'restricted' END
    FROM public.subscriptions s WHERE s.tenant_id = p_tenant
  ), 'restricted');
$$;

CREATE FUNCTION public.external_seats_used(p_tenant uuid)
RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM public.external_members m
  JOIN public.external_companies c ON c.id = m.external_company_id
  WHERE m.tenant_id = p_tenant AND m.status = 'active';
$$;

CREATE FUNCTION public.external_seats_max(p_tenant uuid)
RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE((SELECT p.max_externals FROM public.subscriptions s JOIN public.plans p ON p.code = s.plan_code WHERE s.tenant_id = p_tenant), 0);
$$;

-- Bloquea crear datos nuevos cuando la suscripción no está al corriente.
CREATE FUNCTION public.enforce_tenant_writable()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF public.tenant_access(NEW.tenant_id) <> 'full' THEN
    RAISE EXCEPTION 'La suscripción no está activa: no se pueden crear datos nuevos. Renueva tu plan para continuar.' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

-- Límite de externos activos del plan.
CREATE FUNCTION public.enforce_external_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_used    int;
  v_pending int := 0;
  v_max     int := public.external_seats_max(NEW.tenant_id);
BEGIN
  IF TG_TABLE_NAME = 'invitations' THEN
    -- Las invitaciones pendientes ya reservan un lugar.
    SELECT count(*)::int INTO v_pending FROM public.invitations
    WHERE tenant_id = NEW.tenant_id AND kind = 'external' AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now();
  END IF;
  v_used := public.external_seats_used(NEW.tenant_id);
  IF v_used + v_pending + 1 > v_max THEN
    RAISE EXCEPTION 'Llegaste al límite de tu plan (% externos activos). Cambia de plan para agregar más.', v_max USING ERRCODE = '53400';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_writable_external_companies BEFORE INSERT ON public.external_companies FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_external_members   BEFORE INSERT ON public.external_members   FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_invitations        BEFORE INSERT ON public.invitations        FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_documents          BEFORE INSERT ON public.external_documents FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_document_types     BEFORE INSERT ON public.document_types     FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_threads            BEFORE INSERT ON public.threads            FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_messages           BEFORE INSERT ON public.messages           FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_announcements      BEFORE INSERT ON public.announcements      FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

CREATE TRIGGER trg_limit_external_members BEFORE INSERT ON public.external_members
  FOR EACH ROW EXECUTE FUNCTION public.enforce_external_limit();
CREATE TRIGGER trg_limit_external_reactivate BEFORE UPDATE OF status ON public.external_members
  FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status <> 'active') EXECUTE FUNCTION public.enforce_external_limit();
CREATE TRIGGER trg_limit_external_invitations BEFORE INSERT ON public.invitations
  FOR EACH ROW WHEN (NEW.kind = 'external') EXECUTE FUNCTION public.enforce_external_limit();

-- Refleja el estado de la suscripción en tenants.status (informativo).
CREATE FUNCTION public.mirror_tenant_status()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.tenants SET status = CASE NEW.status
    WHEN 'trialing' THEN 'trial' WHEN 'active' THEN 'active' WHEN 'past_due' THEN 'past_due'
    WHEN 'canceled' THEN 'cancelled' ELSE 'suspended' END
  WHERE id = NEW.tenant_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_subscriptions_mirror AFTER INSERT OR UPDATE OF status ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.mirror_tenant_status();

-- Resumen para la pantalla «Plan y facturación» (lo ve todo el personal de la empresa).
CREATE FUNCTION public.billing_overview(p_tenant uuid)
RETURNS TABLE (
  plan_code text, plan_name text, status text, access text, trial_ends_at timestamptz,
  current_period_end timestamptz, grace_ends_at timestamptz, cancel_at_period_end boolean,
  max_externals int, used_externals int, can_manage boolean, has_billing boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.plan_code, p.name, s.status, public.tenant_access(s.tenant_id), s.trial_ends_at,
         s.current_period_end, s.grace_ends_at, s.cancel_at_period_end,
         p.max_externals, public.external_seats_used(s.tenant_id),
         public.has_tenant_role(s.tenant_id, ARRAY['admin']), s.stripe_customer_id IS NOT NULL
  FROM public.subscriptions s JOIN public.plans p ON p.code = s.plan_code
  WHERE s.tenant_id = p_tenant AND public.is_tenant_member(p_tenant);
$$;

-- ---------------------------------------------------------------------------
-- Eventos de Stripe (solo service_role). Idempotente y tolerante a eventos fuera de orden.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.apply_billing_event(
  p_event_id text, p_type text, p_created timestamptz,
  p_tenant uuid, p_customer text, p_subscription text, p_patch jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_rows   int;
  v_tenant uuid := p_tenant;
  v_sub    public.subscriptions%ROWTYPE;
  v_status text;
  v_plan   text;
  v_outcome text;
BEGIN
  INSERT INTO public.stripe_events (id, type) VALUES (p_event_id, p_type) ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN 'duplicate';
  END IF;

  IF v_tenant IS NULL AND p_subscription IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_subscription_id = p_subscription;
  END IF;
  IF v_tenant IS NULL AND p_customer IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_customer_id = p_customer;
  END IF;
  SELECT * INTO v_sub FROM public.subscriptions WHERE tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.stripe_events SET outcome = 'unknown_tenant' WHERE id = p_event_id;
    RETURN 'unknown_tenant';
  END IF;

  -- Una empresa no puede quedar enlazada a la suscripción o cliente de Stripe de otra. Solo se acepta una
  -- suscripción distinta si la anterior ya estaba cancelada (por ejemplo, al volver a contratar).
  IF (v_sub.stripe_subscription_id IS NOT NULL AND p_subscription IS NOT NULL AND v_sub.stripe_subscription_id <> p_subscription
      AND v_sub.status <> 'canceled')
     OR (p_customer IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_customer_id = p_customer AND o.tenant_id <> v_tenant))
     OR (p_subscription IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_subscription_id = p_subscription AND o.tenant_id <> v_tenant))
     OR (v_sub.stripe_customer_id IS NOT NULL AND p_customer IS NOT NULL AND v_sub.stripe_customer_id <> p_customer) THEN
    UPDATE public.stripe_events SET outcome = 'mismatch' WHERE id = p_event_id;
    RETURN 'mismatch';
  END IF;

  IF v_sub.last_event_at IS NOT NULL AND p_created < v_sub.last_event_at THEN
    UPDATE public.stripe_events SET outcome = 'stale' WHERE id = p_event_id;
    RETURN 'stale';
  END IF;

  v_status := p_patch ->> 'status';
  v_plan := p_patch ->> 'plan_code';
  IF (v_status IS NOT NULL AND v_status NOT IN ('trialing', 'active', 'past_due', 'canceled', 'suspended'))
     OR (v_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = v_plan)) THEN
    UPDATE public.stripe_events SET outcome = 'invalid' WHERE id = p_event_id;
    RETURN 'invalid';
  END IF;
  -- Un operador puede suspender a mano: un evento de pago no levanta esa suspensión.
  IF v_sub.status = 'suspended' AND v_status IS NOT NULL THEN
    v_status := NULL;
  END IF;

  UPDATE public.subscriptions SET
    plan_code = COALESCE(v_plan, plan_code),
    status = COALESCE(v_status, status),
    current_period_end = CASE WHEN p_patch ? 'current_period_end' THEN (p_patch ->> 'current_period_end')::timestamptz ELSE current_period_end END,
    cancel_at_period_end = CASE WHEN p_patch ? 'cancel_at_period_end' THEN (p_patch ->> 'cancel_at_period_end')::boolean ELSE cancel_at_period_end END,
    grace_ends_at = CASE
      WHEN v_status = 'past_due' AND status <> 'past_due' THEN p_created + make_interval(days => COALESCE((p_patch ->> 'grace_days')::int, 7))
      WHEN v_status IN ('active', 'trialing', 'canceled') THEN NULL
      ELSE grace_ends_at END,
    stripe_customer_id = COALESCE(p_customer, stripe_customer_id),
    stripe_subscription_id = COALESCE(p_subscription, stripe_subscription_id),
    last_event_at = p_created
  WHERE tenant_id = v_tenant;

  v_outcome := 'applied';
  UPDATE public.stripe_events SET outcome = v_outcome WHERE id = p_event_id;
  RETURN v_outcome;
END;
$$;

-- Vincula el cliente de Stripe a la empresa (al crear la sesión de pago).
CREATE FUNCTION public.set_stripe_customer(p_tenant uuid, p_customer text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.subscriptions SET stripe_customer_id = p_customer WHERE tenant_id = p_tenant AND stripe_customer_id IS NULL;
$$;

-- ---------------------------------------------------------------------------
-- Consola del operador
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.is_platform_operator()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_operators WHERE user_id = auth.uid());
$$;

CREATE FUNCTION public.operator_overview()
RETURNS TABLE (
  tenant_id uuid, name text, slug text, created_at timestamptz, plan_code text, status text, access text,
  trial_ends_at timestamptz, current_period_end timestamptz, externals_active int, companies int, staff int
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT t.id, t.name, t.slug, t.created_at, s.plan_code, s.status, public.tenant_access(t.id), s.trial_ends_at, s.current_period_end,
         public.external_seats_used(t.id),
         (SELECT count(*)::int FROM public.external_companies c WHERE c.tenant_id = t.id),
         (SELECT count(*)::int FROM public.tenant_members m WHERE m.tenant_id = t.id)
  FROM public.tenants t JOIN public.subscriptions s ON s.tenant_id = t.id
  ORDER BY t.created_at DESC;
END;
$$;

CREATE FUNCTION public.operator_update_subscription(
  p_tenant uuid, p_plan text, p_status text, p_trial_ends timestamptz, p_note text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  IF char_length(trim(coalesce(p_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Anota el motivo del cambio' USING ERRCODE = '22023';
  END IF;
  IF p_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = p_plan) THEN
    RAISE EXCEPTION 'Plan inexistente' USING ERRCODE = '22023';
  END IF;
  IF p_status IS NOT NULL AND p_status NOT IN ('trialing', 'active', 'past_due', 'canceled', 'suspended') THEN
    RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE public.subscriptions SET
    plan_code = COALESCE(p_plan, plan_code),
    status = COALESCE(p_status, status),
    trial_ends_at = COALESCE(p_trial_ends, trial_ends_at),
    grace_ends_at = CASE WHEN p_status IN ('active', 'trialing', 'canceled', 'suspended') THEN NULL ELSE grace_ends_at END
  WHERE tenant_id = p_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Empresa no encontrada' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, auth.uid(), 'operator.subscription_updated', 'subscription', p_tenant::text,
          jsonb_build_object('plan', p_plan, 'status', p_status, 'trial_ends_at', p_trial_ends, 'note', left(trim(p_note), 300)));
END;
$$;

CREATE FUNCTION public.operator_list_plans()
RETURNS TABLE (code text, name text, max_externals int, purchasable boolean, stripe_price_id text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT p.code, p.name, p.max_externals, p.purchasable, p.stripe_price_id FROM public.plans p ORDER BY p.sort_order;
END;
$$;

CREATE FUNCTION public.operator_update_plan(p_code text, p_max_externals int, p_price_id text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_platform_operator() THEN
    RAISE EXCEPTION 'Solo para operadores' USING ERRCODE = '42501';
  END IF;
  IF p_max_externals IS NOT NULL AND p_max_externals < 1 THEN
    RAISE EXCEPTION 'El límite debe ser al menos 1' USING ERRCODE = '22023';
  END IF;
  IF p_price_id IS NOT NULL AND p_price_id !~ '^price_[A-Za-z0-9]+$' THEN
    RAISE EXCEPTION 'El identificador de precio de Stripe debe empezar con price_' USING ERRCODE = '22023';
  END IF;
  UPDATE public.plans SET max_externals = COALESCE(p_max_externals, max_externals),
    stripe_price_id = CASE WHEN p_price_id IS NULL THEN stripe_price_id ELSE p_price_id END
  WHERE code = p_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plan inexistente' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS y privilegios
-- ---------------------------------------------------------------------------
ALTER TABLE public.plans              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plans              FORCE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_events      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.platform_operators FORCE ROW LEVEL SECURITY;

CREATE POLICY plans_select ON public.plans FOR SELECT TO authenticated USING (true);
CREATE POLICY subscriptions_select ON public.subscriptions FOR SELECT TO authenticated USING (public.is_tenant_member(tenant_id));
-- stripe_events y platform_operators: sin políticas = ningún cliente puede leer ni escribir.

REVOKE ALL ON public.plans, public.subscriptions, public.stripe_events, public.platform_operators FROM PUBLIC, anon, authenticated;
GRANT SELECT (code, name, max_externals, sort_order, purchasable) ON public.plans TO authenticated;
GRANT SELECT (tenant_id, plan_code, status, trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end) ON public.subscriptions TO authenticated;

REVOKE ALL ON FUNCTION public.start_trial(), public.enforce_tenant_writable(), public.enforce_external_limit(),
  public.mirror_tenant_status(), public.tenant_access(uuid), public.external_seats_used(uuid), public.external_seats_max(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.billing_overview(uuid), public.is_platform_operator(), public.operator_overview(),
  public.operator_update_subscription(uuid, text, text, timestamptz, text), public.operator_list_plans(),
  public.operator_update_plan(text, int, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.billing_overview(uuid), public.is_platform_operator(), public.operator_overview(),
  public.operator_update_subscription(uuid, text, text, timestamptz, text), public.operator_list_plans(),
  public.operator_update_plan(text, int, text) TO authenticated;
REVOKE ALL ON FUNCTION public.apply_billing_event(text, text, timestamptz, uuid, text, text, jsonb),
  public.set_stripe_customer(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_billing_event(text, text, timestamptz, uuid, text, text, jsonb),
  public.set_stripe_customer(uuid, text) TO service_role;

-- ===== 20261213000006_field_work.sql =====
-- QSS Communication · Fase 5: trabajo en campo (solicitudes, check-in/out, evidencias, reporte firmado, revisión).
-- Todas las escrituras pasan por funciones; las tablas solo se pueden leer.

ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('message', 'announcement', 'document_review', 'document_alert', 'work'));
ALTER TABLE public.notifications DROP CONSTRAINT notifications_target_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_target_check
  CHECK (target IN ('messages', 'announcements', 'documents', 'work'));

-- ---------------------------------------------------------------------------
-- Tablas
-- ---------------------------------------------------------------------------
CREATE TABLE public.work_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  title               text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description         text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  location            text NOT NULL DEFAULT '' CHECK (char_length(location) <= 200),
  priority            text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  due_on              date,
  checklist           jsonb NOT NULL DEFAULT '[]'::jsonb,
  requires_evidence   boolean NOT NULL DEFAULT true,
  external_ref        text CHECK (external_ref IS NULL OR char_length(external_ref) <= 100),
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'in_progress', 'submitted', 'rework', 'completed', 'canceled')),
  assigned_member_id  uuid REFERENCES public.external_members(id) ON DELETE SET NULL,
  assigned_at         timestamptz,
  check_in_at         timestamptz,
  check_out_at        timestamptz,
  completed_at        timestamptz,
  created_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_requests_tenant ON public.work_requests(tenant_id, status, created_at DESC);
CREATE INDEX idx_work_requests_company ON public.work_requests(external_company_id, status);
CREATE INDEX idx_work_requests_member ON public.work_requests(assigned_member_id);

CREATE TABLE public.work_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  actor_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  lat         double precision CHECK (lat BETWEEN -90 AND 90),
  lng         double precision CHECK (lng BETWEEN -180 AND 180),
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_events_request ON public.work_events(request_id, created_at);

CREATE TABLE public.work_evidence (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id  uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  file_path   text NOT NULL UNIQUE,
  file_name   text NOT NULL,
  mime_type   text NOT NULL,
  size_bytes  int NOT NULL,
  caption     text NOT NULL DEFAULT '' CHECK (char_length(caption) <= 300),
  uploaded_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_evidence_request ON public.work_evidence(request_id);

CREATE TABLE public.work_reports (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id    uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  attempt       int NOT NULL,
  summary       text NOT NULL CHECK (char_length(summary) BETWEEN 10 AND 4000),
  checklist     jsonb NOT NULL DEFAULT '[]'::jsonb,
  signer_name   text NOT NULL CHECK (char_length(signer_name) BETWEEN 2 AND 120),
  signature_png text NOT NULL,
  submitted_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  submitted_at  timestamptz NOT NULL DEFAULT now(),
  decision      text CHECK (decision IN ('approved', 'rejected')),
  review_note   text NOT NULL DEFAULT '',
  reviewed_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at   timestamptz,
  UNIQUE (request_id, attempt)
);

-- Un técnico solo hace trabajo nuevo si cumple: cuenta como "Apto" la empresa externa y la persona.
CREATE FUNCTION public.member_is_apt(p_tenant uuid, p_company uuid, p_member uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.compliance_items(p_tenant) i
    WHERE i.company_id = p_company AND (i.member_id IS NULL OR i.member_id = p_member)
      AND i.state NOT IN ('valid', 'expiring')
  );
$$;

CREATE FUNCTION public.can_upload_evidence_path(p_name text)
RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_parts text[] := string_to_array(p_name, '/');
  v_tenant uuid;
  v_company uuid;
BEGIN
  IF array_length(v_parts, 1) IS DISTINCT FROM 3
     OR v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[2] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[3] !~ '^[A-Za-z0-9._-]{1,200}$' THEN
    RETURN false;
  END IF;
  v_tenant := v_parts[1]::uuid;
  v_company := v_parts[2]::uuid;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = v_company AND tenant_id = v_tenant AND status = 'active') THEN
    RETURN false;
  END IF;
  RETURN public.external_role(v_company) IN ('ext_admin', 'ext_technician');
END;
$$;

-- ---------------------------------------------------------------------------
-- Almacenamiento de evidencias (privado, JPG / PNG / PDF hasta 10 MB)
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('evidence', 'evidence', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png'];

CREATE POLICY evidence_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'evidence' AND public.can_upload_evidence_path(name));
CREATE POLICY evidence_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'evidence'
    AND (owner_id = auth.uid()::text OR EXISTS (SELECT 1 FROM public.work_evidence e WHERE e.file_path = storage.objects.name))
  );
CREATE POLICY evidence_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'evidence' AND owner_id = auth.uid()::text
    AND NOT EXISTS (SELECT 1 FROM public.work_evidence e WHERE e.file_path = storage.objects.name)
  );

-- ---------------------------------------------------------------------------
-- RLS (solo lectura desde el cliente)
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_events   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_reports  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_events   FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_evidence FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_reports  FORCE ROW LEVEL SECURITY;

-- Personal: todo. Responsable y lector externos: lo de su empresa. Técnico: solo lo que tiene asignado.
CREATE POLICY work_requests_select ON public.work_requests FOR SELECT TO authenticated
  USING (
    public.is_tenant_member(tenant_id)
    OR public.external_role(external_company_id) IN ('ext_admin', 'ext_viewer')
    OR (public.external_role(external_company_id) = 'ext_technician'
        AND assigned_member_id IN (SELECT id FROM public.external_members WHERE user_id = auth.uid()))
  );
CREATE POLICY work_events_select ON public.work_events FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));
CREATE POLICY work_evidence_select ON public.work_evidence FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));
CREATE POLICY work_reports_select ON public.work_reports FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));

CREATE TRIGGER trg_writable_work_requests BEFORE INSERT ON public.work_requests
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

-- ---------------------------------------------------------------------------
-- Funciones
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.work_log(p_request uuid, p_tenant uuid, p_kind text, p_lat double precision, p_lng double precision, p_note text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, lat, lng, note)
  VALUES (p_request, p_tenant, p_kind, auth.uid(), p_lat, p_lng, left(coalesce(p_note, ''), 500));
$$;

CREATE FUNCTION public.work_notify_staff(p_tenant uuid, p_title text, p_body text, p_request uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN SELECT user_id FROM public.tenant_members WHERE tenant_id = p_tenant AND role IN ('admin', 'coordinator') AND user_id <> COALESCE(auth.uid(), '00000000-0000-0000-0000-000000000000') LOOP
    PERFORM public.notify(p_tenant, r.user_id, 'work', p_title, p_body, 'work', p_request);
  END LOOP;
END;
$$;

CREATE FUNCTION public.create_work_request(
  p_company uuid, p_title text, p_description text, p_location text, p_priority text,
  p_due_on date, p_checklist text[], p_ref text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
  v_id uuid;
  v_items jsonb;
  r record;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para crear solicitudes' USING ERRCODE = '42501';
  END IF;
  IF p_priority NOT IN ('low', 'normal', 'high', 'urgent') THEN RAISE EXCEPTION 'Prioridad inválida' USING ERRCODE = '22023'; END IF;
  IF cardinality(coalesce(p_checklist, ARRAY[]::text[])) > 20 THEN RAISE EXCEPTION 'Máximo 20 puntos de revisión' USING ERRCODE = '22023'; END IF;
  SELECT coalesce(jsonb_agg(left(trim(x), 200)), '[]'::jsonb) INTO v_items
  FROM unnest(coalesce(p_checklist, ARRAY[]::text[])) x WHERE char_length(trim(x)) > 0;

  INSERT INTO public.work_requests (tenant_id, external_company_id, title, description, location, priority, due_on, checklist, external_ref, created_by)
  VALUES (v_tenant, p_company, trim(p_title), trim(coalesce(p_description, '')), trim(coalesce(p_location, '')), p_priority, p_due_on, v_items, nullif(trim(coalesce(p_ref, '')), ''), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.work_log(v_id, v_tenant, 'created', NULL, NULL, '');
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_tenant, auth.uid(), 'work.created', 'work_request', v_id::text, jsonb_build_object('company', p_company, 'title', trim(p_title)));
  FOR r IN SELECT user_id FROM public.external_members WHERE external_company_id = p_company AND role = 'ext_admin' AND status = 'active' LOOP
    PERFORM public.notify(v_tenant, r.user_id, 'work', 'Nueva solicitud: ' || trim(p_title), 'Asigna a un técnico.', 'work', v_id);
  END LOOP;
  RETURN v_id;
END;
$$;

-- Personas a las que se puede asignar, con su estado "Apto".
CREATE FUNCTION public.work_assignees(p_company uuid)
RETURNS TABLE (member_id uuid, name text, role text, apt boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company;
  IF v_tenant IS NULL OR NOT (public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) OR COALESCE(public.external_role(p_company) = 'ext_admin', false)) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT m.id, COALESCE(NULLIF(p.full_name, ''), p.email), m.role, public.member_is_apt(v_tenant, p_company, m.id)
    FROM public.external_members m JOIN public.profiles p ON p.id = m.user_id
    WHERE m.external_company_id = p_company AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
    ORDER BY 2;
END;
$$;

CREATE FUNCTION public.assign_work_request(p_request uuid, p_member uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  m public.external_members;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT (public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) OR COALESCE(public.external_role(w.external_company_id) = 'ext_admin', false)) THEN
    RAISE EXCEPTION 'No tienes permiso para asignar' USING ERRCODE = '42501';
  END IF;
  IF w.status NOT IN ('open', 'assigned') THEN RAISE EXCEPTION 'La solicitud ya no se puede reasignar' USING ERRCODE = '55000'; END IF;
  SELECT * INTO m FROM public.external_members WHERE id = p_member AND external_company_id = w.external_company_id AND status = 'active' AND role IN ('ext_admin', 'ext_technician');
  IF NOT FOUND THEN RAISE EXCEPTION 'Persona no disponible para asignar' USING ERRCODE = '22023'; END IF;
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, m.id) THEN
    RAISE EXCEPTION 'No se puede asignar: faltan documentos vigentes (no es Apto)' USING ERRCODE = '55000';
  END IF;
  UPDATE public.work_requests SET status = 'assigned', assigned_member_id = m.id, assigned_at = now(), updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'assigned', NULL, NULL, m.id::text);
  PERFORM public.notify(w.tenant_id, m.user_id, 'work', 'Trabajo asignado: ' || w.title, w.location, 'work', w.id);
END;
$$;

-- Devuelve la solicitud asignada a quien llama, bloqueada; falla si no corresponde.
CREATE FUNCTION public.work_for_assignee(p_request uuid)
RETURNS public.work_requests
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM public.external_members m JOIN public.external_companies c ON c.id = m.external_company_id
    WHERE m.id = w.assigned_member_id AND m.user_id = auth.uid() AND m.status = 'active' AND c.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002';
  END IF;
  RETURN w;
END;
$$;

CREATE FUNCTION public.work_check_geo(p_lat double precision, p_lng double precision)
RETURNS void LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  IF (p_lat IS NULL) <> (p_lng IS NULL) OR p_lat NOT BETWEEN -90 AND 90 OR p_lng NOT BETWEEN -180 AND 180 THEN
    RAISE EXCEPTION 'Ubicación inválida' USING ERRCODE = '22023';
  END IF;
END;
$$;

CREATE FUNCTION public.work_check_in(p_request uuid, p_lat double precision, p_lng double precision)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.status <> 'assigned' THEN RAISE EXCEPTION 'No puedes registrar entrada en este estado' USING ERRCODE = '55000'; END IF;
  -- Los documentos pudieron vencer desde que se asignó.
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, w.assigned_member_id) THEN
    RAISE EXCEPTION 'No puedes iniciar: tienes documentos vencidos o faltantes (no eres Apto)' USING ERRCODE = '55000';
  END IF;
  UPDATE public.work_requests SET status = 'in_progress', check_in_at = now(), updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_in', p_lat, p_lng, '');
END;
$$;

CREATE FUNCTION public.work_check_out(p_request uuid, p_lat double precision, p_lng double precision)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.status <> 'in_progress' OR w.check_out_at IS NOT NULL THEN RAISE EXCEPTION 'No puedes registrar salida en este estado' USING ERRCODE = '55000'; END IF;
  UPDATE public.work_requests SET check_out_at = now(), updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_out', p_lat, p_lng, '');
END;
$$;

CREATE FUNCTION public.work_add_evidence(p_request uuid, p_path text, p_name text, p_mime text, p_size int, p_caption text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_id uuid;
BEGIN
  w := public.work_for_assignee(p_request);
  IF w.status NOT IN ('in_progress', 'rework') THEN RAISE EXCEPTION 'Ya no se pueden agregar evidencias' USING ERRCODE = '55000'; END IF;
  IF p_path !~ ('^' || w.tenant_id::text || '/' || w.external_company_id::text || '/[A-Za-z0-9._-]{1,200}$') THEN
    RAISE EXCEPTION 'Ruta de archivo inválida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'evidence' AND name = p_path) THEN
    RAISE EXCEPTION 'El archivo no se subió correctamente' USING ERRCODE = '22023';
  END IF;
  IF p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png') THEN RAISE EXCEPTION 'Solo se aceptan PDF, JPG o PNG' USING ERRCODE = '22023'; END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN RAISE EXCEPTION 'El archivo debe pesar hasta 10 MB' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.work_evidence WHERE request_id = w.id) >= 30 THEN RAISE EXCEPTION 'Máximo 30 evidencias por trabajo' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.work_evidence (request_id, tenant_id, file_path, file_name, mime_type, size_bytes, caption, uploaded_by)
  VALUES (w.id, w.tenant_id, p_path, left(trim(p_name), 200), p_mime, p_size, left(trim(coalesce(p_caption, '')), 300), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.work_log(w.id, w.tenant_id, 'evidence', NULL, NULL, left(trim(p_name), 200));
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.submit_work_report(p_request uuid, p_summary text, p_checklist jsonb, p_signer text, p_signature text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_attempt int;
  v_item jsonb;
  v_n int;
BEGIN
  w := public.work_for_assignee(p_request);
  IF NOT ((w.status = 'in_progress' AND w.check_out_at IS NOT NULL) OR w.status = 'rework') THEN
    RAISE EXCEPTION 'Registra tu salida antes de enviar el reporte' USING ERRCODE = '55000';
  END IF;
  IF char_length(trim(coalesce(p_summary, ''))) < 10 OR char_length(trim(p_summary)) > 4000 THEN
    RAISE EXCEPTION 'El resumen debe tener entre 10 y 4000 caracteres' USING ERRCODE = '22023';
  END IF;
  IF char_length(trim(coalesce(p_signer, ''))) < 2 OR char_length(trim(p_signer)) > 120 THEN
    RAISE EXCEPTION 'Escribe el nombre de quien firma' USING ERRCODE = '22023';
  END IF;
  IF p_signature IS NULL OR p_signature !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' OR char_length(p_signature) > 150000 THEN
    RAISE EXCEPTION 'Firma inválida' USING ERRCODE = '22023';
  END IF;
  v_n := jsonb_array_length(w.checklist);
  IF jsonb_typeof(p_checklist) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checklist) <> v_n THEN
    RAISE EXCEPTION 'La lista de revisión no coincide con la solicitud' USING ERRCODE = '22023';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_checklist) LOOP
    IF jsonb_typeof(v_item -> 'done') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'La lista de revisión no coincide con la solicitud' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF w.requires_evidence AND NOT EXISTS (SELECT 1 FROM public.work_evidence WHERE request_id = w.id) THEN
    RAISE EXCEPTION 'Agrega al menos una evidencia (foto o PDF)' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(max(attempt), 0) + 1 INTO v_attempt FROM public.work_reports WHERE request_id = w.id;
  INSERT INTO public.work_reports (request_id, tenant_id, attempt, summary, checklist, signer_name, signature_png, submitted_by)
  SELECT w.id, w.tenant_id, v_attempt, trim(p_summary),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('text', c.t, 'done', (p_checklist -> (c.i - 1)::int ->> 'done')::boolean) ORDER BY c.i), '[]'::jsonb)
          FROM jsonb_array_elements_text(w.checklist) WITH ORDINALITY AS c(t, i)),
         trim(p_signer), p_signature, auth.uid();
  UPDATE public.work_requests SET status = 'submitted', updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'report_submitted', NULL, NULL, 'intento ' || v_attempt);
  PERFORM public.work_notify_staff(w.tenant_id, 'Reporte por revisar: ' || w.title, trim(p_summary), w.id);
END;
$$;

CREATE FUNCTION public.review_work_request(p_request uuid, p_decision text, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_user uuid;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para revisar' USING ERRCODE = '42501';
  END IF;
  IF w.status <> 'submitted' THEN RAISE EXCEPTION 'No hay un reporte por revisar' USING ERRCODE = '55000'; END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(trim(coalesce(p_note, ''))) < 3 THEN
    RAISE EXCEPTION 'Explica qué hay que corregir' USING ERRCODE = '22023';
  END IF;
  UPDATE public.work_reports SET decision = p_decision, review_note = left(trim(coalesce(p_note, '')), 500), reviewed_by = auth.uid(), reviewed_at = now()
  WHERE request_id = w.id AND decision IS NULL;
  UPDATE public.work_requests
  SET status = CASE WHEN p_decision = 'approved' THEN 'completed' ELSE 'rework' END,
      completed_at = CASE WHEN p_decision = 'approved' THEN now() END, updated_at = now()
  WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'review_' || p_decision, NULL, NULL, left(trim(coalesce(p_note, '')), 500));
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'work.' || p_decision, 'work_request', w.id::text, jsonb_build_object('title', w.title));
  SELECT user_id INTO v_user FROM public.external_members WHERE id = w.assigned_member_id;
  IF v_user IS NOT NULL THEN
    PERFORM public.notify(w.tenant_id, v_user, 'work',
      CASE WHEN p_decision = 'approved' THEN 'Trabajo aprobado: ' ELSE 'Trabajo con correcciones: ' END || w.title,
      left(trim(coalesce(p_note, '')), 300), 'work', w.id);
  END IF;
END;
$$;

CREATE FUNCTION public.cancel_work_request(p_request uuid, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_user uuid;
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para cancelar' USING ERRCODE = '42501';
  END IF;
  IF w.status IN ('completed', 'canceled') THEN RAISE EXCEPTION 'La solicitud ya está cerrada' USING ERRCODE = '55000'; END IF;
  IF char_length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Indica el motivo' USING ERRCODE = '22023'; END IF;
  UPDATE public.work_requests SET status = 'canceled', updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'canceled', NULL, NULL, left(trim(p_note), 500));
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'work.canceled', 'work_request', w.id::text, jsonb_build_object('title', w.title, 'note', left(trim(p_note), 500)));
  SELECT user_id INTO v_user FROM public.external_members WHERE id = w.assigned_member_id;
  IF v_user IS NOT NULL THEN
    PERFORM public.notify(w.tenant_id, v_user, 'work', 'Trabajo cancelado: ' || w.title, left(trim(p_note), 300), 'work', w.id);
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Permisos
-- ---------------------------------------------------------------------------
REVOKE ALL ON public.work_requests, public.work_events, public.work_evidence, public.work_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.work_requests, public.work_events, public.work_evidence, public.work_reports TO authenticated;

REVOKE ALL ON FUNCTION public.member_is_apt(uuid, uuid, uuid), public.can_upload_evidence_path(text),
  public.work_log(uuid, uuid, text, double precision, double precision, text),
  public.work_notify_staff(uuid, text, text, uuid), public.work_for_assignee(uuid),
  public.work_check_geo(double precision, double precision) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_upload_evidence_path(text) TO authenticated;

REVOKE ALL ON FUNCTION
  public.create_work_request(uuid, text, text, text, text, date, text[], text),
  public.work_assignees(uuid), public.assign_work_request(uuid, uuid),
  public.work_check_in(uuid, double precision, double precision), public.work_check_out(uuid, double precision, double precision),
  public.work_add_evidence(uuid, text, text, text, int, text),
  public.submit_work_report(uuid, text, jsonb, text, text),
  public.review_work_request(uuid, text, text), public.cancel_work_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.create_work_request(uuid, text, text, text, text, date, text[], text),
  public.work_assignees(uuid), public.assign_work_request(uuid, uuid),
  public.work_check_in(uuid, double precision, double precision), public.work_check_out(uuid, double precision, double precision),
  public.work_add_evidence(uuid, text, text, text, int, text),
  public.submit_work_report(uuid, text, jsonb, text, text),
  public.review_work_request(uuid, text, text), public.cancel_work_request(uuid, text) TO authenticated;

-- ===== 20261213000007_qss_integration.sql =====
-- QSS Communication · Fase 6: integración con QSS (camino A, sin cambios en QSS).
-- QSS avisa por webhook firmado (OT creada/completada); el coordinador ofrece OT elegidas a una empresa externa;
-- al avanzar el trabajo, se escribe de vuelta en QSS con una clave API de escritura (opcional). Los secretos
-- se guardan CIFRADOS por el servidor y ningún rol del cliente puede leerlos.

CREATE TABLE public.qss_connections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  base_url          text NOT NULL CHECK (base_url ~ '^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'),
  api_key_enc       text NOT NULL,
  webhook_secret_enc text NOT NULL,
  writeback         boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'error', 'paused')),
  last_event_at     timestamptz,
  last_poll_at      timestamptz,
  last_error        text,
  created_by        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.qss_orders (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  qss_order_id   text NOT NULL CHECK (char_length(qss_order_id) BETWEEN 1 AND 120),
  folio          text NOT NULL DEFAULT '',
  title          text NOT NULL DEFAULT '',
  order_type     text NOT NULL DEFAULT '',
  priority       text NOT NULL DEFAULT '',
  equipment_code text NOT NULL DEFAULT '',
  equipment_name text NOT NULL DEFAULT '',
  state          text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'completed', 'closed')),
  completed_at   timestamptz,
  work_request_id uuid,
  first_seen_at  timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, qss_order_id)
);
CREATE INDEX idx_qss_orders_tenant ON public.qss_orders(tenant_id, state, first_seen_at DESC);

ALTER TABLE public.work_requests ADD COLUMN qss_order_id uuid REFERENCES public.qss_orders(id) ON DELETE SET NULL;
ALTER TABLE public.qss_orders ADD CONSTRAINT qss_orders_work_request_fk FOREIGN KEY (work_request_id) REFERENCES public.work_requests(id) ON DELETE SET NULL;

CREATE TABLE public.qss_events (
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  delivery_id text NOT NULL CHECK (char_length(delivery_id) BETWEEN 1 AND 200),
  event_type  text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, delivery_id)
);

CREATE TABLE public.qss_outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  work_request_id uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  qss_order_id    uuid NOT NULL REFERENCES public.qss_orders(id) ON DELETE CASCADE,
  action          text NOT NULL CHECK (action IN ('start', 'complete')),
  state           text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'sent', 'failed')),
  attempts        int NOT NULL DEFAULT 0,
  next_try_at     timestamptz NOT NULL DEFAULT now(),
  claimed_at      timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz,
  UNIQUE (work_request_id, action)
);

-- Cuando un trabajo ligado a QSS avanza, se encola la escritura de vuelta (solo si la conexión la permite).
CREATE FUNCTION public.qss_enqueue_writeback()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_action text;
BEGIN
  v_action := CASE
    WHEN NEW.status = 'in_progress' AND OLD.status = 'assigned' THEN 'start'
    WHEN NEW.status = 'completed' THEN 'complete'
  END;
  IF v_action IS NULL OR NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = NEW.tenant_id AND writeback AND status <> 'paused') THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action)
  VALUES (NEW.tenant_id, NEW.id, NEW.qss_order_id, v_action)
  ON CONFLICT (work_request_id, action) DO NOTHING;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_qss_writeback AFTER UPDATE OF status ON public.work_requests
  FOR EACH ROW WHEN (NEW.qss_order_id IS NOT NULL AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.qss_enqueue_writeback();

-- ---------------------------------------------------------------------------
-- Funciones de servidor (solo service_role): el navegador nunca las llama.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.qss_connection_upsert(p_tenant uuid, p_base_url text, p_api_key_enc text, p_secret_enc text, p_writeback boolean, p_actor uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  INSERT INTO public.qss_connections (tenant_id, base_url, api_key_enc, webhook_secret_enc, writeback, created_by)
  VALUES (p_tenant, p_base_url, p_api_key_enc, p_secret_enc, p_writeback, p_actor)
  ON CONFLICT (tenant_id) DO UPDATE SET base_url = EXCLUDED.base_url, api_key_enc = EXCLUDED.api_key_enc,
    webhook_secret_enc = EXCLUDED.webhook_secret_enc, writeback = EXCLUDED.writeback, status = 'active', last_error = NULL, updated_at = now()
  RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, p_actor, 'qss.connected', 'qss_connection', v_id::text, jsonb_build_object('base_url', p_base_url, 'writeback', p_writeback));
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.qss_connection_remove(p_tenant uuid, p_actor uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM public.qss_connections WHERE tenant_id = p_tenant;
  DELETE FROM public.qss_outbox WHERE tenant_id = p_tenant AND state <> 'sent';
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id) VALUES (p_tenant, p_actor, 'qss.disconnected', 'qss_connection', p_tenant::text);
END;
$$;

CREATE FUNCTION public.qss_connection_for_webhook(p_id uuid)
RETURNS TABLE (tenant_id uuid, webhook_secret_enc text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.tenant_id, c.webhook_secret_enc, c.status FROM public.qss_connections c WHERE c.id = p_id;
$$;

CREATE FUNCTION public.qss_ingest(p_tenant uuid, p_delivery text, p_event text, p_data jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id text := NULLIF(trim(p_data ->> 'orderId'), '');
  v_state text;
  v_row public.qss_orders;
  v_completed timestamptz;
BEGIN
  IF p_event NOT IN ('work_order.created', 'work_order.completed', 'work_order.sync') OR v_id IS NULL OR char_length(v_id) > 120 THEN
    RETURN 'ignored';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = p_tenant) THEN
    RETURN 'ignored';
  END IF;
  INSERT INTO public.qss_events (tenant_id, delivery_id, event_type) VALUES (p_tenant, left(p_delivery, 200), p_event)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  v_state := CASE
    WHEN p_event = 'work_order.completed' THEN 'completed'
    WHEN p_data ->> 'status' = 'completed' THEN 'completed'
    WHEN p_data ->> 'status' IN ('cancelled', 'rejected') THEN 'closed'
    ELSE 'open' END;
  BEGIN
    v_completed := NULLIF(p_data ->> 'completedAt', '')::timestamptz;
  EXCEPTION WHEN others THEN v_completed := NULL;
  END;

  INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title, order_type, priority, equipment_code, equipment_name, state, completed_at)
  VALUES (p_tenant, v_id, left(coalesce(p_data ->> 'folio', ''), 60), left(coalesce(p_data ->> 'title', ''), 200),
          left(coalesce(p_data ->> 'orderType', ''), 40), left(coalesce(p_data ->> 'priority', ''), 40),
          left(coalesce(p_data ->> 'equipmentCode', ''), 60), left(coalesce(p_data ->> 'equipmentName', ''), 200),
          v_state, CASE WHEN v_state = 'completed' THEN coalesce(v_completed, now()) END)
  ON CONFLICT (tenant_id, qss_order_id) DO UPDATE SET
    folio = CASE WHEN EXCLUDED.folio <> '' THEN EXCLUDED.folio ELSE qss_orders.folio END,
    title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE qss_orders.title END,
    order_type = CASE WHEN EXCLUDED.order_type <> '' THEN EXCLUDED.order_type ELSE qss_orders.order_type END,
    priority = CASE WHEN EXCLUDED.priority <> '' THEN EXCLUDED.priority ELSE qss_orders.priority END,
    equipment_code = CASE WHEN EXCLUDED.equipment_code <> '' THEN EXCLUDED.equipment_code ELSE qss_orders.equipment_code END,
    equipment_name = CASE WHEN EXCLUDED.equipment_name <> '' THEN EXCLUDED.equipment_name ELSE qss_orders.equipment_name END,
    -- Una OT cerrada en QSS no se reabre por un evento atrasado.
    state = CASE WHEN qss_orders.state = 'open' THEN EXCLUDED.state ELSE qss_orders.state END,
    completed_at = COALESCE(qss_orders.completed_at, EXCLUDED.completed_at),
    updated_at = now()
  RETURNING * INTO v_row;

  UPDATE public.qss_connections SET last_event_at = now() WHERE tenant_id = p_tenant AND p_event <> 'work_order.sync';
  -- Si QSS la cerró por su lado mientras el externo sigue trabajando, se avisa al personal.
  IF v_row.state = 'completed' AND v_row.work_request_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.work_requests w WHERE w.id = v_row.work_request_id AND w.status NOT IN ('completed', 'canceled')) THEN
    PERFORM public.work_notify_staff(p_tenant, 'QSS marcó completada una OT en curso: ' || v_row.folio, v_row.title, v_row.work_request_id);
  END IF;
  RETURN 'applied';
END;
$$;

CREATE FUNCTION public.qss_poll_targets()
RETURNS TABLE (tenant_id uuid, base_url text, api_key_enc text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.tenant_id, c.base_url, c.api_key_enc FROM public.qss_connections c WHERE c.status <> 'paused';
$$;

CREATE FUNCTION public.qss_poll_result(p_tenant uuid, p_error text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.qss_connections SET last_poll_at = CASE WHEN p_error IS NULL THEN now() ELSE last_poll_at END,
    last_error = left(p_error, 300), status = CASE WHEN p_error IS NULL THEN 'active' ELSE 'error' END, updated_at = now()
  WHERE tenant_id = p_tenant AND status <> 'paused';
$$;

CREATE FUNCTION public.qss_outbox_claim(p_limit int)
RETURNS TABLE (id uuid, tenant_id uuid, action text, qss_order_id text, base_url text, api_key_enc text)
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH picked AS (
    SELECT o.id FROM public.qss_outbox o
    WHERE (o.state = 'pending' AND o.next_try_at <= now() AND o.attempts < 5)
       OR (o.state = 'sending' AND o.claimed_at < now() - interval '10 minutes' AND o.attempts < 5)
    ORDER BY o.created_at LIMIT greatest(1, least(p_limit, 50)) FOR UPDATE SKIP LOCKED
  ), marked AS (
    UPDATE public.qss_outbox o SET state = 'sending', claimed_at = now(), attempts = o.attempts + 1
    FROM picked WHERE o.id = picked.id RETURNING o.*
  )
  SELECT m.id, m.tenant_id, m.action, q.qss_order_id, c.base_url, c.api_key_enc
  FROM marked m JOIN public.qss_orders q ON q.id = m.qss_order_id
  JOIN public.qss_connections c ON c.tenant_id = m.tenant_id AND c.writeback;
$$;

CREATE FUNCTION public.qss_outbox_result(p_id uuid, p_error text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.qss_outbox SET
    state = CASE WHEN p_error IS NULL THEN 'sent' WHEN attempts >= 5 THEN 'failed' ELSE 'pending' END,
    sent_at = CASE WHEN p_error IS NULL THEN now() END,
    last_error = left(p_error, 300),
    next_try_at = now() + (attempts * interval '15 minutes'),
    claimed_at = NULL
  WHERE id = p_id;
$$;

-- ---------------------------------------------------------------------------
-- Acción del personal: ofrecer una OT de QSS a una empresa externa.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.offer_qss_order(p_order uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o public.qss_orders;
  v_work uuid;
  v_priority text;
BEGIN
  SELECT * INTO o FROM public.qss_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OT no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para ofrecer OT' USING ERRCODE = '42501';
  END IF;
  IF o.state <> 'open' THEN RAISE EXCEPTION 'Esa OT ya está cerrada en QSS' USING ERRCODE = '55000'; END IF;
  IF o.work_request_id IS NOT NULL THEN RAISE EXCEPTION 'Esa OT ya fue ofrecida' USING ERRCODE = '55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = o.tenant_id) THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;
  v_priority := CASE lower(o.priority) WHEN 'critical' THEN 'urgent' WHEN 'urgent' THEN 'urgent' WHEN 'high' THEN 'high' WHEN 'low' THEN 'low' ELSE 'normal' END;
  v_work := public.create_work_request(p_company, coalesce(nullif(o.title, ''), 'OT ' || o.folio),
    trim(both ' ' from 'Orden ' || o.folio || CASE WHEN o.order_type <> '' THEN ' · ' || o.order_type ELSE '' END),
    trim(both ' ' from o.equipment_code || ' ' || o.equipment_name), v_priority, NULL, ARRAY[]::text[], o.folio);
  UPDATE public.work_requests SET qss_order_id = o.id WHERE id = v_work;
  UPDATE public.qss_orders SET work_request_id = v_work, updated_at = now() WHERE id = o.id;
  RETURN v_work;
END;
$$;

-- ---------------------------------------------------------------------------
-- RLS y permisos
-- ---------------------------------------------------------------------------
ALTER TABLE public.qss_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_outbox      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qss_connections FORCE ROW LEVEL SECURITY;
ALTER TABLE public.qss_orders      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.qss_events      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.qss_outbox      FORCE ROW LEVEL SECURITY;

CREATE POLICY qss_connections_select ON public.qss_connections FOR SELECT TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']));
CREATE POLICY qss_orders_select ON public.qss_orders FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));
CREATE POLICY qss_outbox_select ON public.qss_outbox FOR SELECT TO authenticated
  USING (public.has_tenant_role(tenant_id, ARRAY['admin']));

REVOKE ALL ON public.qss_connections, public.qss_orders, public.qss_events, public.qss_outbox FROM PUBLIC, anon, authenticated;
-- Sin api_key_enc ni webhook_secret_enc: los secretos cifrados nunca salen de la base hacia el navegador.
GRANT SELECT (id, tenant_id, base_url, writeback, status, last_event_at, last_poll_at, last_error, created_at) ON public.qss_connections TO authenticated;
GRANT SELECT ON public.qss_orders TO authenticated;
GRANT SELECT (id, tenant_id, work_request_id, action, state, attempts, last_error, created_at, sent_at) ON public.qss_outbox TO authenticated;

REVOKE ALL ON FUNCTION public.qss_enqueue_writeback(),
  public.qss_connection_upsert(uuid, text, text, text, boolean, uuid), public.qss_connection_remove(uuid, uuid),
  public.qss_connection_for_webhook(uuid), public.qss_ingest(uuid, text, text, jsonb),
  public.qss_poll_targets(), public.qss_poll_result(uuid, text),
  public.qss_outbox_claim(int), public.qss_outbox_result(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.qss_connection_upsert(uuid, text, text, text, boolean, uuid), public.qss_connection_remove(uuid, uuid),
  public.qss_connection_for_webhook(uuid), public.qss_ingest(uuid, text, text, jsonb),
  public.qss_poll_targets(), public.qss_poll_result(uuid, text),
  public.qss_outbox_claim(int), public.qss_outbox_result(uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.offer_qss_order(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offer_qss_order(uuid, uuid) TO authenticated;

-- ===== 20261213000008_offline_push.sql =====
-- QSS Communication · Fase 5b: modo sin conexión (acciones repetibles sin riesgo) y notificaciones push.

-- ---------------------------------------------------------------------------
-- Trabajo sin conexión: las acciones guardadas en el teléfono se reenvían después, así que deben
-- poder repetirse sin duplicar nada, y la hora real en que ocurrieron se conserva (acotada).
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_events ADD COLUMN client_at timestamptz;
ALTER TABLE public.work_reports ADD COLUMN client_id uuid;
CREATE UNIQUE INDEX work_reports_client_id_key ON public.work_reports (request_id, client_id) WHERE client_id IS NOT NULL;

-- La hora que informa el teléfono solo se acepta si es razonable: no en el futuro, no más de 7 días atrás.
CREATE FUNCTION public.work_bounded_time(p_at timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN p_at IS NULL OR p_at > now() OR p_at < now() - interval '7 days' THEN now() ELSE p_at END;
$$;

DROP FUNCTION public.work_log(uuid, uuid, text, double precision, double precision, text);
CREATE FUNCTION public.work_log(p_request uuid, p_tenant uuid, p_kind text, p_lat double precision, p_lng double precision, p_note text, p_client_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, lat, lng, note, client_at)
  VALUES (p_request, p_tenant, p_kind, auth.uid(), p_lat, p_lng, left(coalesce(p_note, ''), 500), p_client_at);
$$;

DROP FUNCTION public.work_check_in(uuid, double precision, double precision);
CREATE FUNCTION public.work_check_in(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_at timestamptz;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.check_in_at IS NOT NULL THEN RETURN; END IF; -- ya registrada (reintento)
  IF w.status <> 'assigned' THEN RAISE EXCEPTION 'No puedes registrar entrada en este estado' USING ERRCODE = '55000'; END IF;
  -- Los documentos pudieron vencer desde que se asignó.
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, w.assigned_member_id) THEN
    RAISE EXCEPTION 'No puedes iniciar: tienes documentos vencidos o faltantes (no eres Apto)' USING ERRCODE = '55000';
  END IF;
  v_at := greatest(public.work_bounded_time(p_at), w.assigned_at);
  UPDATE public.work_requests SET status = 'in_progress', check_in_at = v_at, updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_in', p_lat, p_lng, '', p_at);
END;
$$;

DROP FUNCTION public.work_check_out(uuid, double precision, double precision);
CREATE FUNCTION public.work_check_out(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_at timestamptz;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.check_out_at IS NOT NULL THEN RETURN; END IF; -- ya registrada (reintento)
  IF w.status <> 'in_progress' THEN RAISE EXCEPTION 'No puedes registrar salida en este estado' USING ERRCODE = '55000'; END IF;
  v_at := greatest(public.work_bounded_time(p_at), w.check_in_at);
  UPDATE public.work_requests SET check_out_at = v_at, updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_out', p_lat, p_lng, '', p_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.work_add_evidence(p_request uuid, p_path text, p_name text, p_mime text, p_size int, p_caption text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_id uuid;
BEGIN
  w := public.work_for_assignee(p_request);
  -- Mismo archivo ya registrado (reintento): se devuelve el existente.
  SELECT id INTO v_id FROM public.work_evidence WHERE request_id = w.id AND file_path = p_path;
  IF FOUND THEN RETURN v_id; END IF;
  IF w.status NOT IN ('in_progress', 'rework') THEN RAISE EXCEPTION 'Ya no se pueden agregar evidencias' USING ERRCODE = '55000'; END IF;
  IF p_path !~ ('^' || w.tenant_id::text || '/' || w.external_company_id::text || '/[A-Za-z0-9._-]{1,200}$') THEN
    RAISE EXCEPTION 'Ruta de archivo inválida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'evidence' AND name = p_path) THEN
    RAISE EXCEPTION 'El archivo no se subió correctamente' USING ERRCODE = '22023';
  END IF;
  IF p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png') THEN RAISE EXCEPTION 'Solo se aceptan PDF, JPG o PNG' USING ERRCODE = '22023'; END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN RAISE EXCEPTION 'El archivo debe pesar hasta 10 MB' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.work_evidence WHERE request_id = w.id) >= 30 THEN RAISE EXCEPTION 'Máximo 30 evidencias por trabajo' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.work_evidence (request_id, tenant_id, file_path, file_name, mime_type, size_bytes, caption, uploaded_by)
  VALUES (w.id, w.tenant_id, p_path, left(trim(p_name), 200), p_mime, p_size, left(trim(coalesce(p_caption, '')), 300), auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.work_log(w.id, w.tenant_id, 'evidence', NULL, NULL, left(trim(p_name), 200));
  RETURN v_id;
END;
$$;

DROP FUNCTION public.submit_work_report(uuid, text, jsonb, text, text);
CREATE FUNCTION public.submit_work_report(p_request uuid, p_summary text, p_checklist jsonb, p_signer text, p_signature text, p_client_id uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_attempt int;
  v_item jsonb;
  v_n int;
BEGIN
  w := public.work_for_assignee(p_request);
  -- Reenvío del mismo reporte (por ejemplo, al reintentar tras perder la señal): no se duplica.
  IF p_client_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.work_reports WHERE request_id = w.id AND client_id = p_client_id) THEN
    RETURN;
  END IF;
  IF NOT ((w.status = 'in_progress' AND w.check_out_at IS NOT NULL) OR w.status = 'rework') THEN
    RAISE EXCEPTION 'Registra tu salida antes de enviar el reporte' USING ERRCODE = '55000';
  END IF;
  IF char_length(trim(coalesce(p_summary, ''))) < 10 OR char_length(trim(p_summary)) > 4000 THEN
    RAISE EXCEPTION 'El resumen debe tener entre 10 y 4000 caracteres' USING ERRCODE = '22023';
  END IF;
  IF char_length(trim(coalesce(p_signer, ''))) < 2 OR char_length(trim(p_signer)) > 120 THEN
    RAISE EXCEPTION 'Escribe el nombre de quien firma' USING ERRCODE = '22023';
  END IF;
  IF p_signature IS NULL OR p_signature !~ '^data:image/png;base64,[A-Za-z0-9+/=]+$' OR char_length(p_signature) > 150000 THEN
    RAISE EXCEPTION 'Firma inválida' USING ERRCODE = '22023';
  END IF;
  v_n := jsonb_array_length(w.checklist);
  IF jsonb_typeof(p_checklist) IS DISTINCT FROM 'array' OR jsonb_array_length(p_checklist) <> v_n THEN
    RAISE EXCEPTION 'La lista de revisión no coincide con la solicitud' USING ERRCODE = '22023';
  END IF;
  FOR v_item IN SELECT * FROM jsonb_array_elements(p_checklist) LOOP
    IF jsonb_typeof(v_item -> 'done') IS DISTINCT FROM 'boolean' THEN
      RAISE EXCEPTION 'La lista de revisión no coincide con la solicitud' USING ERRCODE = '22023';
    END IF;
  END LOOP;
  IF w.requires_evidence AND NOT EXISTS (SELECT 1 FROM public.work_evidence WHERE request_id = w.id) THEN
    RAISE EXCEPTION 'Agrega al menos una evidencia (foto o PDF)' USING ERRCODE = '22023';
  END IF;

  SELECT coalesce(max(attempt), 0) + 1 INTO v_attempt FROM public.work_reports WHERE request_id = w.id;
  INSERT INTO public.work_reports (request_id, tenant_id, attempt, summary, checklist, signer_name, signature_png, submitted_by, client_id)
  SELECT w.id, w.tenant_id, v_attempt, trim(p_summary),
         (SELECT coalesce(jsonb_agg(jsonb_build_object('text', c.t, 'done', (p_checklist -> (c.i - 1)::int ->> 'done')::boolean) ORDER BY c.i), '[]'::jsonb)
          FROM jsonb_array_elements_text(w.checklist) WITH ORDINALITY AS c(t, i)),
         trim(p_signer), p_signature, auth.uid(), p_client_id;
  UPDATE public.work_requests SET status = 'submitted', updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'report_submitted', NULL, NULL, 'intento ' || v_attempt);
  PERFORM public.work_notify_staff(w.tenant_id, 'Reporte por revisar: ' || w.title, trim(p_summary), w.id);
END;
$$;

-- ---------------------------------------------------------------------------
-- Notificaciones push (Web Push). El navegador guarda su suscripción; el servidor envía.
-- ---------------------------------------------------------------------------
CREATE TABLE public.push_subscriptions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Solo servicios de push de los navegadores: el servidor envía a esta dirección, así que no puede ser cualquier URL (SSRF).
  endpoint   text NOT NULL UNIQUE CHECK (
    char_length(endpoint) <= 1000 AND endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)/[^[:space:]]+$'
  ),
  p256dh     text NOT NULL CHECK (char_length(p256dh) BETWEEN 20 AND 200),
  auth       text NOT NULL CHECK (char_length(auth) BETWEEN 8 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_push_subscriptions_user ON public.push_subscriptions(user_id);
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions FORCE ROW LEVEL SECURITY;
-- Sin acceso directo: ni siquiera para leer las llaves; solo funciones.
REVOKE ALL ON public.push_subscriptions FROM PUBLIC, anon, authenticated;

ALTER TABLE public.notifications ADD COLUMN push_state text NOT NULL DEFAULT 'skipped' CHECK (push_state IN ('pending', 'sending', 'sent', 'failed', 'skipped'));
ALTER TABLE public.notifications ADD COLUMN push_claimed_at timestamptz;
CREATE INDEX idx_notifications_push_pending ON public.notifications(created_at) WHERE push_state IN ('pending', 'sending');

CREATE OR REPLACE FUNCTION public.notify(
  p_tenant uuid, p_user uuid, p_kind text, p_title text, p_body text, p_target text, p_entity uuid
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.notifications (tenant_id, user_id, kind, title, body, target, entity_id, email_state, push_state)
  VALUES (
    p_tenant, p_user, p_kind, left(p_title, 160), left(coalesce(p_body, ''), 300), p_target, p_entity,
    CASE WHEN COALESCE((SELECT email_enabled FROM public.notification_preferences WHERE user_id = p_user), true)
         THEN 'pending' ELSE 'skipped' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.push_subscriptions WHERE user_id = p_user) THEN 'pending' ELSE 'skipped' END
  );
$$;

CREATE FUNCTION public.register_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  -- Un mismo navegador puede cambiar de cuenta: la suscripción pasa a quien la registra ahora.
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (auth.uid(), p_endpoint, p_p256dh, p_auth)
  ON CONFLICT (endpoint) DO UPDATE SET user_id = auth.uid(), p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth;
END;
$$;

CREATE FUNCTION public.remove_push_subscription(p_endpoint text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM public.push_subscriptions WHERE endpoint = p_endpoint AND user_id = auth.uid();
$$;

CREATE FUNCTION public.my_push_endpoints()
RETURNS TABLE (endpoint text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT endpoint FROM public.push_subscriptions WHERE user_id = auth.uid();
$$;

-- Servidor: toma avisos por enviar (solo los de la última hora; los viejos ya no sirven) con las suscripciones de cada persona.
CREATE FUNCTION public.push_claim(p_limit int)
RETURNS TABLE (notification_id uuid, title text, target text, sub_id uuid, endpoint text, p256dh text, auth text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.notifications n SET push_state = 'skipped' WHERE n.push_state IN ('pending', 'sending') AND n.created_at < now() - interval '1 hour';
  RETURN QUERY
  WITH picked AS (
    SELECT n.id FROM public.notifications n
    WHERE n.push_state = 'pending' OR (n.push_state = 'sending' AND n.push_claimed_at < now() - interval '5 minutes')
    ORDER BY n.created_at LIMIT greatest(1, least(p_limit, 100)) FOR UPDATE SKIP LOCKED
  ), marked AS (
    UPDATE public.notifications n SET push_state = 'sending', push_claimed_at = now() FROM picked WHERE n.id = picked.id RETURNING n.id, n.user_id, n.title, n.target
  )
  SELECT m.id, m.title, m.target, s.id, s.endpoint, s.p256dh, s.auth
  FROM marked m LEFT JOIN public.push_subscriptions s ON s.user_id = m.user_id;
END;
$$;

CREATE FUNCTION public.push_result(p_notification uuid, p_delivered int)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.notifications SET push_state = CASE WHEN p_delivered > 0 THEN 'sent' ELSE 'failed' END, push_claimed_at = NULL WHERE id = p_notification;
$$;

CREATE FUNCTION public.push_drop(p_sub uuid)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM public.push_subscriptions WHERE id = p_sub;
$$;

REVOKE ALL ON FUNCTION public.work_bounded_time(timestamptz),
  public.work_log(uuid, uuid, text, double precision, double precision, text, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.work_check_in(uuid, double precision, double precision, timestamptz),
  public.work_check_out(uuid, double precision, double precision, timestamptz),
  public.submit_work_report(uuid, text, jsonb, text, text, uuid),
  public.register_push_subscription(text, text, text), public.remove_push_subscription(text), public.my_push_endpoints(),
  public.push_claim(int), public.push_result(uuid, int), public.push_drop(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.work_check_in(uuid, double precision, double precision, timestamptz),
  public.work_check_out(uuid, double precision, double precision, timestamptz),
  public.submit_work_report(uuid, text, jsonb, text, text, uuid),
  public.register_push_subscription(text, text, text), public.remove_push_subscription(text), public.my_push_endpoints() TO authenticated;
REVOKE ALL ON FUNCTION public.push_claim(int), public.push_result(uuid, int), public.push_drop(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.push_claim(int), public.push_result(uuid, int), public.push_drop(uuid) TO service_role;

-- ===== 20261213000009_hardening.sql =====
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

-- ===== 20261213000010_safety.sql =====
-- QSS Communication · Fase 8: seguridad e inducciones.
--   1) Cursos/inducciones con examen calificado en el servidor; los obligatorios cuentan para «Apto».
--   2) Permisos de trabajo (altura, espacio confinado, etc.) que se exigen antes de registrar la entrada.
--   3) Pase de acceso (código/QR) que el personal verifica en la puerta, con bitácora de entradas y salidas.
-- Las tablas solo se leen; todo se escribe con funciones. Las respuestas correctas nunca llegan al navegador.

-- ---------------------------------------------------------------------------
-- Cursos
-- ---------------------------------------------------------------------------
CREATE TABLE public.safety_courses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  title           text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description     text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  material        text NOT NULL DEFAULT '' CHECK (char_length(material) <= 8000),
  validity_months int CHECK (validity_months IS NULL OR validity_months BETWEEN 1 AND 120),
  pass_score      int CHECK (pass_score IS NULL OR pass_score BETWEEN 1 AND 100), -- NULL = solo acuse de lectura
  required        boolean NOT NULL DEFAULT false,
  active          boolean NOT NULL DEFAULT true,
  created_by      uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_safety_courses_tenant ON public.safety_courses(tenant_id, active);

CREATE TABLE public.safety_questions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id     uuid NOT NULL REFERENCES public.safety_courses(id) ON DELETE CASCADE,
  tenant_id     uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  pos           int NOT NULL CHECK (pos >= 1),
  question      text NOT NULL CHECK (char_length(question) BETWEEN 3 AND 300),
  options       jsonb NOT NULL CHECK (jsonb_typeof(options) = 'array' AND jsonb_array_length(options) BETWEEN 2 AND 6),
  correct_index int NOT NULL CHECK (correct_index >= 0),
  UNIQUE (course_id, pos)
);

CREATE TABLE public.safety_completions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  course_id    uuid NOT NULL REFERENCES public.safety_courses(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  member_id    uuid REFERENCES public.external_members(id) ON DELETE SET NULL,
  method       text NOT NULL CHECK (method IN ('online', 'in_person')),
  score        int CHECK (score IS NULL OR score BETWEEN 0 AND 100),
  passed       boolean NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now(),
  expires_at   date,
  recorded_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  note         text NOT NULL DEFAULT '' CHECK (char_length(note) <= 300)
);
CREATE INDEX idx_safety_completions_lookup ON public.safety_completions(course_id, user_id, completed_at DESC);

-- ---------------------------------------------------------------------------
-- Permisos de trabajo
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_requests
  ADD COLUMN permit_kinds text[] NOT NULL DEFAULT '{}'
  CHECK (permit_kinds <@ ARRAY['height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other']);

CREATE TABLE public.work_permits (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  request_id   uuid NOT NULL REFERENCES public.work_requests(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other')),
  hazards      text NOT NULL CHECK (char_length(hazards) BETWEEN 5 AND 1000),
  measures     text NOT NULL CHECK (char_length(measures) BETWEEN 5 AND 1000),
  status       text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'closed', 'canceled')),
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by  uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at  timestamptz,
  review_note  text NOT NULL DEFAULT '' CHECK (char_length(review_note) <= 500),
  valid_from   timestamptz,
  valid_until  timestamptz,
  closed_at    timestamptz,
  CHECK (status NOT IN ('approved') OR (valid_from IS NOT NULL AND valid_until > valid_from))
);
CREATE INDEX idx_work_permits_request ON public.work_permits(request_id, status);
-- Un solo permiso abierto por tipo y trabajo.
CREATE UNIQUE INDEX uq_work_permits_open ON public.work_permits(request_id, kind) WHERE status IN ('requested', 'approved');

-- ---------------------------------------------------------------------------
-- Pase de acceso y bitácora de entradas
-- ---------------------------------------------------------------------------
CREATE TABLE public.access_passes (
  user_id    uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[0-9A-F]{16}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.access_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  member_id  uuid REFERENCES public.external_members(id) ON DELETE SET NULL,
  company_id uuid REFERENCES public.external_companies(id) ON DELETE SET NULL,
  kind       text NOT NULL CHECK (kind IN ('entry', 'exit', 'denied', 'invalid')),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_access_events_tenant ON public.access_events(tenant_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- RLS (solo lectura; las tablas sensibles no se leen directamente)
-- ---------------------------------------------------------------------------
ALTER TABLE public.safety_courses     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.safety_questions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.safety_completions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_permits       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_passes      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.safety_courses     FORCE ROW LEVEL SECURITY;
ALTER TABLE public.safety_questions   FORCE ROW LEVEL SECURITY;
ALTER TABLE public.safety_completions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.work_permits       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.access_passes      FORCE ROW LEVEL SECURITY;
ALTER TABLE public.access_events      FORCE ROW LEVEL SECURITY;

CREATE POLICY safety_courses_select ON public.safety_courses FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id) OR (active AND public.is_external_of_tenant(tenant_id)));
CREATE POLICY safety_completions_select ON public.safety_completions FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id) OR user_id = auth.uid());
CREATE POLICY work_permits_select ON public.work_permits FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.work_requests r WHERE r.id = request_id));

REVOKE ALL ON public.safety_courses, public.safety_questions, public.safety_completions, public.work_permits,
  public.access_passes, public.access_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.safety_courses, public.safety_completions, public.work_permits TO authenticated;

CREATE TRIGGER trg_writable_safety_courses BEFORE INSERT ON public.safety_courses
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_work_permits BEFORE INSERT ON public.work_permits
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

-- ---------------------------------------------------------------------------
-- Estado de un curso para una persona (interno)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.course_status_for(p_course uuid, p_user uuid)
RETURNS TABLE (state text, completed_at timestamptz, expires_at date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT
    CASE WHEN v.id IS NOT NULL THEN
           CASE WHEN v.expires_at IS NOT NULL AND v.expires_at <= current_date + 30 THEN 'expiring' ELSE 'valid' END
         WHEN x.id IS NOT NULL THEN 'expired'
         ELSE 'missing' END,
    COALESCE(v.completed_at, x.completed_at),
    COALESCE(v.expires_at, x.expires_at)
  FROM (SELECT 1) one
  LEFT JOIN LATERAL (
    SELECT id, completed_at, expires_at FROM public.safety_completions
    WHERE course_id = p_course AND user_id = p_user AND passed AND (expires_at IS NULL OR expires_at >= current_date)
    ORDER BY completed_at DESC LIMIT 1
  ) v ON true
  LEFT JOIN LATERAL (
    SELECT id, completed_at, expires_at FROM public.safety_completions
    WHERE course_id = p_course AND user_id = p_user AND passed AND expires_at < current_date
    ORDER BY completed_at DESC LIMIT 1
  ) x ON true;
$$;

-- Cursos obligatorios que le faltan o tiene vencidos a un miembro externo.
CREATE FUNCTION public.member_course_gaps(p_tenant uuid, p_member uuid)
RETURNS TABLE (course_id uuid, title text, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c.id, c.title, s.state
  FROM public.external_members m
  JOIN public.safety_courses c ON c.tenant_id = m.tenant_id AND c.active AND c.required
  CROSS JOIN LATERAL public.course_status_for(c.id, m.user_id) s
  WHERE m.id = p_member AND m.tenant_id = p_tenant AND m.role IN ('ext_admin', 'ext_technician')
    AND s.state IN ('missing', 'expired');
$$;

-- «Apto» ahora también exige los cursos obligatorios vigentes.
CREATE OR REPLACE FUNCTION public.member_is_apt(p_tenant uuid, p_company uuid, p_member uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM public.compliance_items(p_tenant) i
    WHERE i.company_id = p_company AND (i.member_id IS NULL OR i.member_id = p_member)
      AND i.state NOT IN ('valid', 'expiring')
  ) AND NOT EXISTS (SELECT 1 FROM public.member_course_gaps(p_tenant, p_member));
$$;

-- ---------------------------------------------------------------------------
-- Administración de cursos (personal admin/coordinador)
-- ---------------------------------------------------------------------------
-- p_questions: [{"question": "...", "options": ["a","b"], "correct": 0}, ...]
CREATE FUNCTION public.save_safety_course(
  p_tenant uuid, p_id uuid, p_title text, p_description text, p_material text,
  p_validity_months int, p_pass_score int, p_required boolean, p_active boolean, p_questions jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id uuid;
  q record;
  v_n int := 0;
  v_opts int;
BEGIN
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para administrar cursos' USING ERRCODE = '42501';
  END IF;
  IF p_questions IS NOT NULL AND jsonb_typeof(p_questions) <> 'array' THEN RAISE EXCEPTION 'Preguntas inválidas' USING ERRCODE = '22023'; END IF;
  v_n := CASE WHEN p_pass_score IS NULL THEN 0 ELSE COALESCE(jsonb_array_length(p_questions), 0) END;
  IF p_pass_score IS NOT NULL AND (v_n < 1 OR v_n > 30) THEN
    RAISE EXCEPTION 'Un curso con examen necesita de 1 a 30 preguntas' USING ERRCODE = '22023';
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.safety_courses (tenant_id, title, description, material, validity_months, pass_score, required, active, created_by)
    VALUES (p_tenant, trim(p_title), trim(coalesce(p_description, '')), trim(coalesce(p_material, '')), p_validity_months, p_pass_score,
            COALESCE(p_required, false), COALESCE(p_active, true), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE public.safety_courses SET title = trim(p_title), description = trim(coalesce(p_description, '')), material = trim(coalesce(p_material, '')),
      validity_months = p_validity_months, pass_score = p_pass_score, required = COALESCE(p_required, false), active = COALESCE(p_active, true), updated_at = now()
    WHERE id = p_id AND tenant_id = p_tenant RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002'; END IF;
  END IF;

  DELETE FROM public.safety_questions WHERE course_id = v_id;
  IF v_n > 0 THEN
    FOR q IN SELECT e.value AS j, e.ordinality AS pos FROM jsonb_array_elements(p_questions) WITH ORDINALITY e(value, ordinality) LOOP
      IF jsonb_typeof(q.j -> 'options') IS DISTINCT FROM 'array' OR jsonb_typeof(q.j -> 'question') IS DISTINCT FROM 'string'
         OR jsonb_typeof(q.j -> 'correct') IS DISTINCT FROM 'number' THEN
        RAISE EXCEPTION 'Pregunta % inválida', q.pos USING ERRCODE = '22023';
      END IF;
      v_opts := jsonb_array_length(q.j -> 'options');
      IF (q.j ->> 'correct')::numeric % 1 <> 0 OR (q.j ->> 'correct')::int NOT BETWEEN 0 AND v_opts - 1 THEN
        RAISE EXCEPTION 'La respuesta correcta de la pregunta % no coincide con sus opciones', q.pos USING ERRCODE = '22023';
      END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(q.j -> 'options') o WHERE jsonb_typeof(o) <> 'string' OR char_length(trim(o #>> '{}')) NOT BETWEEN 1 AND 200) THEN
        RAISE EXCEPTION 'Las opciones de la pregunta % deben ser texto de hasta 200 caracteres', q.pos USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.safety_questions (course_id, tenant_id, pos, question, options, correct_index)
      VALUES (v_id, p_tenant, q.pos::int, trim(q.j ->> 'question'), q.j -> 'options', (q.j ->> 'correct')::int);
    END LOOP;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p_tenant, auth.uid(), CASE WHEN p_id IS NULL THEN 'safety.course_created' ELSE 'safety.course_updated' END, 'safety_course', v_id::text,
          jsonb_build_object('title', trim(p_title), 'required', COALESCE(p_required, false)));
  RETURN v_id;
END;
$$;

-- Preguntas con su respuesta correcta, solo para quien edita.
CREATE FUNCTION public.course_questions_staff(p_course uuid)
RETURNS TABLE (pos int, question text, options jsonb, correct_index int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.safety_courses WHERE id = p_course;
  IF v_tenant IS NULL OR NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT q.pos, q.question, q.options, q.correct_index FROM public.safety_questions q WHERE q.course_id = p_course ORDER BY q.pos;
END;
$$;

-- Preguntas SIN respuesta correcta, para quien toma el curso.
CREATE FUNCTION public.course_questions_to_take(p_course uuid)
RETURNS TABLE (pos int, question text, options jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_tenant uuid;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.safety_courses WHERE id = p_course AND active;
  IF v_tenant IS NULL OR NOT public.is_external_of_tenant(v_tenant) THEN
    RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY SELECT q.pos, q.question, q.options FROM public.safety_questions q WHERE q.course_id = p_course ORDER BY q.pos;
END;
$$;

-- ---------------------------------------------------------------------------
-- Tomar un curso (calificación en el servidor)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.submit_course_attempt(p_course uuid, p_answers int[])
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c public.safety_courses;
  v_user uuid := auth.uid();
  v_member uuid;
  n int;
  v_ok int;
  v_score int;
  v_passed boolean;
  v_exp date;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  SELECT * INTO c FROM public.safety_courses WHERE id = p_course AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Curso no disponible' USING ERRCODE = 'P0002'; END IF;
  SELECT m.id INTO v_member FROM public.external_members m JOIN public.external_companies ec ON ec.id = m.external_company_id
  WHERE m.tenant_id = c.tenant_id AND m.user_id = v_user AND m.status = 'active' AND ec.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
  ORDER BY m.created_at LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Curso no disponible' USING ERRCODE = 'P0002'; END IF;

  IF c.pass_score IS NULL THEN
    v_passed := true;
    v_score := NULL;
  ELSE
    -- Evita adivinar a base de intentos.
    IF (SELECT count(*) FROM public.safety_completions WHERE course_id = c.id AND user_id = v_user AND method = 'online' AND completed_at > now() - interval '24 hours') >= 6 THEN
      RAISE EXCEPTION 'Llegaste al máximo de intentos de hoy. Inténtalo mañana.' USING ERRCODE = '55000';
    END IF;
    SELECT count(*) INTO n FROM public.safety_questions WHERE course_id = c.id;
    IF p_answers IS NULL OR cardinality(p_answers) <> n THEN RAISE EXCEPTION 'Responde todas las preguntas' USING ERRCODE = '22023'; END IF;
    SELECT count(*) INTO v_ok FROM public.safety_questions q WHERE q.course_id = c.id AND p_answers[q.pos] = q.correct_index;
    v_score := round(100.0 * v_ok / n)::int;
    v_passed := v_score >= c.pass_score;
  END IF;
  v_exp := CASE WHEN v_passed AND c.validity_months IS NOT NULL THEN (current_date + make_interval(months => c.validity_months))::date END;

  INSERT INTO public.safety_completions (tenant_id, course_id, user_id, member_id, method, score, passed, expires_at)
  VALUES (c.tenant_id, c.id, v_user, v_member, 'online', v_score, v_passed, v_exp);
  RETURN jsonb_build_object('passed', v_passed, 'score', v_score, 'expires_at', v_exp);
END;
$$;

-- Inducción presencial: la registra el personal.
CREATE FUNCTION public.record_course_completion(p_course uuid, p_member uuid, p_date date, p_note text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  c public.safety_courses;
  m public.external_members;
  v_id uuid;
  v_date date := COALESCE(p_date, current_date);
BEGIN
  SELECT * INTO c FROM public.safety_courses WHERE id = p_course;
  IF NOT FOUND OR NOT public.has_tenant_role(c.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Curso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO m FROM public.external_members WHERE id = p_member AND tenant_id = c.tenant_id AND status = 'active' AND role IN ('ext_admin', 'ext_technician');
  IF NOT FOUND THEN RAISE EXCEPTION 'Persona no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF v_date > current_date OR v_date < current_date - 1825 THEN RAISE EXCEPTION 'Fecha inválida' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.safety_completions (tenant_id, course_id, user_id, member_id, method, passed, completed_at, expires_at, recorded_by, note)
  VALUES (c.tenant_id, c.id, m.user_id, m.id, 'in_person', true, v_date::timestamptz,
          CASE WHEN c.validity_months IS NOT NULL THEN (v_date + make_interval(months => c.validity_months))::date END,
          auth.uid(), left(trim(coalesce(p_note, '')), 300))
  RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (c.tenant_id, auth.uid(), 'safety.completion_recorded', 'safety_course', c.id::text, jsonb_build_object('member', m.id, 'date', v_date));
  RETURN v_id;
END;
$$;

-- Mis cursos y su estado (persona externa).
CREATE FUNCTION public.my_safety_status(p_tenant uuid)
RETURNS TABLE (course_id uuid, title text, description text, required boolean, validity_months int, has_quiz boolean,
               state text, completed_at timestamptz, expires_at date, attempts_today int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_external_of_tenant(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT c.id, c.title, c.description, c.required, c.validity_months, c.pass_score IS NOT NULL,
         s.state, s.completed_at, s.expires_at,
         (SELECT count(*)::int FROM public.safety_completions x WHERE x.course_id = c.id AND x.user_id = auth.uid() AND x.method = 'online' AND x.completed_at > now() - interval '24 hours')
  FROM public.safety_courses c
  CROSS JOIN LATERAL public.course_status_for(c.id, auth.uid()) s
  WHERE c.tenant_id = p_tenant AND c.active
  ORDER BY c.required DESC, c.title;
END;
$$;

-- Matriz de cumplimiento para el personal.
CREATE FUNCTION public.safety_overview(p_tenant uuid)
RETURNS TABLE (company_id uuid, company_name text, member_id uuid, member_name text, course_id uuid, course_title text,
               required boolean, state text, expires_at date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_tenant_member(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT ec.id, ec.name, m.id, COALESCE(NULLIF(p.full_name, ''), p.email), c.id, c.title, c.required, s.state, s.expires_at
  FROM public.external_members m
  JOIN public.external_companies ec ON ec.id = m.external_company_id AND ec.status = 'active'
  JOIN public.profiles p ON p.id = m.user_id
  JOIN public.safety_courses c ON c.tenant_id = m.tenant_id AND c.active
  CROSS JOIN LATERAL public.course_status_for(c.id, m.user_id) s
  WHERE m.tenant_id = p_tenant AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
  ORDER BY ec.name, 4, c.title;
END;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de trabajo: funciones
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.set_work_permit_kinds(p_request uuid, p_kinds text[])
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests; v_kinds text[];
BEGIN
  SELECT * INTO w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Solicitud no encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF w.status NOT IN ('open', 'assigned', 'rework') THEN RAISE EXCEPTION 'Ya no se pueden cambiar los permisos requeridos' USING ERRCODE = '55000'; END IF;
  v_kinds := COALESCE((SELECT array_agg(DISTINCT k ORDER BY k) FROM unnest(COALESCE(p_kinds, ARRAY[]::text[])) k), ARRAY[]::text[]);
  IF NOT (v_kinds <@ ARRAY['height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other']) THEN
    RAISE EXCEPTION 'Tipo de permiso inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE public.work_requests SET permit_kinds = v_kinds, updated_at = now() WHERE id = w.id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'safety.permits_required', 'work_request', w.id::text, jsonb_build_object('kinds', v_kinds));
END;
$$;

CREATE FUNCTION public.request_work_permit(p_request uuid, p_kind text, p_hazards text, p_measures text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE w public.work_requests; v_id uuid;
BEGIN
  w := public.work_for_assignee(p_request);
  IF w.status NOT IN ('assigned', 'in_progress', 'rework') THEN RAISE EXCEPTION 'No puedes pedir permisos en este estado' USING ERRCODE = '55000'; END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('height', 'confined_space', 'hot_work', 'electrical', 'excavation', 'other') THEN
    RAISE EXCEPTION 'Tipo de permiso inválido' USING ERRCODE = '22023';
  END IF;
  IF char_length(trim(coalesce(p_hazards, ''))) < 5 OR char_length(trim(coalesce(p_measures, ''))) < 5 THEN
    RAISE EXCEPTION 'Describe los riesgos y las medidas de control' USING ERRCODE = '22023';
  END IF;
  -- Un permiso aprobado que ya venció se cierra para poder pedir otro.
  UPDATE public.work_permits SET status = 'closed', closed_at = now()
   WHERE request_id = w.id AND kind = p_kind AND status = 'approved' AND valid_until <= now();
  IF EXISTS (SELECT 1 FROM public.work_permits WHERE request_id = w.id AND kind = p_kind AND status IN ('requested', 'approved')) THEN
    RAISE EXCEPTION 'Ya hay un permiso de este tipo en curso' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.work_permits (tenant_id, request_id, kind, hazards, measures, requested_by)
  VALUES (w.tenant_id, w.id, p_kind, trim(p_hazards), trim(p_measures), auth.uid())
  RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (w.tenant_id, auth.uid(), 'safety.permit_requested', 'work_permit', v_id::text, jsonb_build_object('request', w.id, 'kind', p_kind));
  PERFORM public.work_notify_staff(w.tenant_id, 'Permiso de trabajo por revisar: ' || w.title, 'Un técnico pidió un permiso.', w.id);
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.review_work_permit(p_permit uuid, p_approve boolean, p_note text, p_hours int DEFAULT 12)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.work_permits; w public.work_requests; v_user uuid;
BEGIN
  SELECT * INTO p FROM public.work_permits WHERE id = p_permit FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(p.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Permiso no encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF p.status <> 'requested' THEN RAISE EXCEPTION 'Este permiso ya fue revisado' USING ERRCODE = '55000'; END IF;
  IF p_approve IS NULL THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF p_approve THEN
    IF p_hours IS NULL OR p_hours NOT BETWEEN 1 AND 168 THEN RAISE EXCEPTION 'La vigencia debe ser de 1 a 168 horas' USING ERRCODE = '22023'; END IF;
    UPDATE public.work_permits SET status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(), review_note = left(trim(coalesce(p_note, '')), 500),
      valid_from = now(), valid_until = now() + make_interval(hours => p_hours) WHERE id = p.id;
  ELSE
    IF char_length(trim(coalesce(p_note, ''))) < 3 THEN RAISE EXCEPTION 'Indica el motivo del rechazo' USING ERRCODE = '22023'; END IF;
    UPDATE public.work_permits SET status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), review_note = left(trim(p_note), 500) WHERE id = p.id;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (p.tenant_id, auth.uid(), CASE WHEN p_approve THEN 'safety.permit_approved' ELSE 'safety.permit_rejected' END, 'work_permit', p.id::text,
          jsonb_build_object('request', p.request_id, 'kind', p.kind));
  SELECT * INTO w FROM public.work_requests WHERE id = p.request_id;
  SELECT m.user_id INTO v_user FROM public.external_members m WHERE m.id = w.assigned_member_id;
  IF v_user IS NOT NULL THEN
    PERFORM public.notify(p.tenant_id, v_user, 'work', CASE WHEN p_approve THEN 'Permiso aprobado: ' ELSE 'Permiso rechazado: ' END || w.title, '', 'work', w.id);
  END IF;
END;
$$;

-- Lo cierra el personal o quien tiene asignado el trabajo (si no se había aprobado, se cancela).
CREATE FUNCTION public.close_work_permit(p_permit uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE p public.work_permits; w public.work_requests; v_staff boolean; v_assignee boolean;
BEGIN
  SELECT * INTO p FROM public.work_permits WHERE id = p_permit FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permiso no encontrado' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO w FROM public.work_requests WHERE id = p.request_id;
  v_staff := public.has_tenant_role(p.tenant_id, ARRAY['admin', 'coordinator']);
  v_assignee := EXISTS (SELECT 1 FROM public.external_members m WHERE m.id = w.assigned_member_id AND m.user_id = auth.uid() AND m.status = 'active');
  IF NOT (v_staff OR v_assignee) THEN RAISE EXCEPTION 'Permiso no encontrado' USING ERRCODE = 'P0002'; END IF;
  IF p.status = 'approved' THEN
    UPDATE public.work_permits SET status = 'closed', closed_at = now() WHERE id = p.id;
  ELSIF p.status = 'requested' THEN
    UPDATE public.work_permits SET status = 'canceled', closed_at = now() WHERE id = p.id;
  ELSE
    RAISE EXCEPTION 'Este permiso ya no está activo' USING ERRCODE = '55000';
  END IF;
END;
$$;

-- Entrada: además de Apto, exige los permisos requeridos aprobados y vigentes.
CREATE OR REPLACE FUNCTION public.work_check_in(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_at timestamptz;
  v_missing text;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.check_in_at IS NOT NULL THEN RETURN; END IF; -- ya registrada (reintento)
  IF w.status <> 'assigned' THEN RAISE EXCEPTION 'No puedes registrar entrada en este estado' USING ERRCODE = '55000'; END IF;
  IF NOT public.member_is_apt(w.tenant_id, w.external_company_id, w.assigned_member_id) THEN
    RAISE EXCEPTION 'No puedes iniciar: tienes documentos o cursos obligatorios vencidos o faltantes (no eres Apto)' USING ERRCODE = '55000';
  END IF;
  SELECT string_agg(k, ', ') INTO v_missing FROM unnest(w.permit_kinds) k
  WHERE NOT EXISTS (
    SELECT 1 FROM public.work_permits p
    WHERE p.request_id = w.id AND p.kind = k AND p.status = 'approved' AND p.valid_from <= now() AND p.valid_until > now()
  );
  IF v_missing IS NOT NULL THEN
    RAISE EXCEPTION 'Falta un permiso de trabajo aprobado y vigente (%)', v_missing USING ERRCODE = '55000';
  END IF;
  v_at := greatest(public.work_bounded_time(p_at), w.assigned_at);
  UPDATE public.work_requests SET status = 'in_progress', check_in_at = v_at, updated_at = now() WHERE id = w.id;
  PERFORM public.work_log(w.id, w.tenant_id, 'check_in', p_lat, p_lng, '', p_at);
END;
$$;

-- Salida: los permisos aprobados se cierran solos.
CREATE OR REPLACE FUNCTION public.work_check_out(p_request uuid, p_lat double precision, p_lng double precision, p_at timestamptz DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w public.work_requests;
  v_at timestamptz;
BEGIN
  w := public.work_for_assignee(p_request);
  PERFORM public.work_check_geo(p_lat, p_lng);
  IF w.check_out_at IS NOT NULL THEN RETURN; END IF; -- ya registrada (reintento)
  IF w.status <> 'in_progress' THEN RAISE EXCEPTION 'No puedes registrar salida en este estado' USING ERRCODE = '55000'; END IF;
  v_at := greatest(public.work_bounded_time(p_at), w.check_in_at);
  UPDATE public.work_requests SET check_out_at = v_at, updated_at = now() WHERE id = w.id;
  UPDATE public.work_permits SET status = 'closed', closed_at = now() WHERE request_id = w.id AND status IN ('approved', 'requested');
  PERFORM public.work_log(w.id, w.tenant_id, 'check_out', p_lat, p_lng, '', p_at);
END;
$$;

-- ---------------------------------------------------------------------------
-- Pase de acceso
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.my_access_pass()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_code text;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.external_members m JOIN public.external_companies c ON c.id = m.external_company_id
    WHERE m.user_id = auth.uid() AND m.status = 'active' AND c.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.access_passes (user_id, code) VALUES (auth.uid(), upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)))
  ON CONFLICT (user_id) DO NOTHING;
  SELECT code INTO v_code FROM public.access_passes WHERE user_id = auth.uid();
  RETURN v_code;
END;
$$;

-- Si se pierde o se comparte el código, se cambia por uno nuevo.
CREATE FUNCTION public.rotate_my_access_pass()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM public.my_access_pass();
  UPDATE public.access_passes SET code = upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)), created_at = now() WHERE user_id = auth.uid();
  RETURN (SELECT code FROM public.access_passes WHERE user_id = auth.uid());
END;
$$;

-- p_action: 'check' (solo consulta), 'entry' o 'exit' (registran en la bitácora).
CREATE FUNCTION public.verify_access_pass(p_tenant uuid, p_code text, p_action text DEFAULT 'check')
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Fa-f]', '', 'g'));
  v_user uuid;
  m public.external_members;
  v_company text;
  v_name text;
  v_apt boolean;
  v_issues jsonb;
  v_allowed boolean;
BEGIN
  IF NOT public.is_tenant_member(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  IF p_action NOT IN ('check', 'entry', 'exit') THEN RAISE EXCEPTION 'Acción inválida' USING ERRCODE = '22023'; END IF;
  IF p_action <> 'check' AND NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para registrar accesos' USING ERRCODE = '42501';
  END IF;
  -- Freno a quien prueba códigos al azar.
  IF (SELECT count(*) FROM public.access_events WHERE tenant_id = p_tenant AND created_by = auth.uid() AND kind = 'invalid' AND created_at > now() - interval '10 minutes') >= 10 THEN
    RAISE EXCEPTION 'Demasiados códigos inválidos. Espera unos minutos.' USING ERRCODE = '55000';
  END IF;

  SELECT user_id INTO v_user FROM public.access_passes WHERE code = v_code;
  IF v_user IS NOT NULL THEN
    SELECT m2.* INTO m FROM public.external_members m2 JOIN public.external_companies c ON c.id = m2.external_company_id
    WHERE m2.user_id = v_user AND m2.tenant_id = p_tenant AND m2.status = 'active' AND c.status = 'active' AND m2.role IN ('ext_admin', 'ext_technician')
    ORDER BY m2.created_at LIMIT 1;
  END IF;
  IF v_user IS NULL OR m.id IS NULL THEN
    INSERT INTO public.access_events (tenant_id, kind, created_by) VALUES (p_tenant, 'invalid', auth.uid());
    RETURN jsonb_build_object('found', false);
  END IF;

  SELECT c.name INTO v_company FROM public.external_companies c WHERE c.id = m.external_company_id;
  SELECT COALESCE(NULLIF(p.full_name, ''), p.email) INTO v_name FROM public.profiles p WHERE p.id = v_user;
  v_apt := public.member_is_apt(p_tenant, m.external_company_id, m.id);
  SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) INTO v_issues FROM (
    SELECT 'document' AS kind, i.type_name AS name, i.state
      FROM public.compliance_items(p_tenant) i
      WHERE i.company_id = m.external_company_id AND (i.member_id IS NULL OR i.member_id = m.id) AND i.state NOT IN ('valid', 'expiring')
    UNION ALL
    SELECT 'course', g.title, g.state FROM public.member_course_gaps(p_tenant, m.id) g
  ) x;

  v_allowed := CASE p_action WHEN 'entry' THEN v_apt ELSE true END;
  IF p_action = 'entry' THEN
    INSERT INTO public.access_events (tenant_id, user_id, member_id, company_id, kind, created_by)
    VALUES (p_tenant, v_user, m.id, m.external_company_id, CASE WHEN v_apt THEN 'entry' ELSE 'denied' END, auth.uid());
  ELSIF p_action = 'exit' THEN
    INSERT INTO public.access_events (tenant_id, user_id, member_id, company_id, kind, created_by)
    VALUES (p_tenant, v_user, m.id, m.external_company_id, 'exit', auth.uid());
  END IF;
  RETURN jsonb_build_object('found', true, 'member_id', m.id, 'name', v_name, 'company', v_company, 'role', m.role,
                            'apt', v_apt, 'allowed', v_allowed, 'action', p_action, 'issues', v_issues);
END;
$$;

CREATE FUNCTION public.list_access_events(p_tenant uuid, p_limit int DEFAULT 50)
RETURNS TABLE (id uuid, kind text, person text, company text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.is_tenant_member(p_tenant) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
  SELECT e.id, e.kind, COALESCE(NULLIF(p.full_name, ''), p.email), c.name, e.created_at
  FROM public.access_events e
  LEFT JOIN public.profiles p ON p.id = e.user_id
  LEFT JOIN public.external_companies c ON c.id = e.company_id
  WHERE e.tenant_id = p_tenant AND e.kind <> 'invalid'
  ORDER BY e.created_at DESC
  LIMIT least(greatest(COALESCE(p_limit, 50), 1), 200);
END;
$$;

-- ---------------------------------------------------------------------------
-- Permisos de ejecución
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.course_status_for(uuid, uuid), public.member_course_gaps(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION
  public.save_safety_course(uuid, uuid, text, text, text, int, int, boolean, boolean, jsonb),
  public.course_questions_staff(uuid), public.course_questions_to_take(uuid),
  public.submit_course_attempt(uuid, int[]), public.record_course_completion(uuid, uuid, date, text),
  public.my_safety_status(uuid), public.safety_overview(uuid),
  public.set_work_permit_kinds(uuid, text[]), public.request_work_permit(uuid, text, text, text),
  public.review_work_permit(uuid, boolean, text, int), public.close_work_permit(uuid),
  public.my_access_pass(), public.rotate_my_access_pass(),
  public.verify_access_pass(uuid, text, text), public.list_access_events(uuid, int)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION
  public.save_safety_course(uuid, uuid, text, text, text, int, int, boolean, boolean, jsonb),
  public.course_questions_staff(uuid), public.course_questions_to_take(uuid),
  public.submit_course_attempt(uuid, int[]), public.record_course_completion(uuid, uuid, date, text),
  public.my_safety_status(uuid), public.safety_overview(uuid),
  public.set_work_permit_kinds(uuid, text[]), public.request_work_permit(uuid, text, text, text),
  public.review_work_permit(uuid, boolean, text, int), public.close_work_permit(uuid),
  public.my_access_pass(), public.rotate_my_access_pass(),
  public.verify_access_pass(uuid, text, text), public.list_access_events(uuid, int)
  TO authenticated;

-- Retención: la bitácora de accesos (quién entró y cuándo) se conserva 1 año; los intentos con código inválido, 30 días.
CREATE OR REPLACE FUNCTION public.retention_cleanup()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n_notif int; n_events int; n_outbox int; n_rate int; n_inv int; n_access int;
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

  RETURN jsonb_build_object('notifications', n_notif, 'qss_events', n_events, 'qss_outbox', n_outbox,
                            'rate_limits', n_rate, 'invitations', n_inv, 'access_events', n_access);
END $$;

-- ===== 20261213000011_profile.sql =====
-- Fase 9: perfil completo (datos personales, contacto de emergencia, foto).
-- El correo y la identidad nunca se editan desde el perfil; todo pasa por funciones.

ALTER TABLE public.profiles
  ADD COLUMN phone           text NOT NULL DEFAULT '' CHECK (phone ~ '^[0-9 +().-]{0,40}$'),
  ADD COLUMN job_title       text NOT NULL DEFAULT '' CHECK (char_length(job_title) <= 80),
  ADD COLUMN emergency_name  text NOT NULL DEFAULT '' CHECK (char_length(emergency_name) <= 120),
  ADD COLUMN emergency_phone text NOT NULL DEFAULT '' CHECK (emergency_phone ~ '^[0-9 +().-]{0,40}$'),
  ADD COLUMN avatar_path     text NOT NULL DEFAULT '' CHECK (char_length(avatar_path) <= 200);

-- Sin escritura directa: antes la política permitía cambiar toda la fila (incluido el correo).
-- Lectura por columnas: los compañeros ven nombre, puesto, teléfono y foto, nunca el contacto de emergencia.
REVOKE ALL ON public.profiles FROM authenticated;
GRANT SELECT (id, email, full_name, phone, job_title, avatar_path, created_at, updated_at)
  ON public.profiles TO authenticated;
DROP POLICY profiles_update_own ON public.profiles;

-- Mi perfil completo (incluye contacto de emergencia: solo el propio usuario).
CREATE FUNCTION public.my_profile()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN (SELECT jsonb_build_object(
    'id', p.id, 'email', p.email, 'full_name', p.full_name, 'phone', p.phone, 'job_title', p.job_title,
    'emergency_name', p.emergency_name,
    'emergency_phone', p.emergency_phone, 'avatar_path', p.avatar_path)
    FROM public.profiles p WHERE p.id = v_uid);
END $$;

CREATE FUNCTION public.update_my_profile(
  p_full_name text, p_phone text, p_job_title text, p_emergency_name text, p_emergency_phone text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_name text := btrim(COALESCE(p_full_name, ''));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF char_length(v_name) NOT BETWEEN 2 AND 120 THEN
    RAISE EXCEPTION 'El nombre debe tener entre 2 y 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  -- Las restricciones CHECK de la tabla validan el resto de campos.
  UPDATE public.profiles SET
    full_name = v_name,
    phone = btrim(COALESCE(p_phone, '')),
    job_title = btrim(COALESCE(p_job_title, '')),
    emergency_name = btrim(COALESCE(p_emergency_name, '')),
    emergency_phone = btrim(COALESCE(p_emergency_phone, ''))
  WHERE id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Perfil no encontrado' USING ERRCODE = 'P0002'; END IF;
END $$;

-- La foto vive en el bucket privado `avatars`, en la carpeta del propio usuario: <usuario>/<archivo>.
-- Devuelve la ruta anterior para que el cliente borre el archivo viejo. '' quita la foto.
CREATE FUNCTION public.set_my_avatar(p_path text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_old text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF p_path IS NULL THEN RAISE EXCEPTION 'Ruta inválida' USING ERRCODE = '22023'; END IF;
  IF p_path <> '' THEN
    IF p_path !~ ('^' || v_uid::text || '/[A-Za-z0-9._-]{1,80}$') THEN
      RAISE EXCEPTION 'Ruta de foto inválida' USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'avatars' AND o.name = p_path) THEN
      RAISE EXCEPTION 'La foto no se subió' USING ERRCODE = '22023';
    END IF;
  END IF;
  SELECT avatar_path INTO v_old FROM public.profiles WHERE id = v_uid FOR UPDATE;
  UPDATE public.profiles SET avatar_path = p_path WHERE id = v_uid;
  RETURN COALESCE(v_old, '');
END $$;

-- Almacenamiento (privado, solo imágenes, 2 MB).
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('avatars', 'avatars', false, 2097152, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 2097152,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- Subir y borrar: solo en la carpeta propia. Sin UPDATE: cada foto es un archivo nuevo.
CREATE POLICY avatars_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avatars' AND split_part(name, '/', 1) = auth.uid()::text AND name !~ '/.*/');
CREATE POLICY avatars_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'avatars' AND split_part(name, '/', 1) = auth.uid()::text);
-- Ver: la propia carpeta, o la foto de alguien cuyo perfil puedo ver (misma empresa; lo decide RLS de profiles).
CREATE POLICY avatars_select ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (
      split_part(name, '/', 1) = auth.uid()::text
      OR EXISTS (SELECT 1 FROM public.profiles p WHERE p.avatar_path = storage.objects.name)
    )
  );

REVOKE ALL ON FUNCTION public.my_profile(), public.set_my_avatar(text),
  public.update_my_profile(text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_profile(), public.set_my_avatar(text),
  public.update_my_profile(text, text, text, text, text) TO authenticated;

-- ===== 20261213000012_account_deletion.sql =====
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

-- ===== 20261213000013_profile_card.sql =====
-- Fase 9 (C): especialidades y experiencia en el perfil, preferencias de aviso por categoría
-- y ficha del técnico para la empresa que contrata.

-- ---------------------------------------------------------------------------
-- Perfil: especialidades y años de experiencia
-- ---------------------------------------------------------------------------
ALTER TABLE public.profiles
  ADD COLUMN skills           text[] NOT NULL DEFAULT '{}' CHECK (cardinality(skills) <= 10),
  ADD COLUMN years_experience smallint CHECK (years_experience BETWEEN 0 AND 60);
GRANT SELECT (skills, years_experience) ON public.profiles TO authenticated;

DROP FUNCTION public.update_my_profile(text, text, text, text, text);
CREATE FUNCTION public.update_my_profile(
  p_full_name text, p_phone text, p_job_title text, p_emergency_name text, p_emergency_phone text,
  p_skills text[], p_years int
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := btrim(COALESCE(p_full_name, ''));
  v_skills text[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF char_length(v_name) NOT BETWEEN 2 AND 120 THEN
    RAISE EXCEPTION 'El nombre debe tener entre 2 y 120 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF p_years IS NOT NULL AND p_years NOT BETWEEN 0 AND 60 THEN
    RAISE EXCEPTION 'Los años de experiencia van de 0 a 60.' USING ERRCODE = '22023';
  END IF;
  -- Limpia espacios, descarta vacías y repetidas (sin distinguir mayúsculas), conserva el orden.
  SELECT COALESCE(array_agg(s ORDER BY ord), '{}') INTO v_skills FROM (
    SELECT DISTINCT ON (lower(s)) s, ord FROM (
      SELECT btrim(x) AS s, ord FROM unnest(COALESCE(p_skills, '{}')) WITH ORDINALITY AS t(x, ord)
    ) a WHERE s <> '' ORDER BY lower(s), ord
  ) b;
  IF cardinality(v_skills) > 10 THEN RAISE EXCEPTION 'Máximo 10 especialidades.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_skills) x WHERE char_length(x) > 40) THEN
    RAISE EXCEPTION 'Cada especialidad admite hasta 40 caracteres.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles SET
    full_name = v_name,
    phone = btrim(COALESCE(p_phone, '')),
    job_title = btrim(COALESCE(p_job_title, '')),
    emergency_name = btrim(COALESCE(p_emergency_name, '')),
    emergency_phone = btrim(COALESCE(p_emergency_phone, '')),
    skills = v_skills,
    years_experience = p_years
  WHERE id = v_uid;
  IF NOT FOUND THEN RAISE EXCEPTION 'Perfil no encontrado' USING ERRCODE = 'P0002'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.my_profile()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN (SELECT jsonb_build_object(
    'id', p.id, 'email', p.email, 'full_name', p.full_name, 'phone', p.phone, 'job_title', p.job_title,
    'emergency_name', p.emergency_name, 'emergency_phone', p.emergency_phone, 'avatar_path', p.avatar_path,
    'skills', to_jsonb(p.skills), 'years_experience', p.years_experience)
    FROM public.profiles p WHERE p.id = v_uid);
END $$;

REVOKE ALL ON FUNCTION public.update_my_profile(text, text, text, text, text, text[], int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_profile(text, text, text, text, text, text[], int) TO authenticated;

-- ---------------------------------------------------------------------------
-- Preferencias de aviso: correo, push y categorías silenciadas.
-- Silenciar una categoría solo apaga correo y push; el aviso sigue en la campana de la app.
-- ---------------------------------------------------------------------------
ALTER TABLE public.notification_preferences
  ADD COLUMN push_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN muted_kinds  text[] NOT NULL DEFAULT '{}'
    CHECK (muted_kinds <@ ARRAY['message', 'announcement', 'document_review', 'document_alert', 'work']);

CREATE OR REPLACE FUNCTION public.notify(
  p_tenant uuid, p_user uuid, p_kind text, p_title text, p_body text, p_target text, p_entity uuid
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO public.notifications (tenant_id, user_id, kind, title, body, target, entity_id, email_state, push_state)
  SELECT p_tenant, p_user, p_kind, left(p_title, 160), left(coalesce(p_body, ''), 300), p_target, p_entity,
    CASE WHEN COALESCE(pr.email_enabled, true) AND NOT COALESCE(p_kind = ANY (pr.muted_kinds), false)
         THEN 'pending' ELSE 'skipped' END,
    CASE WHEN COALESCE(pr.push_enabled, true) AND NOT COALESCE(p_kind = ANY (pr.muted_kinds), false)
              AND EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = p_user)
         THEN 'pending' ELSE 'skipped' END
  FROM (SELECT 1) one
  LEFT JOIN public.notification_preferences pr ON pr.user_id = p_user;
$$;
REVOKE ALL ON FUNCTION public.notify(uuid, uuid, text, text, text, text, uuid) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Ficha del técnico (para el personal de la empresa y el responsable de su proveedor).
-- No incluye el contacto de emergencia: ese dato es solo de su dueño.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.technician_card(p_tenant uuid, p_member uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  m record;
  v_works boolean;
BEGIN
  SELECT em.id, em.user_id, em.role, em.status, em.external_company_id AS company_id, c.name AS company_name
    INTO m
    FROM public.external_members em
    JOIN public.external_companies c ON c.id = em.external_company_id
   WHERE em.id = p_member AND em.tenant_id = p_tenant;
  -- COALESCE: external_role devuelve NULL para quien no es del proveedor, y NOT (false OR NULL) sería NULL (= pasaría).
  IF NOT FOUND OR NOT (
       public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer'])
       OR COALESCE(public.external_role(m.company_id) = 'ext_admin', false)
     ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  v_works := m.role IN ('ext_admin', 'ext_technician');
  RETURN jsonb_build_object(
    'member', jsonb_build_object('id', m.id, 'role', m.role, 'status', m.status, 'company_id', m.company_id, 'company_name', m.company_name),
    'profile', (SELECT jsonb_build_object('full_name', p.full_name, 'email', p.email, 'phone', p.phone, 'job_title', p.job_title,
                  'avatar_path', p.avatar_path, 'skills', to_jsonb(p.skills), 'years_experience', p.years_experience)
                FROM public.profiles p WHERE p.id = m.user_id),
    'apt', CASE WHEN v_works THEN public.member_is_apt(p_tenant, m.company_id, m.id) ELSE NULL END,
    'documents', CASE WHEN v_works THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('type_name', i.type_name, 'state', i.state, 'expires_on', i.expires_on) ORDER BY i.type_name)
        FROM public.compliance_items(p_tenant) i WHERE i.company_id = m.company_id AND i.member_id = m.id), '[]'::jsonb)
      ELSE '[]'::jsonb END,
    'courses', CASE WHEN v_works THEN COALESCE((
        SELECT jsonb_agg(jsonb_build_object('title', c.title, 'required', c.required, 'state', s.state, 'expires_at', s.expires_at)
                         ORDER BY c.required DESC, c.title)
        FROM public.safety_courses c
        CROSS JOIN LATERAL public.course_status_for(c.id, m.user_id) s
        WHERE c.tenant_id = p_tenant AND c.active), '[]'::jsonb)
      ELSE '[]'::jsonb END
  );
END $$;
REVOKE ALL ON FUNCTION public.technician_card(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.technician_card(uuid, uuid) TO authenticated;

-- ===== 20261213000014_ratings.sql =====
-- Fase 10: evaluación de proveedores. Una evaluación por trabajo completado, hecha por el personal.
-- Sin acceso directo a la tabla: todo pasa por funciones.

CREATE TABLE public.work_ratings (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  work_request_id      uuid NOT NULL UNIQUE REFERENCES public.work_requests(id) ON DELETE CASCADE,
  quality              smallint NOT NULL CHECK (quality BETWEEN 1 AND 5),
  punctuality          smallint NOT NULL CHECK (punctuality BETWEEN 1 AND 5),
  safety               smallint NOT NULL CHECK (safety BETWEEN 1 AND 5),
  comment              text NOT NULL DEFAULT '' CHECK (char_length(comment) <= 1000),
  rated_by             uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_work_ratings_company ON public.work_ratings(tenant_id, external_company_id, created_at DESC);
ALTER TABLE public.work_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_ratings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_ratings FROM PUBLIC, anon, authenticated;

-- Califica (o corrige) un trabajo completado. Solo admin y coordinador.
CREATE FUNCTION public.rate_work(p_request uuid, p_quality int, p_punctuality int, p_safety int, p_comment text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w record;
  v_id uuid;
  v_comment text := btrim(COALESCE(p_comment, ''));
  v_new boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, title, status INTO w FROM public.work_requests WHERE id = p_request;
  IF NOT FOUND OR NOT public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para evaluar este trabajo' USING ERRCODE = '42501';
  END IF;
  IF w.status <> 'completed' THEN RAISE EXCEPTION 'Solo se evalúan trabajos completados' USING ERRCODE = '22023'; END IF;
  IF COALESCE(p_quality, 0) NOT BETWEEN 1 AND 5 OR COALESCE(p_punctuality, 0) NOT BETWEEN 1 AND 5 OR COALESCE(p_safety, 0) NOT BETWEEN 1 AND 5 THEN
    RAISE EXCEPTION 'Las calificaciones van de 1 a 5' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_comment) > 1000 THEN RAISE EXCEPTION 'El comentario admite hasta 1000 caracteres' USING ERRCODE = '22023'; END IF;
  SELECT NOT EXISTS (SELECT 1 FROM public.work_ratings WHERE work_request_id = p_request) INTO v_new;
  INSERT INTO public.work_ratings (tenant_id, external_company_id, work_request_id, quality, punctuality, safety, comment, rated_by)
  VALUES (w.tenant_id, w.external_company_id, p_request, p_quality, p_punctuality, p_safety, v_comment, auth.uid())
  ON CONFLICT (work_request_id) DO UPDATE SET quality = EXCLUDED.quality, punctuality = EXCLUDED.punctuality,
    safety = EXCLUDED.safety, comment = EXCLUDED.comment, rated_by = EXCLUDED.rated_by, updated_at = now()
  RETURNING id INTO v_id;
  IF v_new THEN
    PERFORM public.notify(w.tenant_id, m.user_id, 'work', 'Nueva evaluación: ' || w.title, '', 'work', p_request)
      FROM public.external_members m
     WHERE m.external_company_id = w.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
  END IF;
  RETURN v_id;
END $$;

-- Trabajos completados que aún no tienen evaluación.
CREATE FUNCTION public.unrated_work(p_tenant uuid)
RETURNS TABLE (request_id uuid, title text, company_id uuid, company_name text, completed_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT w.id, w.title, c.id, c.name, w.completed_at
    FROM public.work_requests w JOIN public.external_companies c ON c.id = w.external_company_id
   WHERE w.tenant_id = p_tenant AND w.status = 'completed'
     AND NOT EXISTS (SELECT 1 FROM public.work_ratings r WHERE r.work_request_id = w.id)
   ORDER BY w.completed_at DESC NULLS LAST;
END $$;

-- Promedios por proveedor (todo el personal) o solo el propio (responsable del proveedor).
CREATE FUNCTION public.rating_summary(p_tenant uuid)
RETURNS TABLE (company_id uuid, company_name text, ratings int, quality numeric, punctuality numeric, safety numeric, overall numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_staff boolean := public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer']);
BEGIN
  IF NOT v_staff AND NOT EXISTS (
    SELECT 1 FROM public.external_members m WHERE m.tenant_id = p_tenant AND m.user_id = auth.uid() AND m.role = 'ext_admin' AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.id, c.name, count(r.id)::int,
         round(avg(r.quality), 2), round(avg(r.punctuality), 2), round(avg(r.safety), 2),
         round(avg((r.quality + r.punctuality + r.safety) / 3.0), 2)
    FROM public.external_companies c
    JOIN public.work_ratings r ON r.external_company_id = c.id
   WHERE c.tenant_id = p_tenant AND (v_staff OR COALESCE(public.external_role(c.id) = 'ext_admin', false))
   GROUP BY c.id, c.name
   ORDER BY round(avg((r.quality + r.punctuality + r.safety) / 3.0), 2) DESC, c.name;
END $$;

-- Historial de evaluaciones (más recientes primero); p_company NULL = todos los visibles.
CREATE FUNCTION public.list_work_ratings(p_tenant uuid, p_company uuid DEFAULT NULL)
RETURNS TABLE (id uuid, request_id uuid, title text, company_id uuid, company_name text, quality int, punctuality int, safety int, comment text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_staff boolean := public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer']);
BEGIN
  IF NOT v_staff AND NOT EXISTS (
    SELECT 1 FROM public.external_members m WHERE m.tenant_id = p_tenant AND m.user_id = auth.uid() AND m.role = 'ext_admin' AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, w.id, w.title, c.id, c.name, r.quality::int, r.punctuality::int, r.safety::int, r.comment, r.created_at
    FROM public.work_ratings r
    JOIN public.work_requests w ON w.id = r.work_request_id
    JOIN public.external_companies c ON c.id = r.external_company_id
   WHERE r.tenant_id = p_tenant AND (p_company IS NULL OR r.external_company_id = p_company)
     AND (v_staff OR COALESCE(public.external_role(c.id) = 'ext_admin', false))
   ORDER BY r.created_at DESC LIMIT 200;
END $$;

REVOKE ALL ON FUNCTION public.rate_work(uuid, int, int, int, text), public.unrated_work(uuid), public.rating_summary(uuid),
  public.list_work_ratings(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rate_work(uuid, int, int, int, text), public.unrated_work(uuid), public.rating_summary(uuid),
  public.list_work_ratings(uuid, uuid) TO authenticated;

-- ===== 20261213000015_course_alerts.sql =====
-- Fase 10: avisos de vencimiento de cursos de seguridad (30 días, 7 días y vencido).
-- Los genera el cron diario; es idempotente. Avisan al técnico y al responsable de su proveedor.

CREATE TABLE public.course_alerts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  completion_id  uuid NOT NULL REFERENCES public.safety_completions(id) ON DELETE CASCADE,
  kind           text NOT NULL CHECK (kind IN ('d30', 'd7', 'expired')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (completion_id, kind)
);
ALTER TABLE public.course_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_alerts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.course_alerts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.generate_course_alerts()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r record;
  v_n int := 0;
  v_rows int;
  v_title text;
  v_body text;
BEGIN
  FOR r IN
    WITH cur AS (
      -- Solo la última aprobación de cada persona y curso: una renovación reemplaza a la vencida.
      SELECT DISTINCT ON (x.course_id, x.user_id) x.id, x.tenant_id, x.course_id, x.user_id, x.expires_at
        FROM public.safety_completions x
       WHERE x.passed
       ORDER BY x.course_id, x.user_id, x.completed_at DESC, x.id
    )
    SELECT cur.id, cur.tenant_id, cur.user_id, cur.expires_at, c.title,
           CASE WHEN cur.expires_at < current_date THEN 'expired'
                WHEN cur.expires_at <= current_date + 7 THEN 'd7'
                WHEN cur.expires_at <= current_date + 30 THEN 'd30' END AS kind,
           COALESCE((SELECT p.full_name FROM public.profiles p WHERE p.id = cur.user_id), '') AS person
      FROM cur JOIN public.safety_courses c ON c.id = cur.course_id AND c.active
     WHERE cur.expires_at IS NOT NULL AND cur.expires_at <= current_date + 30
  LOOP
    INSERT INTO public.course_alerts (tenant_id, completion_id, kind) VALUES (r.tenant_id, r.id, r.kind)
    ON CONFLICT (completion_id, kind) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    CONTINUE WHEN v_rows = 0;
    v_n := v_n + 1;
    v_title := CASE r.kind WHEN 'expired' THEN 'Curso vencido: ' WHEN 'd7' THEN 'Curso por vencer (7 días): ' ELSE 'Curso por vencer (30 días): ' END || r.title;
    v_body := CASE WHEN r.person <> '' THEN r.person || ' · ' ELSE '' END ||
              CASE WHEN r.kind = 'expired' THEN 'venció el ' ELSE 'vence el ' END || to_char(r.expires_at, 'DD/MM/YYYY');
    -- La persona y los responsables activos de su proveedor (cada uno una sola vez).
    PERFORM public.notify(r.tenant_id, uid, 'document_alert', v_title, v_body, 'documents', r.id)
      FROM (
        SELECT r.user_id AS uid
        UNION
        SELECT lead.user_id
          FROM public.external_members me
          JOIN public.external_members lead ON lead.external_company_id = me.external_company_id
                                          AND lead.role = 'ext_admin' AND lead.status = 'active'
         WHERE me.user_id = r.user_id AND me.tenant_id = r.tenant_id AND me.status = 'active'
      ) recipients;
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.generate_course_alerts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.generate_course_alerts() TO service_role;

-- ===== 20261213000016_incidents.sql =====
-- Fase 10: incidentes y accidentes. Los reportan el personal y las personas de los proveedores;
-- el personal (admin/coordinador) los gestiona. Sin acceso directo a las tablas.

CREATE TABLE public.incidents (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid REFERENCES public.external_companies(id) ON DELETE SET NULL,
  work_request_id      uuid REFERENCES public.work_requests(id) ON DELETE SET NULL,
  reported_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind                 text NOT NULL CHECK (kind IN ('injury', 'near_miss', 'property_damage', 'environmental', 'other')),
  severity             text NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  title                text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  location             text NOT NULL DEFAULT '' CHECK (char_length(location) <= 200),
  occurred_at          timestamptz NOT NULL,
  status               text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'investigating', 'closed')),
  closed_at            timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_incidents_tenant ON public.incidents(tenant_id, status, created_at DESC);
CREATE INDEX idx_incidents_company ON public.incidents(external_company_id);

CREATE TABLE public.incident_updates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id  uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  author_id    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  kind         text NOT NULL CHECK (kind IN ('note', 'status')),
  body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_incident_updates_incident ON public.incident_updates(incident_id, created_at);

ALTER TABLE public.incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incidents FORCE ROW LEVEL SECURITY;
ALTER TABLE public.incident_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.incident_updates FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.incidents, public.incident_updates FROM PUBLIC, anon, authenticated;

-- ¿Quien llama puede ver este incidente? Personal: todos. Responsable del proveedor: los de su proveedor.
-- Resto de personas del proveedor: solo los que reportaron ellas.
CREATE FUNCTION public.can_see_incident(p_incident uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.incidents i
     WHERE i.id = p_incident AND (
       public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator', 'viewer'])
       OR i.reported_by = auth.uid()
       OR (i.external_company_id IS NOT NULL AND COALESCE(public.external_role(i.external_company_id) = 'ext_admin', false))
     )
  );
$$;

CREATE FUNCTION public.report_incident(
  p_tenant uuid, p_company uuid, p_work uuid, p_kind text, p_severity text, p_title text,
  p_description text, p_location text, p_occurred_at timestamptz
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_staff boolean;
  v_company uuid := p_company;
  v_id uuid;
  v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  v_staff := public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']);
  IF NOT v_staff THEN
    -- Persona de un proveedor activo (no lector): el incidente queda siempre a nombre de su proveedor.
    SELECT m.external_company_id INTO v_company FROM public.external_members m
     JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
     WHERE m.tenant_id = p_tenant AND m.user_id = v_uid AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
     LIMIT 1;
    IF NOT FOUND THEN RAISE EXCEPTION 'No tienes permiso para reportar incidentes' USING ERRCODE = '42501'; END IF;
  ELSIF v_company IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = v_company AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Proveedor inválido' USING ERRCODE = '22023';
  END IF;
  IF p_work IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.work_requests w WHERE w.id = p_work AND w.tenant_id = p_tenant AND (v_company IS NULL OR w.external_company_id = v_company)
  ) THEN
    RAISE EXCEPTION 'Trabajo inválido' USING ERRCODE = '22023';
  END IF;
  IF p_kind NOT IN ('injury', 'near_miss', 'property_damage', 'environmental', 'other') OR p_severity NOT IN ('low', 'medium', 'high', 'critical') THEN
    RAISE EXCEPTION 'Tipo o gravedad inválidos' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_occurred_at IS NULL OR p_occurred_at > now() + interval '1 hour' THEN
    RAISE EXCEPTION 'La fecha del incidente no puede ser futura' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.incidents (tenant_id, external_company_id, work_request_id, reported_by, kind, severity, title, description, location, occurred_at)
  VALUES (p_tenant, v_company, p_work, v_uid, p_kind, p_severity, v_title, btrim(COALESCE(p_description, '')), btrim(COALESCE(p_location, '')), p_occurred_at)
  RETURNING id INTO v_id;
  -- Avisa al personal que gestiona (menos a quien lo reportó).
  PERFORM public.notify(p_tenant, t.user_id, 'work',
      CASE WHEN p_severity IN ('high', 'critical') THEN 'Incidente grave: ' ELSE 'Incidente: ' END || v_title, '', 'work', v_id)
    FROM public.tenant_members t WHERE t.tenant_id = p_tenant AND t.role IN ('admin', 'coordinator') AND t.user_id <> v_uid;
  RETURN v_id;
END $$;

CREATE FUNCTION public.add_incident_update(p_incident uuid, p_body text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_body text := btrim(COALESCE(p_body, '')); i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status INTO i FROM public.incidents WHERE id = p_incident;
  IF NOT FOUND OR NOT public.can_see_incident(p_incident) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  -- Quien solo puede ver como lector del personal no escribe.
  IF NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) AND public.has_tenant_role(i.tenant_id, ARRAY['viewer']) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  IF i.status = 'closed' THEN RAISE EXCEPTION 'El incidente está cerrado' USING ERRCODE = '22023'; END IF;
  IF char_length(v_body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'La nota debe tener entre 1 y 2000 caracteres' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.incident_updates (incident_id, tenant_id, author_id, kind, body) VALUES (p_incident, i.tenant_id, auth.uid(), 'note', v_body);
  UPDATE public.incidents SET updated_at = now() WHERE id = p_incident;
END $$;

-- Cambia el estado (solo admin/coordinador). Cerrar exige una nota; reabrir está permitido.
CREATE FUNCTION public.set_incident_status(p_incident uuid, p_status text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status, title, reported_by INTO i FROM public.incidents WHERE id = p_incident;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar este incidente' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('open', 'investigating', 'closed') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  IF p_status = i.status THEN RAISE EXCEPTION 'El incidente ya está en ese estado' USING ERRCODE = '22023'; END IF;
  IF p_status = 'closed' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para cerrar escribe cómo se resolvió' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.incidents SET status = p_status, closed_at = CASE WHEN p_status = 'closed' THEN now() END, updated_at = now() WHERE id = p_incident;
  INSERT INTO public.incident_updates (incident_id, tenant_id, author_id, kind, body)
  VALUES (p_incident, i.tenant_id, auth.uid(), 'status',
          CASE p_status WHEN 'closed' THEN 'Cerrado' WHEN 'investigating' THEN 'En investigación' ELSE 'Reabierto' END
          || CASE WHEN v_note <> '' THEN ': ' || v_note ELSE '' END);
  IF i.reported_by IS NOT NULL AND i.reported_by <> auth.uid() THEN
    PERFORM public.notify(i.tenant_id, i.reported_by, 'work', 'Incidente actualizado: ' || i.title, '', 'work', p_incident);
  END IF;
END $$;

CREATE FUNCTION public.list_incidents(p_tenant uuid, p_status text DEFAULT NULL)
RETURNS TABLE (id uuid, title text, kind text, severity text, status text, location text, occurred_at timestamptz,
               company_id uuid, company_name text, reporter text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT i.id, i.title, i.kind, i.severity, i.status, i.location, i.occurred_at, i.external_company_id, c.name,
         COALESCE(NULLIF(p.full_name, ''), p.email, ''), i.created_at
    FROM public.incidents i
    LEFT JOIN public.external_companies c ON c.id = i.external_company_id
    LEFT JOIN public.profiles p ON p.id = i.reported_by
   WHERE i.tenant_id = p_tenant AND (p_status IS NULL OR i.status = p_status) AND public.can_see_incident(i.id)
   ORDER BY (i.status = 'closed'), i.occurred_at DESC LIMIT 300;
END $$;

CREATE FUNCTION public.incident_detail(p_incident uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.can_see_incident(p_incident) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  SELECT * INTO i FROM public.incidents WHERE id = p_incident;
  RETURN jsonb_build_object(
    'id', i.id, 'title', i.title, 'kind', i.kind, 'severity', i.severity, 'status', i.status,
    'description', i.description, 'location', i.location, 'occurred_at', i.occurred_at, 'closed_at', i.closed_at,
    'company_name', (SELECT c.name FROM public.external_companies c WHERE c.id = i.external_company_id),
    'work_title', (SELECT w.title FROM public.work_requests w WHERE w.id = i.work_request_id),
    'reporter', (SELECT COALESCE(NULLIF(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = i.reported_by),
    'updates', COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', u.kind, 'body', u.body, 'created_at', u.created_at,
                  'author', (SELECT COALESCE(NULLIF(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = u.author_id)) ORDER BY u.created_at)
                FROM public.incident_updates u WHERE u.incident_id = i.id), '[]'::jsonb));
END $$;

REVOKE ALL ON FUNCTION public.can_see_incident(uuid), public.report_incident(uuid, uuid, uuid, text, text, text, text, text, timestamptz),
  public.add_incident_update(uuid, text), public.set_incident_status(uuid, text, text), public.list_incidents(uuid, text),
  public.incident_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.report_incident(uuid, uuid, uuid, text, text, text, text, text, timestamptz),
  public.add_incident_update(uuid, text), public.set_incident_status(uuid, text, text), public.list_incidents(uuid, text),
  public.incident_detail(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.can_see_incident(uuid) FROM authenticated;

-- ===== 20261213000017_contracts.sql =====
-- Fase 10: contratos con proveedores (vigencia, renovación) y órdenes de compra.
-- El personal (admin/coordinador) escribe; el lector del personal y el responsable del proveedor solo leen lo suyo.
-- Sin acceso directo a las tablas. Los avisos de vencimiento los genera el cron diario.

CREATE TABLE public.contracts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  number               text NOT NULL DEFAULT '' CHECK (char_length(number) <= 60),
  title                text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  start_date           date NOT NULL,
  end_date             date NOT NULL,
  amount               numeric(14,2) CHECK (amount IS NULL OR (amount >= 0 AND amount < 1e12)),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  notes                text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'terminated')),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX idx_contracts_tenant ON public.contracts(tenant_id, end_date);
CREATE INDEX idx_contracts_company ON public.contracts(external_company_id);

CREATE TABLE public.purchase_orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  contract_id          uuid REFERENCES public.contracts(id) ON DELETE SET NULL,
  number               text NOT NULL CHECK (char_length(number) BETWEEN 1 AND 60),
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 2000),
  amount               numeric(14,2) NOT NULL CHECK (amount >= 0 AND amount < 1e12),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  issued_on            date NOT NULL DEFAULT current_date,
  status               text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'fulfilled', 'cancelled')),
  created_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, number)
);
CREATE INDEX idx_po_tenant ON public.purchase_orders(tenant_id, created_at DESC);
CREATE INDEX idx_po_company ON public.purchase_orders(external_company_id);
CREATE INDEX idx_po_contract ON public.purchase_orders(contract_id);

CREATE TABLE public.contract_alerts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contract_id  uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  end_date     date NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('d30', 'd7', 'expired')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contract_id, end_date, kind)
);

ALTER TABLE public.contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contracts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contract_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contract_alerts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.contracts, public.purchase_orders, public.contract_alerts FROM PUBLIC, anon, authenticated;

-- Quién puede leer lo de un proveedor: todo el personal, o el responsable de ese proveedor.
CREATE FUNCTION public.can_read_company_finance(p_tenant uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator', 'viewer'])
      OR COALESCE(public.external_role(p_company) = 'ext_admin', false)
$$;

CREATE FUNCTION public.create_contract(
  p_tenant uuid, p_company uuid, p_number text, p_title text, p_start date, p_end date,
  p_amount numeric, p_currency text, p_notes text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar contratos' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Proveedor inválido' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RAISE EXCEPTION 'La vigencia es inválida: el fin no puede ser anterior al inicio' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount >= 1e12) THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF COALESCE(p_currency, 'MXN') !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_number, '')) > 60 OR char_length(COALESCE(p_notes, '')) > 2000 THEN
    RAISE EXCEPTION 'Número o notas demasiado largos' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.contracts (tenant_id, external_company_id, number, title, start_date, end_date, amount, currency, notes, created_by)
  VALUES (p_tenant, p_company, btrim(COALESCE(p_number, '')), v_title, p_start, p_end, p_amount, COALESCE(p_currency, 'MXN'), btrim(COALESCE(p_notes, '')), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Renovar = cambiar la fecha de fin (los avisos se generan de nuevo para la nueva fecha).
CREATE FUNCTION public.update_contract(
  p_contract uuid, p_number text, p_title text, p_start date, p_end date, p_amount numeric, p_notes text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status INTO c FROM public.contracts WHERE id = p_contract;
  IF NOT FOUND OR NOT public.has_tenant_role(c.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar contratos' USING ERRCODE = '42501';
  END IF;
  IF c.status = 'terminated' THEN RAISE EXCEPTION 'El contrato está terminado' USING ERRCODE = '22023'; END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RAISE EXCEPTION 'La vigencia es inválida: el fin no puede ser anterior al inicio' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount >= 1e12) THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_number, '')) > 60 OR char_length(COALESCE(p_notes, '')) > 2000 THEN
    RAISE EXCEPTION 'Número o notas demasiado largos' USING ERRCODE = '22023';
  END IF;
  UPDATE public.contracts SET number = btrim(COALESCE(p_number, '')), title = v_title, start_date = p_start, end_date = p_end,
         amount = p_amount, notes = btrim(COALESCE(p_notes, '')), updated_at = now()
   WHERE id = p_contract;
END $$;

CREATE FUNCTION public.set_contract_status(p_contract uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id INTO c FROM public.contracts WHERE id = p_contract;
  IF NOT FOUND OR NOT public.has_tenant_role(c.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar contratos' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('active', 'terminated') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  UPDATE public.contracts SET status = p_status, updated_at = now() WHERE id = p_contract;
END $$;

CREATE FUNCTION public.list_contracts(p_tenant uuid)
RETURNS TABLE (id uuid, company_id uuid, company_name text, number text, title text, start_date date, end_date date,
               amount numeric, currency text, notes text, status text, days_left int, orders int, ordered_total numeric)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT c.id, c.external_company_id, e.name, c.number, c.title, c.start_date, c.end_date, c.amount, c.currency, c.notes, c.status,
         (c.end_date - current_date)::int,
         (SELECT count(*)::int FROM public.purchase_orders o WHERE o.contract_id = c.id AND o.status <> 'cancelled'),
         COALESCE((SELECT sum(o.amount) FROM public.purchase_orders o WHERE o.contract_id = c.id AND o.status <> 'cancelled'), 0)
    FROM public.contracts c JOIN public.external_companies e ON e.id = c.external_company_id
   WHERE c.tenant_id = p_tenant AND public.can_read_company_finance(c.tenant_id, c.external_company_id)
   ORDER BY (c.status = 'terminated'), c.end_date LIMIT 300;
END $$;

CREATE FUNCTION public.create_purchase_order(
  p_tenant uuid, p_company uuid, p_contract uuid, p_number text, p_description text,
  p_amount numeric, p_currency text, p_issued_on date
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_number text := btrim(COALESCE(p_number, '')); v_cur text := COALESCE(p_currency, 'MXN'); k record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.has_tenant_role(p_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar órdenes de compra' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = p_tenant) THEN
    RAISE EXCEPTION 'Proveedor inválido' USING ERRCODE = '22023';
  END IF;
  IF p_contract IS NOT NULL THEN
    SELECT currency, status INTO k FROM public.contracts WHERE id = p_contract AND tenant_id = p_tenant AND external_company_id = p_company;
    IF NOT FOUND THEN RAISE EXCEPTION 'Contrato inválido para ese proveedor' USING ERRCODE = '22023'; END IF;
    IF k.status <> 'active' THEN RAISE EXCEPTION 'El contrato está terminado' USING ERRCODE = '22023'; END IF;
    IF k.currency <> v_cur THEN RAISE EXCEPTION 'La moneda debe ser la del contrato (%)', k.currency USING ERRCODE = '22023'; END IF;
  END IF;
  IF char_length(v_number) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'El número de orden debe tener entre 1 y 60 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount < 0 OR p_amount >= 1e12 THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF v_cur !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_description, '')) > 2000 THEN RAISE EXCEPTION 'La descripción admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  BEGIN
    INSERT INTO public.purchase_orders (tenant_id, external_company_id, contract_id, number, description, amount, currency, issued_on, created_by)
    VALUES (p_tenant, p_company, p_contract, v_number, btrim(COALESCE(p_description, '')), p_amount, v_cur, COALESCE(p_issued_on, current_date), auth.uid())
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Ya existe una orden con ese número' USING ERRCODE = '22023';
  END;
  PERFORM public.notify(p_tenant, m.user_id, 'work', 'Nueva orden de compra: ' || v_number, '', 'work', v_id)
    FROM public.external_members m WHERE m.external_company_id = p_company AND m.role = 'ext_admin' AND m.status = 'active';
  RETURN v_id;
END $$;

-- Solo una orden abierta puede cumplirse o cancelarse; después queda fija.
CREATE FUNCTION public.set_purchase_order_status(p_order uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO o FROM public.purchase_orders WHERE id = p_order;
  IF NOT FOUND OR NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar órdenes de compra' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('fulfilled', 'cancelled') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  IF o.status <> 'open' THEN RAISE EXCEPTION 'La orden ya no está abierta' USING ERRCODE = '22023'; END IF;
  UPDATE public.purchase_orders SET status = p_status, updated_at = now() WHERE id = p_order;
  PERFORM public.notify(o.tenant_id, m.user_id, 'work',
      CASE p_status WHEN 'fulfilled' THEN 'Orden cumplida: ' ELSE 'Orden cancelada: ' END || o.number, '', 'work', p_order)
    FROM public.external_members m WHERE m.external_company_id = o.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE FUNCTION public.list_purchase_orders(p_tenant uuid, p_contract uuid DEFAULT NULL)
RETURNS TABLE (id uuid, company_id uuid, company_name text, contract_id uuid, contract_title text, number text,
               description text, amount numeric, currency text, issued_on date, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT o.id, o.external_company_id, e.name, o.contract_id, c.title, o.number, o.description, o.amount, o.currency, o.issued_on, o.status
    FROM public.purchase_orders o
    JOIN public.external_companies e ON e.id = o.external_company_id
    LEFT JOIN public.contracts c ON c.id = o.contract_id
   WHERE o.tenant_id = p_tenant AND (p_contract IS NULL OR o.contract_id = p_contract)
     AND public.can_read_company_finance(o.tenant_id, o.external_company_id)
   ORDER BY (o.status <> 'open'), o.created_at DESC LIMIT 300;
END $$;

-- Cron diario: avisos de fin de vigencia (30 días, 7 días y vencido) al personal que gestiona y al responsable del proveedor.
CREATE FUNCTION public.generate_contract_alerts()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record; v_n int := 0; v_rows int; v_title text; v_body text;
BEGIN
  FOR r IN
    SELECT c.id, c.tenant_id, c.external_company_id, c.title, c.end_date,
           CASE WHEN c.end_date < current_date THEN 'expired' WHEN c.end_date <= current_date + 7 THEN 'd7' ELSE 'd30' END AS kind,
           e.name AS company
      FROM public.contracts c JOIN public.external_companies e ON e.id = c.external_company_id
     WHERE c.status = 'active' AND c.end_date <= current_date + 30
  LOOP
    INSERT INTO public.contract_alerts (tenant_id, contract_id, end_date, kind) VALUES (r.tenant_id, r.id, r.end_date, r.kind)
    ON CONFLICT (contract_id, end_date, kind) DO NOTHING;
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    CONTINUE WHEN v_rows = 0;
    v_n := v_n + 1;
    v_title := CASE r.kind WHEN 'expired' THEN 'Contrato vencido: ' WHEN 'd7' THEN 'Contrato por vencer (7 días): ' ELSE 'Contrato por vencer (30 días): ' END || r.title;
    v_body := r.company || ' · ' || CASE WHEN r.kind = 'expired' THEN 'venció el ' ELSE 'vence el ' END || to_char(r.end_date, 'DD/MM/YYYY');
    PERFORM public.notify(r.tenant_id, uid, 'document_alert', v_title, v_body, 'documents', r.id)
      FROM (
        SELECT t.user_id AS uid FROM public.tenant_members t WHERE t.tenant_id = r.tenant_id AND t.role IN ('admin', 'coordinator')
        UNION
        SELECT m.user_id FROM public.external_members m
         WHERE m.external_company_id = r.external_company_id AND m.role = 'ext_admin' AND m.status = 'active'
      ) recipients;
  END LOOP;
  RETURN v_n;
END $$;

REVOKE ALL ON FUNCTION public.can_read_company_finance(uuid, uuid), public.create_contract(uuid, uuid, text, text, date, date, numeric, text, text),
  public.update_contract(uuid, text, text, date, date, numeric, text), public.set_contract_status(uuid, text), public.list_contracts(uuid),
  public.create_purchase_order(uuid, uuid, uuid, text, text, numeric, text, date), public.set_purchase_order_status(uuid, text),
  public.list_purchase_orders(uuid, uuid), public.generate_contract_alerts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_contract(uuid, uuid, text, text, date, date, numeric, text, text),
  public.update_contract(uuid, text, text, date, date, numeric, text), public.set_contract_status(uuid, text), public.list_contracts(uuid),
  public.create_purchase_order(uuid, uuid, uuid, text, text, numeric, text, date), public.set_purchase_order_status(uuid, text),
  public.list_purchase_orders(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.generate_contract_alerts() TO service_role;

-- ===== 20261213000018_quotes_invoices.sql =====
-- Fase 10: cotizaciones y facturas. El responsable del proveedor (ext_admin) las envía; el personal
-- (admin/coordinador) las aprueba o rechaza y marca las facturas como pagadas.
-- Sin acceso directo a las tablas; la lectura usa can_read_company_finance (migración 17).

CREATE TABLE public.quotes (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  work_request_id      uuid REFERENCES public.work_requests(id) ON DELETE SET NULL,
  title                text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description          text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
  amount               numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 1e12),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  valid_until          date,
  status               text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'withdrawn')),
  decision_note        text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 2000),
  submitted_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_at           timestamptz
);
CREATE INDEX idx_quotes_tenant ON public.quotes(tenant_id, status, created_at DESC);
CREATE INDEX idx_quotes_company ON public.quotes(external_company_id);

CREATE TABLE public.invoices (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  external_company_id  uuid NOT NULL REFERENCES public.external_companies(id) ON DELETE CASCADE,
  purchase_order_id    uuid REFERENCES public.purchase_orders(id) ON DELETE SET NULL,
  quote_id             uuid REFERENCES public.quotes(id) ON DELETE SET NULL,
  number               text NOT NULL CHECK (char_length(number) BETWEEN 1 AND 60),
  amount               numeric(14,2) NOT NULL CHECK (amount > 0 AND amount < 1e12),
  currency             text NOT NULL DEFAULT 'MXN' CHECK (currency ~ '^[A-Z]{3}$'),
  issued_on            date NOT NULL,
  due_on               date,
  notes                text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
  status               text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'paid')),
  decision_note        text NOT NULL DEFAULT '' CHECK (char_length(decision_note) <= 2000),
  submitted_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_by           uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_at           timestamptz,
  paid_at              timestamptz,
  UNIQUE (tenant_id, external_company_id, number),
  CHECK (due_on IS NULL OR due_on >= issued_on)
);
CREATE INDEX idx_invoices_tenant ON public.invoices(tenant_id, status, created_at DESC);
CREATE INDEX idx_invoices_company ON public.invoices(external_company_id);

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quotes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoices FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.quotes, public.invoices FROM PUBLIC, anon, authenticated;

-- Responsable activo de un proveedor activo del tenant (quien puede enviar cotizaciones y facturas).
CREATE FUNCTION public.is_company_lead(p_tenant uuid, p_company uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(public.external_role(p_company) = 'ext_admin', false)
     AND EXISTS (SELECT 1 FROM public.external_companies c WHERE c.id = p_company AND c.tenant_id = p_tenant AND c.status = 'active')
$$;

CREATE FUNCTION public.submit_quote(
  p_tenant uuid, p_company uuid, p_work uuid, p_title text, p_description text, p_amount numeric, p_currency text, p_valid_until date
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.is_company_lead(p_tenant, p_company) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede enviar cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF p_work IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.work_requests w WHERE w.id = p_work AND w.tenant_id = p_tenant AND w.external_company_id = p_company) THEN
    RAISE EXCEPTION 'Trabajo inválido' USING ERRCODE = '22023';
  END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount >= 1e12 THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF COALESCE(p_currency, 'MXN') !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_description, '')) > 4000 THEN RAISE EXCEPTION 'La descripción admite hasta 4000 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_valid_until IS NOT NULL AND p_valid_until < current_date THEN RAISE EXCEPTION 'La vigencia de la cotización ya pasó' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.quotes (tenant_id, external_company_id, work_request_id, title, description, amount, currency, valid_until, submitted_by)
  VALUES (p_tenant, p_company, p_work, v_title, btrim(COALESCE(p_description, '')), p_amount, COALESCE(p_currency, 'MXN'), p_valid_until, auth.uid())
  RETURNING id INTO v_id;
  PERFORM public.notify(p_tenant, t.user_id, 'work', 'Nueva cotización: ' || v_title, '', 'work', v_id)
    FROM public.tenant_members t WHERE t.tenant_id = p_tenant AND t.role IN ('admin', 'coordinator');
  RETURN v_id;
END $$;

CREATE FUNCTION public.withdraw_quote(p_quote uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, status INTO q FROM public.quotes WHERE id = p_quote;
  IF NOT FOUND OR NOT public.is_company_lead(q.tenant_id, q.external_company_id) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede retirar cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF q.status <> 'submitted' THEN RAISE EXCEPTION 'La cotización ya fue resuelta' USING ERRCODE = '22023'; END IF;
  UPDATE public.quotes SET status = 'withdrawn', decided_at = now() WHERE id = p_quote;
END $$;

CREATE FUNCTION public.decide_quote(p_quote uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, title, status INTO q FROM public.quotes WHERE id = p_quote;
  IF NOT FOUND OR NOT public.has_tenant_role(q.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF q.status <> 'submitted' THEN RAISE EXCEPTION 'La cotización ya fue resuelta' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para rechazar escribe el motivo' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.quotes SET status = p_decision, decision_note = v_note, decided_by = auth.uid(), decided_at = now() WHERE id = p_quote;
  PERFORM public.notify(q.tenant_id, m.user_id, 'work',
      CASE p_decision WHEN 'approved' THEN 'Cotización aprobada: ' ELSE 'Cotización rechazada: ' END || q.title, v_note, 'work', p_quote)
    FROM public.external_members m WHERE m.external_company_id = q.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE FUNCTION public.list_quotes(p_tenant uuid, p_status text DEFAULT NULL)
RETURNS TABLE (id uuid, company_id uuid, company_name text, work_id uuid, work_title text, title text, description text,
               amount numeric, currency text, valid_until date, status text, decision_note text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT x.id, x.external_company_id, e.name, x.work_request_id, w.title, x.title, x.description, x.amount, x.currency, x.valid_until,
         x.status, x.decision_note, x.created_at
    FROM public.quotes x JOIN public.external_companies e ON e.id = x.external_company_id
    LEFT JOIN public.work_requests w ON w.id = x.work_request_id
   WHERE x.tenant_id = p_tenant AND (p_status IS NULL OR x.status = p_status)
     AND public.can_read_company_finance(x.tenant_id, x.external_company_id)
   ORDER BY (x.status <> 'submitted'), x.created_at DESC LIMIT 300;
END $$;

CREATE FUNCTION public.submit_invoice(
  p_tenant uuid, p_company uuid, p_po uuid, p_quote uuid, p_number text, p_amount numeric, p_currency text,
  p_issued_on date, p_due_on date, p_notes text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_id uuid; v_number text := btrim(COALESCE(p_number, '')); v_cur text := COALESCE(p_currency, 'MXN'); r record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.is_company_lead(p_tenant, p_company) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede enviar facturas' USING ERRCODE = '42501';
  END IF;
  IF char_length(v_number) NOT BETWEEN 1 AND 60 THEN RAISE EXCEPTION 'El número de factura debe tener entre 1 y 60 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_amount >= 1e12 THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF v_cur !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'Moneda inválida' USING ERRCODE = '22023'; END IF;
  IF p_issued_on IS NULL OR p_issued_on > current_date + 1 THEN RAISE EXCEPTION 'La fecha de emisión no puede ser futura' USING ERRCODE = '22023'; END IF;
  IF p_due_on IS NOT NULL AND p_due_on < p_issued_on THEN RAISE EXCEPTION 'El vencimiento no puede ser anterior a la emisión' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_notes, '')) > 2000 THEN RAISE EXCEPTION 'Las notas admiten hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_po IS NOT NULL THEN
    SELECT currency, status INTO r FROM public.purchase_orders WHERE id = p_po AND tenant_id = p_tenant AND external_company_id = p_company;
    IF NOT FOUND THEN RAISE EXCEPTION 'Orden de compra inválida para ese proveedor' USING ERRCODE = '22023'; END IF;
    IF r.status = 'cancelled' THEN RAISE EXCEPTION 'La orden de compra está cancelada' USING ERRCODE = '22023'; END IF;
    IF r.currency <> v_cur THEN RAISE EXCEPTION 'La moneda debe ser la de la orden (%)', r.currency USING ERRCODE = '22023'; END IF;
  END IF;
  IF p_quote IS NOT NULL THEN
    SELECT currency, status INTO r FROM public.quotes WHERE id = p_quote AND tenant_id = p_tenant AND external_company_id = p_company;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cotización inválida para ese proveedor' USING ERRCODE = '22023'; END IF;
    IF r.status <> 'approved' THEN RAISE EXCEPTION 'La cotización no está aprobada' USING ERRCODE = '22023'; END IF;
    IF r.currency <> v_cur THEN RAISE EXCEPTION 'La moneda debe ser la de la cotización (%)', r.currency USING ERRCODE = '22023'; END IF;
  END IF;
  BEGIN
    INSERT INTO public.invoices (tenant_id, external_company_id, purchase_order_id, quote_id, number, amount, currency, issued_on, due_on, notes, submitted_by)
    VALUES (p_tenant, p_company, p_po, p_quote, v_number, p_amount, v_cur, p_issued_on, p_due_on, btrim(COALESCE(p_notes, '')), auth.uid())
    RETURNING id INTO v_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'Ya enviaste una factura con ese número' USING ERRCODE = '22023';
  END;
  PERFORM public.notify(p_tenant, t.user_id, 'work', 'Nueva factura: ' || v_number, '', 'work', v_id)
    FROM public.tenant_members t WHERE t.tenant_id = p_tenant AND t.role IN ('admin', 'coordinator');
  RETURN v_id;
END $$;

CREATE FUNCTION public.decide_invoice(p_invoice uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver facturas' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF i.status <> 'submitted' THEN RAISE EXCEPTION 'La factura ya fue resuelta' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para rechazar escribe el motivo' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.invoices SET status = p_decision, decision_note = v_note, decided_by = auth.uid(), decided_at = now() WHERE id = p_invoice;
  PERFORM public.notify(i.tenant_id, m.user_id, 'work',
      CASE p_decision WHEN 'approved' THEN 'Factura aprobada: ' ELSE 'Factura rechazada: ' END || i.number, v_note, 'work', p_invoice)
    FROM public.external_members m WHERE m.external_company_id = i.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

-- Solo una factura aprobada puede marcarse como pagada.
CREATE FUNCTION public.mark_invoice_paid(p_invoice uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver facturas' USING ERRCODE = '42501';
  END IF;
  IF i.status <> 'approved' THEN RAISE EXCEPTION 'Solo una factura aprobada puede marcarse como pagada' USING ERRCODE = '22023'; END IF;
  UPDATE public.invoices SET status = 'paid', paid_at = now() WHERE id = p_invoice;
  PERFORM public.notify(i.tenant_id, m.user_id, 'work', 'Factura pagada: ' || i.number, '', 'work', p_invoice)
    FROM public.external_members m WHERE m.external_company_id = i.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE FUNCTION public.list_invoices(p_tenant uuid, p_status text DEFAULT NULL)
RETURNS TABLE (id uuid, company_id uuid, company_name text, po_id uuid, po_number text, quote_id uuid, quote_title text, number text,
               amount numeric, currency text, issued_on date, due_on date, notes text, status text, decision_note text, paid_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT i.id, i.external_company_id, e.name, i.purchase_order_id, o.number, i.quote_id, q.title, i.number, i.amount, i.currency,
         i.issued_on, i.due_on, i.notes, i.status, i.decision_note, i.paid_at, i.created_at
    FROM public.invoices i JOIN public.external_companies e ON e.id = i.external_company_id
    LEFT JOIN public.purchase_orders o ON o.id = i.purchase_order_id
    LEFT JOIN public.quotes q ON q.id = i.quote_id
   WHERE i.tenant_id = p_tenant AND (p_status IS NULL OR i.status = p_status)
     AND public.can_read_company_finance(i.tenant_id, i.external_company_id)
   ORDER BY (i.status IN ('paid', 'rejected')), i.created_at DESC LIMIT 300;
END $$;

REVOKE ALL ON FUNCTION public.is_company_lead(uuid, uuid), public.submit_quote(uuid, uuid, uuid, text, text, numeric, text, date),
  public.withdraw_quote(uuid), public.decide_quote(uuid, text, text), public.list_quotes(uuid, text),
  public.submit_invoice(uuid, uuid, uuid, uuid, text, numeric, text, date, date, text), public.decide_invoice(uuid, text, text),
  public.mark_invoice_paid(uuid), public.list_invoices(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_quote(uuid, uuid, uuid, text, text, numeric, text, date), public.withdraw_quote(uuid),
  public.decide_quote(uuid, text, text), public.list_quotes(uuid, text),
  public.submit_invoice(uuid, uuid, uuid, uuid, text, numeric, text, date, date, text), public.decide_invoice(uuid, text, text),
  public.mark_invoice_paid(uuid), public.list_invoices(uuid, text) TO authenticated;

-- ===== 20261213000019_mfa.sql =====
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

-- ===== 20261213000020_attachments.sql =====
-- Fase 13: archivos adjuntos en contratos, órdenes de compra, cotizaciones, facturas e incidentes.
-- Quién ve un adjunto lo decide el registro al que pertenece (mismas reglas que ya existen: finanzas del proveedor
-- o incidente visible). Quién adjunta: el personal (admin/coordinador) en todo; el responsable del proveedor solo en
-- sus cotizaciones y facturas aún en revisión; en incidentes, quien puede escribir notas mientras no estén cerrados.
-- Sin acceso directo a la tabla. El bucket es privado: PDF, JPG, PNG o XML (factura electrónica), hasta 10 MB.

CREATE TABLE public.attachments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entity_type          text NOT NULL CHECK (entity_type IN ('contract', 'purchase_order', 'quote', 'invoice', 'incident')),
  entity_id            uuid NOT NULL,
  file_path            text NOT NULL UNIQUE,
  file_name            text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  mime_type            text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml')),
  size_bytes           integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  uploaded_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_attachments_entity ON public.attachments(entity_type, entity_id, created_at);
CREATE INDEX idx_attachments_tenant ON public.attachments(tenant_id);

ALTER TABLE public.attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attachments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.attachments FROM PUBLIC, anon, authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('attachments', 'attachments', false, 10485760, ARRAY['application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 10485760,
  allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml'];

-- Datos del registro al que se adjunta (vacío si no existe).
CREATE FUNCTION public.attachment_entity(p_type text, p_entity uuid)
RETURNS TABLE (tenant_id uuid, company_id uuid, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_type = 'contract' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.contracts x WHERE x.id = p_entity;
  ELSIF p_type = 'purchase_order' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.purchase_orders x WHERE x.id = p_entity;
  ELSIF p_type = 'quote' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.quotes x WHERE x.id = p_entity;
  ELSIF p_type = 'invoice' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.invoices x WHERE x.id = p_entity;
  ELSIF p_type = 'incident' THEN
    RETURN QUERY SELECT x.tenant_id, x.external_company_id, x.status FROM public.incidents x WHERE x.id = p_entity;
  END IF;
END $$;

CREATE FUNCTION public.can_see_attachment_entity(p_type text, p_entity uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  IF NOT FOUND THEN RETURN false; END IF;
  IF p_type = 'incident' THEN RETURN public.can_see_incident(p_entity); END IF;
  RETURN public.can_read_company_finance(e.tenant_id, e.company_id);
END $$;

CREATE FUNCTION public.can_attach_to_entity(p_type text, p_entity uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_staff boolean;
BEGIN
  IF auth.uid() IS NULL THEN RETURN false; END IF;
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  IF NOT FOUND THEN RETURN false; END IF;
  v_staff := public.has_tenant_role(e.tenant_id, ARRAY['admin', 'coordinator']);
  IF p_type IN ('contract', 'purchase_order') THEN RETURN v_staff; END IF;
  IF p_type IN ('quote', 'invoice') THEN
    RETURN v_staff OR (e.status = 'submitted' AND public.is_company_lead(e.tenant_id, e.company_id));
  END IF;
  -- Incidente: abierto, visible y con permiso de escribir (el lector del personal no escribe).
  RETURN e.status <> 'closed' AND public.can_see_incident(p_entity)
     AND (v_staff OR NOT public.has_tenant_role(e.tenant_id, ARRAY['viewer']));
END $$;

-- Ruta obligatoria: <tenant>/<tipo>/<registro>/<archivo>
CREATE FUNCTION public.can_upload_attachment_path(p_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_parts text[] := string_to_array(p_name, '/');
  e record;
BEGIN
  IF array_length(v_parts, 1) IS DISTINCT FROM 4
     OR v_parts[1] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[2] NOT IN ('contract', 'purchase_order', 'quote', 'invoice', 'incident')
     OR v_parts[3] !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     OR v_parts[4] !~ '^[A-Za-z0-9._-]{1,200}$' THEN
    RETURN false;
  END IF;
  SELECT * INTO e FROM public.attachment_entity(v_parts[2], v_parts[3]::uuid);
  IF NOT FOUND OR e.tenant_id <> v_parts[1]::uuid THEN RETURN false; END IF;
  RETURN public.can_attach_to_entity(v_parts[2], v_parts[3]::uuid);
END $$;

CREATE FUNCTION public.can_read_attachment_path(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.attachments a
                  WHERE a.file_path = p_name AND public.can_see_attachment_entity(a.entity_type, a.entity_id))
$$;

CREATE FUNCTION public.attachment_path_registered(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.attachments a WHERE a.file_path = p_name)
$$;

CREATE POLICY attachments_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'attachments' AND public.can_upload_attachment_path(name));
-- Quien sube lo ve (para subir y limpiar si falla el registro); el resto, solo si puede ver el registro.
CREATE POLICY attachments_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'attachments' AND (owner_id = auth.uid()::text OR public.can_read_attachment_path(name)));
CREATE POLICY attachments_delete_orphan ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'attachments' AND owner_id = auth.uid()::text
         AND NOT public.attachment_path_registered(name));

CREATE FUNCTION public.add_attachment(p_type text, p_entity uuid, p_path text, p_file_name text, p_mime text, p_size integer)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_id uuid; v_name text := left(btrim(COALESCE(p_file_name, '')), 200);
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  IF NOT FOUND OR NOT public.can_attach_to_entity(p_type, p_entity) THEN
    RAISE EXCEPTION 'No puedes adjuntar archivos aquí' USING ERRCODE = '42501';
  END IF;
  IF p_path !~ ('^' || e.tenant_id::text || '/' || p_type || '/' || p_entity::text || '/[A-Za-z0-9._-]{1,200}$') THEN
    RAISE EXCEPTION 'Ruta de archivo inválida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'attachments' AND name = p_path) THEN
    RAISE EXCEPTION 'El archivo no se subió correctamente' USING ERRCODE = '22023';
  END IF;
  IF p_mime NOT IN ('application/pdf', 'image/jpeg', 'image/png', 'application/xml', 'text/xml') THEN
    RAISE EXCEPTION 'Solo se aceptan PDF, JPG, PNG o XML' USING ERRCODE = '22023';
  END IF;
  IF p_size IS NULL OR p_size < 1 OR p_size > 10485760 THEN
    RAISE EXCEPTION 'El archivo debe pesar hasta 10 MB' USING ERRCODE = '22023';
  END IF;
  IF v_name = '' THEN RAISE EXCEPTION 'Falta el nombre del archivo' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.attachments WHERE entity_type = p_type AND entity_id = p_entity) >= 10 THEN
    RAISE EXCEPTION 'Se permiten hasta 10 archivos por registro' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.attachments (tenant_id, entity_type, entity_id, file_path, file_name, mime_type, size_bytes, uploaded_by)
  VALUES (e.tenant_id, p_type, p_entity, p_path, v_name, p_mime, p_size, auth.uid()) RETURNING id INTO v_id;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (e.tenant_id, auth.uid(), 'attachment.added', p_type, p_entity::text, jsonb_build_object('file', v_name, 'attachment', v_id));
  RETURN v_id;
END $$;

CREATE FUNCTION public.list_attachments(p_type text, p_entity uuid)
RETURNS TABLE (id uuid, file_path text, file_name text, mime_type text, size_bytes integer, created_at timestamptz,
               uploader text, can_remove boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE e record; v_staff boolean;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF NOT public.can_see_attachment_entity(p_type, p_entity) THEN RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501'; END IF;
  SELECT * INTO e FROM public.attachment_entity(p_type, p_entity);
  v_staff := public.has_tenant_role(e.tenant_id, ARRAY['admin', 'coordinator']);
  RETURN QUERY
  SELECT a.id, a.file_path, a.file_name, a.mime_type, a.size_bytes, a.created_at,
         COALESCE(NULLIF(p.full_name, ''), p.email, ''),
         v_staff OR (a.uploaded_by = auth.uid() AND public.can_attach_to_entity(p_type, p_entity))
    FROM public.attachments a LEFT JOIN public.profiles p ON p.id = a.uploaded_by
   WHERE a.entity_type = p_type AND a.entity_id = p_entity
   ORDER BY a.created_at;
END $$;

-- Quita el adjunto: el personal (admin/coordinador) o quien lo subió mientras aún pueda adjuntar al registro.
-- El archivo queda huérfano en el almacenamiento (inaccesible); el cliente lo borra si es quien lo subió.
CREATE FUNCTION public.remove_attachment(p_attachment uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT * INTO a FROM public.attachments WHERE id = p_attachment FOR UPDATE;
  IF NOT FOUND
     OR NOT (public.has_tenant_role(a.tenant_id, ARRAY['admin', 'coordinator'])
             OR (a.uploaded_by = auth.uid() AND public.can_attach_to_entity(a.entity_type, a.entity_id))) THEN
    RAISE EXCEPTION 'No puedes quitar este archivo' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.attachments WHERE id = p_attachment;
  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (a.tenant_id, auth.uid(), 'attachment.removed', a.entity_type, a.entity_id::text, jsonb_build_object('file', a.file_name));
END $$;

REVOKE ALL ON FUNCTION public.attachment_entity(text, uuid), public.can_see_attachment_entity(text, uuid), public.can_attach_to_entity(text, uuid),
  public.can_upload_attachment_path(text), public.can_read_attachment_path(text), public.attachment_path_registered(text),
  public.add_attachment(text, uuid, text, text, text, integer), public.list_attachments(text, uuid), public.remove_attachment(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_attachment(text, uuid, text, text, text, integer), public.list_attachments(text, uuid),
  public.remove_attachment(uuid), public.can_upload_attachment_path(text), public.can_read_attachment_path(text),
  public.attachment_path_registered(text) TO authenticated;

-- ===== 20261213000021_shifts.sql =====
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

-- ===== 20261213000022_storage_orphans.sql =====
-- Fase 16.04: limpieza de archivos huérfanos.
-- Un archivo queda huérfano cuando se subió al almacenamiento pero nunca se registró (la subida se interrumpió)
-- o cuando se borró su registro. Esta función SOLO lista; el borrado lo hace la tarea semanal con la clave
-- de servicio. Solo cuenta archivos con más de `p_min_age` de antigüedad para no tocar subidas en curso.
CREATE FUNCTION public.orphan_storage_objects(p_min_age interval DEFAULT interval '3 days', p_limit int DEFAULT 200)
RETURNS TABLE (bucket_id text, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT o.bucket_id, o.name
    FROM storage.objects o
   WHERE o.created_at < now() - GREATEST(p_min_age, interval '1 day')
     AND (
          (o.bucket_id = 'documents'   AND NOT EXISTS (SELECT 1 FROM public.external_documents d WHERE d.file_path = o.name))
       OR (o.bucket_id = 'evidence'    AND NOT EXISTS (SELECT 1 FROM public.work_evidence e WHERE e.file_path = o.name))
       OR (o.bucket_id = 'attachments' AND NOT EXISTS (SELECT 1 FROM public.attachments a WHERE a.file_path = o.name))
       OR (o.bucket_id = 'avatars'     AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.avatar_path = o.name))
     )
   ORDER BY o.created_at
   LIMIT LEAST(GREATEST(p_limit, 1), 500)
$$;
REVOKE ALL ON FUNCTION public.orphan_storage_objects(interval, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.orphan_storage_objects(interval, int) TO service_role;

-- ===== 20261213000023_support_bridge.sql =====
-- Fase 17 (puente provisional): soporte unificado.
-- El usuario pide soporte desde QSS Communication; el reporte se guarda aquí con su historial y se envía,
-- firmado, al soporte central de QSS (bandeja de QSS Staff). Las respuestas del staff se copian de vuelta
-- (solo las públicas) para que la persona las lea en su pestaña "Soporte". Solo las ve quien hizo el reporte.
CREATE TABLE public.support_requests (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  module      text NOT NULL DEFAULT 'otro' CHECK (module IN ('equipos','qr','reportes','recorridos','ordenes','preventivo','refacciones','compras','usuarios','seguridad','configuracion','notificaciones','otro')),
  subject     text NOT NULL CHECK (char_length(subject) BETWEEN 3 AND 160),
  description text NOT NULL CHECK (char_length(description) BETWEEN 5 AND 4000),
  state       text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'sent')),
  qss_folio   text CHECK (qss_folio IS NULL OR char_length(qss_folio) <= 40),
  qss_status  text NOT NULL DEFAULT '' CHECK (char_length(qss_status) <= 40),
  replies     jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(replies) = 'array' AND jsonb_array_length(replies) <= 100),
  attempts    int NOT NULL DEFAULT 0,
  last_sync_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_support_requests_user ON public.support_requests(user_id, created_at DESC);
ALTER TABLE public.support_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.support_requests FROM PUBLIC, anon, authenticated;

-- Crea el reporte (cualquier miembro: personal, responsable, técnico o lector). Máximo 10 por día.
CREATE FUNCTION public.create_support_request(p_tenant uuid, p_subject text, p_module text, p_description text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  IF p_tenant IS NULL OR NOT (public.is_tenant_member(p_tenant) OR public.is_external_of_tenant(p_tenant)) THEN
    RAISE EXCEPTION 'No tienes permiso para pedir soporte en esta empresa' USING ERRCODE = '42501';
  END IF;
  IF char_length(trim(coalesce(p_subject, ''))) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El asunto debe tener entre 3 y 160 caracteres'; END IF;
  IF char_length(trim(coalesce(p_description, ''))) NOT BETWEEN 5 AND 4000 THEN RAISE EXCEPTION 'La descripción debe tener entre 5 y 4000 caracteres'; END IF;
  IF (SELECT count(*) FROM public.support_requests WHERE user_id = v_uid AND created_at > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION 'Llegaste al límite de 10 reportes por día. Intenta mañana.' USING ERRCODE = '54000';
  END IF;
  INSERT INTO public.support_requests (tenant_id, user_id, module, subject, description)
  VALUES (p_tenant, v_uid, coalesce(NULLIF(trim(p_module), ''), 'otro'), trim(p_subject), trim(p_description))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Mis reportes (solo los míos), con estado y respuestas del staff.
CREATE FUNCTION public.list_support_requests(p_tenant uuid)
RETURNS TABLE (id uuid, subject text, module text, description text, state text, qss_folio text, qss_status text, replies jsonb, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  RETURN QUERY
  SELECT r.id, r.subject, r.module, r.description, r.state, r.qss_folio, r.qss_status, r.replies, r.created_at
    FROM public.support_requests r
   WHERE r.user_id = auth.uid() AND r.tenant_id = p_tenant
   ORDER BY r.created_at DESC LIMIT 50;
END $$;

-- Solo para el servidor (clave de servicio): datos para enviar el reporte a QSS.
CREATE FUNCTION public.support_request_for_send(p_user uuid, p_id uuid)
RETURNS TABLE (id uuid, tenant_name text, requester_name text, requester_email text, requester_role text, module text, subject text, description text, qss_folio text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id, t.name, COALESCE(NULLIF(p.full_name, ''), split_part(p.email, '@', 1)), p.email,
         COALESCE((SELECT 'Personal (' || m.role || ')' FROM public.tenant_members m WHERE m.tenant_id = r.tenant_id AND m.user_id = r.user_id),
                  (SELECT 'Proveedor (' || e.role || ')' FROM public.external_members e WHERE e.tenant_id = r.tenant_id AND e.user_id = r.user_id LIMIT 1), 'Usuario'),
         r.module, r.subject, r.description, r.qss_folio
    FROM public.support_requests r
    JOIN public.tenants t ON t.id = r.tenant_id
    JOIN public.profiles p ON p.id = r.user_id
   WHERE r.id = p_id AND r.user_id = p_user
$$;

CREATE FUNCTION public.support_mark_sent(p_id uuid, p_folio text, p_status text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.support_requests
     SET state = 'sent', qss_folio = left(p_folio, 40), qss_status = left(coalesce(p_status, ''), 40), attempts = attempts + 1, updated_at = now()
   WHERE id = p_id
$$;

CREATE FUNCTION public.support_mark_failed(p_id uuid)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.support_requests SET attempts = attempts + 1, updated_at = now() WHERE id = p_id AND state = 'queued'
$$;

-- Reportes del usuario que ya tienen folio y siguen abiertos (para consultar sus respuestas).
CREATE FUNCTION public.support_requests_to_sync(p_user uuid)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id FROM public.support_requests r
   WHERE r.user_id = p_user AND r.state = 'sent' AND r.qss_status NOT IN ('closed')
   ORDER BY r.created_at DESC LIMIT 20
$$;

CREATE FUNCTION public.support_apply_sync(p_id uuid, p_status text, p_replies jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user uuid; v_tenant uuid; v_folio text; v_old jsonb; v_old_staff int; v_new_staff int;
BEGIN
  IF jsonb_typeof(p_replies) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Respuestas inválidas'; END IF;
  SELECT user_id, tenant_id, qss_folio, replies INTO v_user, v_tenant, v_folio, v_old
    FROM public.support_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT count(*) INTO v_old_staff FROM jsonb_array_elements(v_old) x WHERE x ->> 'author' = 'staff';
  SELECT count(*) INTO v_new_staff FROM jsonb_array_elements(p_replies) x WHERE x ->> 'author' = 'staff';
  UPDATE public.support_requests
     SET qss_status = left(coalesce(p_status, qss_status), 40),
         replies = (SELECT COALESCE(jsonb_agg(jsonb_build_object('author', q.x ->> 'author', 'body', left(q.x ->> 'body', 4000), 'at', q.x ->> 'at')), '[]'::jsonb)
                      FROM (SELECT x FROM jsonb_array_elements(p_replies) x LIMIT 100) q),
         last_sync_at = now(), updated_at = now()
   WHERE id = p_id;
  -- Aviso solo cuando hay respuestas nuevas del staff.
  IF v_new_staff > v_old_staff THEN
    PERFORM public.notify(v_tenant, v_user, 'work', 'Respuesta de soporte', 'El soporte respondió tu reporte ' || coalesce(v_folio, ''), 'work', NULL);
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.create_support_request(uuid, text, text, text), public.list_support_requests(uuid),
  public.support_request_for_send(uuid, uuid), public.support_mark_sent(uuid, text, text), public.support_mark_failed(uuid),
  public.support_requests_to_sync(uuid), public.support_apply_sync(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_support_request(uuid, text, text, text), public.list_support_requests(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.support_request_for_send(uuid, uuid), public.support_mark_sent(uuid, text, text), public.support_mark_failed(uuid),
  public.support_requests_to_sync(uuid), public.support_apply_sync(uuid, text, jsonb) TO service_role;

-- Exportación de datos personales y retención: incluyen los reportes de soporte (2 años).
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
    'support_requests', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT r.subject, r.module, r.description, r.qss_folio, r.qss_status, r.replies, r.created_at FROM public.support_requests r
         WHERE r.user_id = v_uid ORDER BY r.created_at DESC LIMIT 500) x), '[]'::jsonb),
    'notifications', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT kind, title, body, read_at, created_at FROM public.notifications
         WHERE user_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb),
    'activity', COALESCE((SELECT jsonb_agg(x) FROM (
        SELECT action, entity_type, entity_id, created_at FROM public.audit_logs
         WHERE actor_id = v_uid ORDER BY created_at DESC LIMIT 1000) x), '[]'::jsonb)
  );
END $$;

CREATE OR REPLACE FUNCTION public.retention_cleanup()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  n_notif int; n_events int; n_outbox int; n_rate int; n_inv int; n_access int; n_shifts int; n_blocks int; n_support int;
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

  DELETE FROM public.support_requests WHERE created_at < now() - interval '2 years';
  GET DIAGNOSTICS n_support = ROW_COUNT;

  RETURN jsonb_build_object('notifications', n_notif, 'qss_events', n_events, 'qss_outbox', n_outbox,
                            'rate_limits', n_rate, 'invitations', n_inv, 'access_events', n_access,
                            'shifts', n_shifts, 'availability_blocks', n_blocks, 'support_requests', n_support);
END $$;

REVOKE ALL ON FUNCTION public.retention_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retention_cleanup() TO service_role;

-- ===== 20261213000024_support_profile_fallback.sql =====
-- Corrección de la 23: el envío de un reporte de soporte exigía fila en `profiles`. Si una cuenta no la tiene
-- (p. ej. el trigger de alta no existía cuando se creó), el nombre y el correo se toman de `auth.users`.
-- Además se crean los perfiles que falten, para que el resto de la app tampoco dependa de ello.
INSERT INTO public.profiles (id, email, full_name)
SELECT u.id, COALESCE(u.email, ''), COALESCE(u.raw_user_meta_data ->> 'full_name', '')
  FROM auth.users u
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.support_request_for_send(p_user uuid, p_id uuid)
RETURNS TABLE (id uuid, tenant_name text, requester_name text, requester_email text, requester_role text, module text, subject text, description text, qss_folio text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT r.id, t.name,
         COALESCE(NULLIF(p.full_name, ''), NULLIF(u.raw_user_meta_data ->> 'full_name', ''), split_part(COALESCE(NULLIF(p.email, ''), u.email, ''), '@', 1)),
         COALESCE(NULLIF(p.email, ''), u.email, ''),
         COALESCE((SELECT 'Personal (' || m.role || ')' FROM public.tenant_members m WHERE m.tenant_id = r.tenant_id AND m.user_id = r.user_id),
                  (SELECT 'Proveedor (' || e.role || ')' FROM public.external_members e WHERE e.tenant_id = r.tenant_id AND e.user_id = r.user_id LIMIT 1), 'Usuario'),
         r.module, r.subject, r.description, r.qss_folio
    FROM public.support_requests r
    JOIN public.tenants t ON t.id = r.tenant_id
    JOIN auth.users u ON u.id = r.user_id
    LEFT JOIN public.profiles p ON p.id = r.user_id
   WHERE r.id = p_id AND r.user_id = p_user
$$;
REVOKE ALL ON FUNCTION public.support_request_for_send(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.support_request_for_send(uuid, uuid) TO service_role;

-- ===== 20261213000025_pending_invitations.sql =====
-- Aviso de invitación pendiente: quien ya tiene sesión ve las invitaciones dirigidas a su correo y las acepta
-- sin buscar el enlace. SOLO con el correo CONFIRMADO: el enlace con token prueba que la persona tiene acceso a
-- esa bandeja; sin correo confirmado, cualquiera podría registrarse con el correo ajeno y aceptar.
CREATE OR REPLACE FUNCTION public.my_pending_invitations()
RETURNS TABLE (id uuid, tenant_name text, kind text, role text, company_name text, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_email text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT lower(u.email) INTO v_email FROM auth.users u WHERE u.id = auth.uid() AND u.email_confirmed_at IS NOT NULL;
  IF v_email IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT i.id, t.name, i.kind, i.role, c.name, i.expires_at
    FROM public.invitations i
    JOIN public.tenants t ON t.id = i.tenant_id
    LEFT JOIN public.external_companies c ON c.id = i.external_company_id
   WHERE i.email = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
   ORDER BY i.created_at DESC LIMIT 20;
END $$;

CREATE OR REPLACE FUNCTION public.accept_my_invitation(p_invitation uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_user  uuid := auth.uid();
  v_email text;
  v_inv   public.invitations%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000'; END IF;
  SELECT lower(u.email) INTO v_email FROM auth.users u WHERE u.id = v_user AND u.email_confirmed_at IS NOT NULL;
  IF v_email IS NULL THEN
    RAISE EXCEPTION 'Confirma tu correo para aceptar la invitación' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_inv FROM public.invitations
   WHERE id = p_invitation AND email = v_email AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invitación inválida o vencida' USING ERRCODE = 'P0002'; END IF;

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
          jsonb_build_object('kind', v_inv.kind, 'role', v_inv.role, 'via', 'pending_notice'));
  RETURN jsonb_build_object('tenant_id', v_inv.tenant_id, 'kind', v_inv.kind, 'role', v_inv.role,
                            'external_company_id', v_inv.external_company_id);
END $$;

REVOKE ALL ON FUNCTION public.my_pending_invitations(), public.accept_my_invitation(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.my_pending_invitations(), public.accept_my_invitation(uuid) TO authenticated;

-- ===== 20261213000026_security_hardening.sql =====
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

-- ===== 20261213000027_operational_integrity.sql =====
-- Ola 2 de integridad operativa, cobro y concurrencia:
-- H3: exige suscripción activa (enforce_tenant_writable) en todos los módulos operativos (migraciones 10–25) y reactivaciones.
-- M1: serializa cupo de externos con FOR UPDATE, excluye empresas suspendidas y permite reinvitar activos al límite.
-- H9 / M13: evita que webhooks desordenados de Stripe descarten altas como 'stale' y que invoice.paid reactive canceladas.
-- M2: agrega bloqueos FOR UPDATE en transiciones de cotizaciones, facturas, contratos, OC e incidentes.
-- M6: trunca título/ubicación en offer_qss_order y recupera filas atascadas en qss_outbox_claim con attempts >= 5.
-- M9: reclamo atómico (FOR UPDATE SKIP LOCKED) para envío de correos de notificaciones sin duplicados.

-- ---------------------------------------------------------------------------
-- H3. Triggers enforce_tenant_writable en tablas de migraciones 10–25 y reactivaciones.
-- ---------------------------------------------------------------------------
CREATE TRIGGER trg_writable_contracts           BEFORE INSERT ON public.contracts           FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_purchase_orders     BEFORE INSERT ON public.purchase_orders     FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_quotes              BEFORE INSERT ON public.quotes              FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_invoices            BEFORE INSERT ON public.invoices            FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_incidents           BEFORE INSERT ON public.incidents           FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_incident_updates    BEFORE INSERT ON public.incident_updates    FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_attachments         BEFORE INSERT ON public.attachments         FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_shifts              BEFORE INSERT ON public.shifts              FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_availability_blocks BEFORE INSERT ON public.availability_blocks FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_work_ratings        BEFORE INSERT ON public.work_ratings        FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_safety_completions  BEFORE INSERT ON public.safety_completions  FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();
CREATE TRIGGER trg_writable_access_events       BEFORE INSERT ON public.access_events       FOR EACH ROW EXECUTE FUNCTION public.enforce_tenant_writable();

CREATE TRIGGER trg_writable_external_reactivate BEFORE UPDATE OF status ON public.external_members
  FOR EACH ROW WHEN (NEW.status = 'active' AND OLD.status <> 'active') EXECUTE FUNCTION public.enforce_tenant_writable();

-- ---------------------------------------------------------------------------
-- M1. Cupo de externos: solo empresas activas, bloqueo FOR UPDATE y reinvitación sin doble conteo.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.external_seats_used(p_tenant uuid)
RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT count(*)::int FROM public.external_members m
  JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
  WHERE m.tenant_id = p_tenant AND m.status = 'active';
$$;

CREATE OR REPLACE FUNCTION public.enforce_external_limit()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_used    int;
  v_pending int := 0;
  v_max     int;
BEGIN
  PERFORM 1 FROM public.subscriptions WHERE tenant_id = NEW.tenant_id FOR UPDATE;
  v_max := public.external_seats_max(NEW.tenant_id);

  -- Reinvitar a alguien que ya está activo en la misma empresa externa (ON CONFLICT DO UPDATE) no consume un lugar nuevo.
  IF TG_TABLE_NAME = 'external_members' AND TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1 FROM public.external_members
       WHERE external_company_id = NEW.external_company_id AND user_id = NEW.user_id AND status = 'active'
    ) THEN
      RETURN NEW;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'invitations' THEN
    SELECT count(*)::int INTO v_pending FROM public.invitations
    WHERE tenant_id = NEW.tenant_id AND kind = 'external' AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now();
  END IF;

  v_used := public.external_seats_used(NEW.tenant_id);
  IF v_used + v_pending + 1 > v_max THEN
    RAISE EXCEPTION 'Llegaste al límite de tu plan (% externos activos). Cambia de plan para agregar más.', v_max USING ERRCODE = '53400';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- H9 & M13. apply_billing_event: eventos desordenados de Stripe y protección contra reactivación de canceladas.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_billing_event(
  p_event_id     text,
  p_type         text,
  p_created      timestamptz,
  p_tenant       uuid,
  p_customer     text,
  p_subscription text,
  p_patch        jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant   uuid := p_tenant;
  v_sub      public.subscriptions%ROWTYPE;
  v_status   text;
  v_plan     text;
  v_created  timestamptz := COALESCE(p_created, now());
  v_is_sub   boolean := p_type LIKE 'customer.subscription.%' OR (p_patch ? 'plan_code') OR (p_patch ? 'current_period_end');
BEGIN
  INSERT INTO public.stripe_events (id, type)
  VALUES (p_event_id, p_type)
  ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;

  IF v_tenant IS NULL AND p_subscription IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_subscription_id = p_subscription;
  END IF;
  IF v_tenant IS NULL AND p_customer IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM public.subscriptions WHERE stripe_customer_id = p_customer;
  END IF;
  IF v_tenant IS NULL THEN
    UPDATE public.stripe_events SET outcome = 'unknown_tenant' WHERE id = p_event_id;
    RETURN 'unknown_tenant';
  END IF;

  SELECT * INTO v_sub FROM public.subscriptions WHERE tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.stripe_events SET outcome = 'unknown_tenant' WHERE id = p_event_id;
    RETURN 'unknown_tenant';
  END IF;

  IF (v_sub.stripe_subscription_id IS NOT NULL AND p_subscription IS NOT NULL AND v_sub.stripe_subscription_id <> p_subscription
      AND v_sub.status <> 'canceled')
     OR (p_customer IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_customer_id = p_customer AND o.tenant_id <> v_tenant))
     OR (p_subscription IS NOT NULL AND EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.stripe_subscription_id = p_subscription AND o.tenant_id <> v_tenant))
     OR (v_sub.stripe_customer_id IS NOT NULL AND p_customer IS NOT NULL AND v_sub.stripe_customer_id <> p_customer) THEN
    UPDATE public.stripe_events SET outcome = 'mismatch' WHERE id = p_event_id;
    RETURN 'mismatch';
  END IF;

  -- Solo los eventos autoritativos de suscripción avanzan y comparan last_event_at, para que checkout/invoice
  -- (que no traen plan_code ni current_period_end) nunca descarten customer.subscription.created como 'stale'.
  IF v_is_sub AND v_sub.last_event_at IS NOT NULL AND v_created < v_sub.last_event_at THEN
    UPDATE public.stripe_events SET outcome = 'stale' WHERE id = p_event_id;
    RETURN 'stale';
  END IF;

  v_status := p_patch ->> 'status';
  v_plan := p_patch ->> 'plan_code';
  IF (v_status IS NOT NULL AND v_status NOT IN ('trialing', 'active', 'past_due', 'canceled', 'suspended'))
     OR (v_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = v_plan)) THEN
    UPDATE public.stripe_events SET outcome = 'invalid' WHERE id = p_event_id;
    RETURN 'invalid';
  END IF;

  -- Un operador puede suspender a mano: un evento de pago no levanta esa suspensión.
  IF v_sub.status = 'suspended' AND v_status IS NOT NULL THEN
    v_status := NULL;
  END IF;
  -- Una factura liquidada tarde no reactiva una suscripción ya cancelada.
  IF p_type LIKE 'invoice.%' AND v_sub.status = 'canceled' AND v_status = 'active' THEN
    v_status := NULL;
  END IF;

  UPDATE public.subscriptions SET
    plan_code = COALESCE(v_plan, plan_code),
    status = COALESCE(v_status, status),
    current_period_end = CASE WHEN p_patch ? 'current_period_end' THEN (p_patch ->> 'current_period_end')::timestamptz ELSE current_period_end END,
    cancel_at_period_end = CASE WHEN p_patch ? 'cancel_at_period_end' THEN (p_patch ->> 'cancel_at_period_end')::boolean ELSE cancel_at_period_end END,
    grace_ends_at = CASE
      WHEN v_status = 'past_due' AND status <> 'past_due' THEN v_created + make_interval(days => COALESCE((p_patch ->> 'grace_days')::int, 7))
      WHEN v_status IN ('active', 'trialing', 'canceled') THEN NULL
      ELSE grace_ends_at END,
    stripe_customer_id = COALESCE(p_customer, stripe_customer_id),
    stripe_subscription_id = COALESCE(p_subscription, stripe_subscription_id),
    last_event_at = CASE WHEN v_is_sub THEN v_created ELSE last_event_at END
  WHERE tenant_id = v_tenant;

  UPDATE public.stripe_events SET outcome = 'applied' WHERE id = p_event_id;
  RETURN 'applied';
END;
$$;

-- ---------------------------------------------------------------------------
-- M2. Bloqueos FOR UPDATE en transiciones de cotizaciones, facturas, contratos, OC e incidentes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.withdraw_quote(p_quote uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, status INTO q FROM public.quotes WHERE id = p_quote FOR UPDATE;
  IF NOT FOUND OR NOT public.is_company_lead(q.tenant_id, q.external_company_id) THEN
    RAISE EXCEPTION 'Solo el responsable del proveedor puede retirar cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF q.status <> 'submitted' THEN RAISE EXCEPTION 'La cotización ya fue resuelta' USING ERRCODE = '22023'; END IF;
  UPDATE public.quotes SET status = 'withdrawn', decided_at = now() WHERE id = p_quote;
END $$;

CREATE OR REPLACE FUNCTION public.decide_quote(p_quote uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE q record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, title, status INTO q FROM public.quotes WHERE id = p_quote FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(q.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver cotizaciones' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF q.status <> 'submitted' THEN RAISE EXCEPTION 'La cotización ya fue resuelta' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para rechazar escribe el motivo' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.quotes SET status = p_decision, decision_note = v_note, decided_by = auth.uid(), decided_at = now() WHERE id = p_quote;
  PERFORM public.notify(q.tenant_id, m.user_id, 'work',
      CASE p_decision WHEN 'approved' THEN 'Cotización aprobada: ' ELSE 'Cotización rechazada: ' END || q.title, v_note, 'work', p_quote)
    FROM public.external_members m WHERE m.external_company_id = q.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE OR REPLACE FUNCTION public.decide_invoice(p_invoice uuid, p_decision text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver facturas' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('approved', 'rejected') THEN RAISE EXCEPTION 'Decisión inválida' USING ERRCODE = '22023'; END IF;
  IF i.status <> 'submitted' THEN RAISE EXCEPTION 'La factura ya fue resuelta' USING ERRCODE = '22023'; END IF;
  IF p_decision = 'rejected' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para rechazar escribe el motivo' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.invoices SET status = p_decision, decision_note = v_note, decided_by = auth.uid(), decided_at = now() WHERE id = p_invoice;
  PERFORM public.notify(i.tenant_id, m.user_id, 'work',
      CASE p_decision WHEN 'approved' THEN 'Factura aprobada: ' ELSE 'Factura rechazada: ' END || i.number, v_note, 'work', p_invoice)
    FROM public.external_members m WHERE m.external_company_id = i.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE OR REPLACE FUNCTION public.mark_invoice_paid(p_invoice uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO i FROM public.invoices WHERE id = p_invoice FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para resolver facturas' USING ERRCODE = '42501';
  END IF;
  IF i.status <> 'approved' THEN RAISE EXCEPTION 'Solo una factura aprobada puede marcarse como pagada' USING ERRCODE = '22023'; END IF;
  UPDATE public.invoices SET status = 'paid', paid_at = now() WHERE id = p_invoice;
  PERFORM public.notify(i.tenant_id, m.user_id, 'work', 'Factura pagada: ' || i.number, '', 'work', p_invoice)
    FROM public.external_members m WHERE m.external_company_id = i.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE OR REPLACE FUNCTION public.update_contract(
  p_contract uuid, p_number text, p_title text, p_start date, p_end date, p_amount numeric, p_notes text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE c record; v_title text := btrim(COALESCE(p_title, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status INTO c FROM public.contracts WHERE id = p_contract FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(c.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar contratos' USING ERRCODE = '42501';
  END IF;
  IF c.status = 'terminated' THEN RAISE EXCEPTION 'El contrato está terminado' USING ERRCODE = '22023'; END IF;
  IF char_length(v_title) NOT BETWEEN 3 AND 160 THEN RAISE EXCEPTION 'El título debe tener entre 3 y 160 caracteres' USING ERRCODE = '22023'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RAISE EXCEPTION 'La vigencia es inválida: el fin no puede ser anterior al inicio' USING ERRCODE = '22023'; END IF;
  IF p_amount IS NOT NULL AND (p_amount < 0 OR p_amount >= 1e12) THEN RAISE EXCEPTION 'Monto inválido' USING ERRCODE = '22023'; END IF;
  IF char_length(COALESCE(p_number, '')) > 60 OR char_length(COALESCE(p_notes, '')) > 2000 THEN
    RAISE EXCEPTION 'Número o notas demasiado largos' USING ERRCODE = '22023';
  END IF;
  UPDATE public.contracts SET number = btrim(COALESCE(p_number, '')), title = v_title, start_date = p_start, end_date = p_end,
         amount = p_amount, notes = btrim(COALESCE(p_notes, '')), updated_at = now()
   WHERE id = p_contract;
END $$;

CREATE OR REPLACE FUNCTION public.set_purchase_order_status(p_order uuid, p_status text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE o record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, external_company_id, number, status INTO o FROM public.purchase_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar órdenes de compra' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('fulfilled', 'cancelled') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  IF o.status <> 'open' THEN RAISE EXCEPTION 'La orden ya no está abierta' USING ERRCODE = '22023'; END IF;
  UPDATE public.purchase_orders SET status = p_status, updated_at = now() WHERE id = p_order;
  PERFORM public.notify(o.tenant_id, m.user_id, 'work',
      CASE p_status WHEN 'fulfilled' THEN 'Orden cumplida: ' ELSE 'Orden cancelada: ' END || o.number, '', 'work', p_order)
    FROM public.external_members m WHERE m.external_company_id = o.external_company_id AND m.role = 'ext_admin' AND m.status = 'active';
END $$;

CREATE OR REPLACE FUNCTION public.set_incident_status(p_incident uuid, p_status text, p_note text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i record; v_note text := btrim(COALESCE(p_note, ''));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '28000'; END IF;
  SELECT id, tenant_id, status, title, reported_by INTO i FROM public.incidents WHERE id = p_incident FOR UPDATE;
  IF NOT FOUND OR NOT public.has_tenant_role(i.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para gestionar este incidente' USING ERRCODE = '42501';
  END IF;
  IF p_status NOT IN ('open', 'investigating', 'closed') THEN RAISE EXCEPTION 'Estado inválido' USING ERRCODE = '22023'; END IF;
  IF p_status = i.status THEN RAISE EXCEPTION 'El incidente ya está en ese estado' USING ERRCODE = '22023'; END IF;
  IF p_status = 'closed' AND char_length(v_note) < 3 THEN RAISE EXCEPTION 'Para cerrar escribe cómo se resolvió' USING ERRCODE = '22023'; END IF;
  IF char_length(v_note) > 2000 THEN RAISE EXCEPTION 'La nota admite hasta 2000 caracteres' USING ERRCODE = '22023'; END IF;
  UPDATE public.incidents SET status = p_status, closed_at = CASE WHEN p_status = 'closed' THEN now() END, updated_at = now() WHERE id = p_incident;
  INSERT INTO public.incident_updates (incident_id, tenant_id, author_id, kind, body)
  VALUES (p_incident, i.tenant_id, auth.uid(), 'status',
          CASE p_status WHEN 'closed' THEN 'Cerrado' WHEN 'investigating' THEN 'En investigación' ELSE 'Reabierto' END
          || CASE WHEN v_note <> '' THEN ': ' || v_note ELSE '' END);
  IF i.reported_by IS NOT NULL AND i.reported_by <> auth.uid() THEN
    PERFORM public.notify(i.tenant_id, i.reported_by, 'work', 'Incidente actualizado: ' || i.title, '', 'work', p_incident);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- M6. offer_qss_order (truncado seguro) y recuperación de qss_outbox en intento >= 5.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.offer_qss_order(p_order uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o public.qss_orders;
  v_work uuid;
  v_priority text;
  v_title text;
  v_location text;
BEGIN
  SELECT * INTO o FROM public.qss_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OT no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para ofrecer OT' USING ERRCODE = '42501';
  END IF;
  IF o.state <> 'open' THEN RAISE EXCEPTION 'Esa OT ya está cerrada en QSS' USING ERRCODE = '55000'; END IF;
  IF o.work_request_id IS NOT NULL THEN RAISE EXCEPTION 'Esa OT ya fue ofrecida' USING ERRCODE = '55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = o.tenant_id AND status = 'active') THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;
  v_priority := CASE lower(o.priority) WHEN 'critical' THEN 'urgent' WHEN 'urgent' THEN 'urgent' WHEN 'high' THEN 'high' WHEN 'low' THEN 'low' ELSE 'normal' END;
  v_title := left(btrim(COALESCE(NULLIF(btrim(o.title), ''), 'OT ' || o.folio)), 160);
  IF char_length(v_title) < 3 THEN v_title := left('OT ' || COALESCE(NULLIF(o.folio, ''), v_title, 'QSS'), 160); END IF;
  v_location := left(trim(both ' ' from o.equipment_code || ' ' || o.equipment_name), 200);
  v_work := public.create_work_request(
    p_company, v_title,
    left(trim(both ' ' from 'Orden ' || o.folio || CASE WHEN o.order_type <> '' THEN ' · ' || o.order_type ELSE '' END), 4000),
    v_location, v_priority, NULL, ARRAY[]::text[], left(o.folio, 80)
  );
  UPDATE public.work_requests SET qss_order_id = o.id WHERE id = v_work;
  UPDATE public.qss_orders SET work_request_id = v_work, updated_at = now() WHERE id = o.id;
  RETURN v_work;
END;
$$;

CREATE OR REPLACE FUNCTION public.qss_outbox_claim(p_limit int, p_tenant uuid DEFAULT NULL)
RETURNS TABLE (id uuid, tenant_id uuid, action text, qss_order_id text, base_url text, api_key_enc text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Marca como fallidas las entregas que agotaron los 5 intentos y quedaron en 'sending' por timeout.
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
  SELECT m.id, m.tenant_id, m.action, q.qss_order_id, c.base_url, c.api_key_enc
  FROM marked m JOIN public.qss_orders q ON q.id = m.qss_order_id
  JOIN public.qss_connections c ON c.tenant_id = m.tenant_id AND c.writeback AND c.status <> 'paused';
END;
$$;

-- ---------------------------------------------------------------------------
-- M9. Reclamo atómico de notificaciones por correo (evita duplicados en ejecuciones concurrentes).
-- ---------------------------------------------------------------------------
ALTER TABLE public.notifications ADD COLUMN email_claimed_at timestamptz;
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_email_state_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_email_state_check
  CHECK (email_state IN ('pending', 'sending', 'sent', 'skipped', 'failed'));

CREATE FUNCTION public.email_notifications_claim(p_limit int DEFAULT 500)
RETURNS TABLE (id uuid, user_id uuid, title text, body text, email_attempts int)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Lo que la persona ya leyó en la app no necesita correo.
  UPDATE public.notifications
     SET email_state = 'skipped', email_claimed_at = NULL
   WHERE email_state = 'pending' AND read_at IS NOT NULL;

  RETURN QUERY
  WITH picked AS (
    SELECT n.id FROM public.notifications n
     WHERE n.read_at IS NULL AND n.email_attempts < 5
       AND (
         (n.email_state = 'pending' AND n.created_at < now() - interval '1 minute')
         OR (n.email_state = 'sending' AND n.email_claimed_at < now() - interval '15 minutes')
       )
     ORDER BY n.created_at LIMIT greatest(1, least(p_limit, 500)) FOR UPDATE SKIP LOCKED
  )
  UPDATE public.notifications n
     SET email_state = 'sending', email_claimed_at = now()
    FROM picked
   WHERE n.id = picked.id
  RETURNING n.id, n.user_id, n.title, n.body, n.email_attempts;
END;
$$;
REVOKE ALL ON FUNCTION public.email_notifications_claim(int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.email_notifications_claim(int) TO service_role;

-- ===== 20261213000028_performance_indexes.sql =====
-- Ola 3: índices de rendimiento sobre rutas RLS, llaves foráneas frecuentes y tareas cron.

CREATE INDEX IF NOT EXISTS idx_profiles_avatar_path
  ON public.profiles (avatar_path) WHERE avatar_path <> '';

CREATE INDEX IF NOT EXISTS idx_invitations_pending_email
  ON public.invitations (email) WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_invitations_external_company
  ON public.invitations (external_company_id) WHERE external_company_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_external_members_company_status
  ON public.external_members (external_company_id, status);

CREATE INDEX IF NOT EXISTS idx_external_documents_member
  ON public.external_documents (member_id) WHERE member_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_external_documents_type
  ON public.external_documents (document_type_id);

CREATE INDEX IF NOT EXISTS idx_safety_completions_user_date
  ON public.safety_completions (user_id, completed_at DESC);

CREATE INDEX IF NOT EXISTS idx_qss_outbox_pending
  ON public.qss_outbox (state, next_try_at) WHERE state IN ('pending', 'sending');

CREATE INDEX IF NOT EXISTS idx_work_requests_qss_order
  ON public.work_requests (qss_order_id) WHERE qss_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_qss_orders_work_request
  ON public.qss_orders (work_request_id) WHERE work_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_purchase_order
  ON public.invoices (purchase_order_id) WHERE purchase_order_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_invoices_quote
  ON public.invoices (quote_id) WHERE quote_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_quotes_work_request
  ON public.quotes (work_request_id) WHERE work_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_incidents_work_request
  ON public.incidents (work_request_id) WHERE work_request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shifts_work_request
  ON public.shifts (work_request_id) WHERE work_request_id IS NOT NULL;

-- ===== 20261213000029_contractors_and_maintenance.sql =====
-- QSS Communication · Migración 29: Cuentas de contratista externo (B), planes contratista,
-- vínculos multi-cliente (A ⇄ B) y flujo de mantenimiento externo (aceptar/rechazar OT, tipo y equipo).
-- 100% compatible con empresas externas existentes sin cuenta propia.

-- ---------------------------------------------------------------------------
-- 1. Audiencia y límite de clientes en planes + planes contratista (más baratos)
-- ---------------------------------------------------------------------------
ALTER TABLE public.plans
  ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'tenant'
    CHECK (audience IN ('tenant', 'contractor')),
  ADD COLUMN IF NOT EXISTS max_clients int
    CHECK (max_clients IS NULL OR max_clients > 0);

INSERT INTO public.plans (code, name, max_externals, sort_order, purchasable, audience, max_clients) VALUES
  ('contractor_trial', 'Prueba contratista',  5, 10, false, 'contractor', 3),
  ('contractor_basic', 'Contratista Básico', 10, 11, true,  'contractor', 5),
  ('contractor_pro',   'Contratista Pro',    50, 12, true,  'contractor', 25)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 2. Cuenta propia del contratista (B), miembros, vínculos A ⇄ B y suscripción
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contractors (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 160),
  slug       text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  tax_id     text NOT NULL DEFAULT '' CHECK (char_length(tax_id) <= 60),
  owner_id   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  status     text NOT NULL DEFAULT 'trial' CHECK (status IN ('trial', 'active', 'past_due', 'cancelled', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_contractors_updated_at BEFORE UPDATE ON public.contractors
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.contractor_members (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contractor_id uuid NOT NULL REFERENCES public.contractors(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role          text NOT NULL CHECK (role IN ('ext_admin', 'ext_technician', 'ext_viewer')),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (contractor_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_contractor_members_user ON public.contractor_members(user_id);
CREATE INDEX IF NOT EXISTS idx_contractor_members_contractor ON public.contractor_members(contractor_id);

ALTER TABLE public.external_companies
  ADD COLUMN IF NOT EXISTS contractor_id uuid REFERENCES public.contractors(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_external_companies_contractor ON public.external_companies(contractor_id)
  WHERE contractor_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.contractor_links (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  contractor_id       uuid NOT NULL REFERENCES public.contractors(id) ON DELETE CASCADE,
  external_company_id uuid REFERENCES public.external_companies(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'paused', 'revoked')),
  created_by          uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, contractor_id)
);
CREATE INDEX IF NOT EXISTS idx_contractor_links_contractor ON public.contractor_links(contractor_id, status);
CREATE INDEX IF NOT EXISTS idx_contractor_links_tenant ON public.contractor_links(tenant_id, status);
CREATE TRIGGER trg_contractor_links_updated_at BEFORE UPDATE ON public.contractor_links
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.contractor_subscriptions (
  contractor_id          uuid PRIMARY KEY REFERENCES public.contractors(id) ON DELETE CASCADE,
  plan_code              text NOT NULL REFERENCES public.plans(code) DEFAULT 'contractor_trial',
  status                 text NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'canceled', 'suspended')),
  trial_ends_at          timestamptz,
  current_period_end     timestamptz,
  grace_ends_at          timestamptz,
  cancel_at_period_end   boolean NOT NULL DEFAULT false,
  stripe_customer_id     text UNIQUE,
  stripe_subscription_id text UNIQUE,
  last_event_at          timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER trg_contractor_subs_updated_at BEFORE UPDATE ON public.contractor_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE FUNCTION public.mirror_contractor_status()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE public.contractors SET status = CASE NEW.status
    WHEN 'trialing' THEN 'trial' WHEN 'active' THEN 'active' WHEN 'past_due' THEN 'past_due'
    WHEN 'canceled' THEN 'cancelled' ELSE 'suspended' END
  WHERE id = NEW.contractor_id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_contractor_subs_mirror AFTER INSERT OR UPDATE OF status ON public.contractor_subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.mirror_contractor_status();

-- ---------------------------------------------------------------------------
-- 3. Helpers de membresía y acceso del contratista
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.is_contractor_member(p_contractor uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.contractor_members
    WHERE contractor_id = p_contractor AND user_id = auth.uid() AND status = 'active'
  );
$$;

CREATE FUNCTION public.has_contractor_role(p_contractor uuid, p_roles text[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.contractor_members
    WHERE contractor_id = p_contractor AND user_id = auth.uid() AND status = 'active' AND role = ANY(p_roles)
  );
$$;

CREATE FUNCTION public.contractor_access(p_contractor uuid)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE
    WHEN s.status = 'active' THEN 'full'
    WHEN s.status = 'trialing' AND (s.trial_ends_at IS NULL OR s.trial_ends_at > now()) THEN 'full'
    WHEN s.status = 'past_due' AND s.grace_ends_at IS NOT NULL AND s.grace_ends_at > now() THEN 'full'
    WHEN s.status = 'canceled' AND s.current_period_end IS NOT NULL AND s.current_period_end > now() THEN 'full'
    ELSE 'restricted'
  END
  FROM public.contractor_subscriptions s WHERE s.contractor_id = p_contractor;
$$;

-- ---------------------------------------------------------------------------
-- 4. RPCs del contratista (crear cuenta, vincular cliente A, gestionar vínculo)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.create_contractor(p_name text, p_slug text, p_tax_id text DEFAULT '')
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid  uuid := auth.uid();
  v_id   uuid;
  v_name text := trim(coalesce(p_name, ''));
  v_slug text := lower(trim(coalesce(p_slug, '')));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  IF char_length(v_name) < 2 OR char_length(v_name) > 160 THEN
    RAISE EXCEPTION 'El nombre debe tener entre 2 y 160 caracteres.' USING ERRCODE = '22023';
  END IF;
  IF v_slug !~ '^[a-z0-9][a-z0-9-]{1,62}$' THEN
    RAISE EXCEPTION 'Identificador inválido.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.contractors (name, slug, tax_id, owner_id)
  VALUES (v_name, v_slug, left(trim(coalesce(p_tax_id, '')), 60), v_uid)
  RETURNING id INTO v_id;

  INSERT INTO public.contractor_members (contractor_id, user_id, role, status)
  VALUES (v_id, v_uid, 'ext_admin', 'active');

  INSERT INTO public.contractor_subscriptions (contractor_id, plan_code, status, trial_ends_at)
  VALUES (v_id, 'contractor_trial', 'trialing', now() + interval '14 days');

  RETURN v_id;
END;
$$;

CREATE FUNCTION public.link_contractor_company(p_contractor uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_tenant  uuid;
  v_max     int;
  v_used    int;
  v_link_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.external_companies WHERE id = p_company;
  IF NOT FOUND THEN RAISE EXCEPTION 'Empresa externa no encontrada.' USING ERRCODE = 'P0002'; END IF;

  -- Puede vincular un responsable de B que también es ext_admin en la ficha de A, o un admin/coordinator de A.
  IF NOT (
    (public.has_contractor_role(p_contractor, ARRAY['ext_admin']) AND public.external_role(p_company) = 'ext_admin')
    OR public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator'])
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para vincular esta empresa.' USING ERRCODE = '42501';
  END IF;

  IF public.contractor_access(p_contractor) <> 'full' THEN
    RAISE EXCEPTION 'Tu plan de contratista no está activo. Renueva tu plan para vincular más clientes.' USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(p.max_clients, 3) INTO v_max
  FROM public.contractor_subscriptions s JOIN public.plans p ON p.code = s.plan_code
  WHERE s.contractor_id = p_contractor;

  SELECT count(*) INTO v_used
  FROM public.contractor_links
  WHERE contractor_id = p_contractor AND status = 'active' AND tenant_id <> v_tenant;

  IF v_used >= v_max THEN
    RAISE EXCEPTION 'Llegaste al límite de tu plan contratista (% clientes activos). Cambia de plan para agregar más.', v_max USING ERRCODE = '53400';
  END IF;

  UPDATE public.external_companies SET contractor_id = p_contractor WHERE id = p_company;

  INSERT INTO public.contractor_links (tenant_id, contractor_id, external_company_id, status, created_by)
  VALUES (v_tenant, p_contractor, p_company, 'active', v_uid)
  ON CONFLICT (tenant_id, contractor_id) DO UPDATE
    SET external_company_id = EXCLUDED.external_company_id, status = 'active', updated_at = now()
  RETURNING id INTO v_link_id;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_tenant, v_uid, 'contractor.linked', 'contractor_link', v_link_id::text,
          jsonb_build_object('contractor_id', p_contractor, 'external_company_id', p_company));

  RETURN v_link_id;
END;
$$;

CREATE FUNCTION public.set_contractor_link_status(p_link uuid, p_status text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_link public.contractor_links;
BEGIN
  IF p_status NOT IN ('active', 'paused', 'revoked') THEN
    RAISE EXCEPTION 'Estado de vínculo inválido.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_link FROM public.contractor_links WHERE id = p_link;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vínculo no encontrado.' USING ERRCODE = 'P0002'; END IF;
  IF NOT (
    public.has_tenant_role(v_link.tenant_id, ARRAY['admin', 'coordinator'])
    OR public.has_contractor_role(v_link.contractor_id, ARRAY['ext_admin'])
  ) THEN
    RAISE EXCEPTION 'No tienes permiso para cambiar este vínculo.' USING ERRCODE = '42501';
  END IF;

  UPDATE public.contractor_links SET status = p_status, updated_at = now() WHERE id = p_link;

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_link.tenant_id, auth.uid(), 'contractor.link_status', 'contractor_link', p_link::text,
          jsonb_build_object('status', p_status));
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Facturación del contratista (resumen + Stripe webhook/customer)
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.contractor_billing_overview(p_contractor uuid)
RETURNS TABLE (
  plan_code text, plan_name text, status text, access text, trial_ends_at timestamptz,
  current_period_end timestamptz, grace_ends_at timestamptz, cancel_at_period_end boolean,
  max_technicians int, used_technicians int, max_clients int, used_clients int,
  can_manage boolean, has_billing boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT s.plan_code, p.name, s.status, public.contractor_access(s.contractor_id), s.trial_ends_at,
         s.current_period_end, s.grace_ends_at, s.cancel_at_period_end,
         p.max_externals,
         (SELECT count(*)::int FROM public.contractor_members cm WHERE cm.contractor_id = s.contractor_id AND cm.status = 'active'),
         COALESCE(p.max_clients, 3),
         (SELECT count(*)::int FROM public.contractor_links cl WHERE cl.contractor_id = s.contractor_id AND cl.status = 'active'),
         public.has_contractor_role(s.contractor_id, ARRAY['ext_admin']),
         s.stripe_customer_id IS NOT NULL
  FROM public.contractor_subscriptions s JOIN public.plans p ON p.code = s.plan_code
  WHERE s.contractor_id = p_contractor AND public.is_contractor_member(p_contractor);
$$;

CREATE FUNCTION public.set_contractor_stripe_customer(p_contractor uuid, p_customer text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE public.contractor_subscriptions
  SET stripe_customer_id = p_customer, updated_at = now()
  WHERE contractor_id = p_contractor AND stripe_customer_id IS NULL;
$$;

CREATE FUNCTION public.apply_contractor_billing_event(
  p_event_id text, p_type text, p_created timestamptz,
  p_contractor uuid, p_customer text, p_subscription text, p_patch jsonb
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_rows       int;
  v_contractor uuid := p_contractor;
  v_sub        public.contractor_subscriptions%ROWTYPE;
  v_status     text;
  v_plan       text;
BEGIN
  INSERT INTO public.stripe_events (id, type) VALUES (p_event_id, p_type) ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN 'duplicate';
  END IF;

  IF v_contractor IS NULL AND p_subscription IS NOT NULL THEN
    SELECT contractor_id INTO v_contractor FROM public.contractor_subscriptions WHERE stripe_subscription_id = p_subscription;
  END IF;
  IF v_contractor IS NULL AND p_customer IS NOT NULL THEN
    SELECT contractor_id INTO v_contractor FROM public.contractor_subscriptions WHERE stripe_customer_id = p_customer;
  END IF;
  SELECT * INTO v_sub FROM public.contractor_subscriptions WHERE contractor_id = v_contractor FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE public.stripe_events SET outcome = 'unknown_contractor' WHERE id = p_event_id;
    RETURN 'unknown_contractor';
  END IF;

  IF (v_sub.stripe_subscription_id IS NOT NULL AND p_subscription IS NOT NULL AND v_sub.stripe_subscription_id <> p_subscription
      AND v_sub.status <> 'canceled')
     OR (p_customer IS NOT NULL AND EXISTS (SELECT 1 FROM public.contractor_subscriptions o WHERE o.stripe_customer_id = p_customer AND o.contractor_id <> v_contractor))
     OR (p_subscription IS NOT NULL AND EXISTS (SELECT 1 FROM public.contractor_subscriptions o WHERE o.stripe_subscription_id = p_subscription AND o.contractor_id <> v_contractor))
     OR (v_sub.stripe_customer_id IS NOT NULL AND p_customer IS NOT NULL AND v_sub.stripe_customer_id <> p_customer) THEN
    UPDATE public.stripe_events SET outcome = 'mismatch' WHERE id = p_event_id;
    RETURN 'mismatch';
  END IF;

  IF v_sub.last_event_at IS NOT NULL AND p_created < v_sub.last_event_at THEN
    UPDATE public.stripe_events SET outcome = 'stale' WHERE id = p_event_id;
    RETURN 'stale';
  END IF;

  v_status := p_patch ->> 'status';
  v_plan := p_patch ->> 'plan_code';
  IF (v_status IS NOT NULL AND v_status NOT IN ('trialing', 'active', 'past_due', 'canceled', 'suspended'))
     OR (v_plan IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE code = v_plan AND audience = 'contractor')) THEN
    UPDATE public.stripe_events SET outcome = 'invalid' WHERE id = p_event_id;
    RETURN 'invalid';
  END IF;

  IF v_sub.status = 'suspended' AND v_status IS NOT NULL THEN
    v_status := NULL;
  END IF;

  UPDATE public.contractor_subscriptions SET
    plan_code = COALESCE(v_plan, plan_code),
    status = COALESCE(v_status, status),
    stripe_customer_id = COALESCE(stripe_customer_id, p_customer),
    stripe_subscription_id = CASE WHEN p_subscription IS NOT NULL THEN p_subscription ELSE stripe_subscription_id END,
    current_period_end = CASE WHEN p_patch ? 'current_period_end' THEN NULLIF(p_patch ->> 'current_period_end', '')::timestamptz ELSE current_period_end END,
    cancel_at_period_end = COALESCE((p_patch ->> 'cancel_at_period_end')::boolean, cancel_at_period_end),
    grace_ends_at = CASE
      WHEN v_status = 'past_due' AND v_sub.status <> 'past_due' THEN now() + interval '7 days'
      WHEN v_status = 'active' THEN NULL
      ELSE grace_ends_at
    END,
    last_event_at = p_created,
    updated_at = now()
  WHERE contractor_id = v_contractor;

  UPDATE public.stripe_events SET outcome = 'applied' WHERE id = p_event_id;
  RETURN 'applied';
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Órdenes de mantenimiento externo: aceptar/rechazar, tipo y equipo
-- ---------------------------------------------------------------------------
ALTER TABLE public.work_requests
  ADD COLUMN IF NOT EXISTS offer_status text NOT NULL DEFAULT 'accepted'
    CHECK (offer_status IN ('pending', 'accepted', 'declined')),
  ADD COLUMN IF NOT EXISTS declined_reason text NOT NULL DEFAULT ''
    CHECK (char_length(declined_reason) <= 500),
  ADD COLUMN IF NOT EXISTS maintenance_kind text NOT NULL DEFAULT 'general'
    CHECK (maintenance_kind IN ('general', 'corrective', 'preventive')),
  ADD COLUMN IF NOT EXISTS equipment_label text NOT NULL DEFAULT ''
    CHECK (char_length(equipment_label) <= 260);

-- Al ofrecer una OT desde QSS: guarda tipo (preventivo/correctivo), equipo y queda pendiente de aceptación.
CREATE OR REPLACE FUNCTION public.offer_qss_order(p_order uuid, p_company uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o public.qss_orders;
  v_work uuid;
  v_priority text;
  v_kind text;
  v_title text;
  v_location text;
  v_equip text;
BEGIN
  SELECT * INTO o FROM public.qss_orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'OT no encontrada' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(o.tenant_id, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para ofrecer OT' USING ERRCODE = '42501';
  END IF;
  IF o.state <> 'open' THEN RAISE EXCEPTION 'Esa OT ya está cerrada en QSS' USING ERRCODE = '55000'; END IF;
  IF o.work_request_id IS NOT NULL THEN RAISE EXCEPTION 'Esa OT ya fue ofrecida' USING ERRCODE = '55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.external_companies WHERE id = p_company AND tenant_id = o.tenant_id AND status = 'active') THEN
    RAISE EXCEPTION 'Empresa externa no disponible' USING ERRCODE = 'P0002';
  END IF;

  v_priority := CASE lower(o.priority) WHEN 'critical' THEN 'urgent' WHEN 'urgent' THEN 'urgent' WHEN 'high' THEN 'high' WHEN 'low' THEN 'low' ELSE 'normal' END;
  v_kind := CASE
    WHEN lower(o.order_type) ~ '(preventiv|pm)' THEN 'preventive'
    WHEN lower(o.order_type) ~ '(correctiv|cm|emerg|falla)' THEN 'corrective'
    ELSE 'general'
  END;
  v_title := left(btrim(COALESCE(NULLIF(btrim(o.title), ''), 'OT ' || o.folio)), 160);
  IF char_length(v_title) < 3 THEN v_title := left('OT ' || COALESCE(NULLIF(o.folio, ''), v_title, 'QSS'), 160); END IF;
  v_equip := trim(both ' ' from o.equipment_code || ' ' || o.equipment_name);
  v_location := left(v_equip, 200);

  v_work := public.create_work_request(
    p_company, v_title,
    left(trim(both ' ' from 'Orden ' || o.folio || CASE WHEN o.order_type <> '' THEN ' · ' || o.order_type ELSE '' END), 4000),
    v_location, v_priority, NULL, ARRAY[]::text[], left(o.folio, 80)
  );

  UPDATE public.work_requests
  SET qss_order_id = o.id,
      offer_status = 'pending',
      maintenance_kind = v_kind,
      equipment_label = left(v_equip, 260)
  WHERE id = v_work;

  UPDATE public.qss_orders SET work_request_id = v_work, updated_at = now() WHERE id = o.id;
  RETURN v_work;
END;
$$;

CREATE FUNCTION public.set_work_maintenance_meta(p_request uuid, p_kind text, p_equipment text, p_offer_pending boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tenant uuid;
BEGIN
  IF p_kind NOT IN ('general', 'corrective', 'preventive') THEN
    RAISE EXCEPTION 'Tipo de mantenimiento inválido.' USING ERRCODE = '22023';
  END IF;
  SELECT tenant_id INTO v_tenant FROM public.work_requests WHERE id = p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF NOT public.has_tenant_role(v_tenant, ARRAY['admin', 'coordinator']) THEN
    RAISE EXCEPTION 'No tienes permiso para actualizar esta solicitud.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.work_requests
  SET maintenance_kind = p_kind,
      equipment_label = left(trim(coalesce(p_equipment, '')), 260),
      offer_status = CASE WHEN p_offer_pending THEN 'pending' ELSE offer_status END,
      updated_at = now()
  WHERE id = p_request;
END;
$$;

CREATE FUNCTION public.accept_work_offer(p_request uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_w public.work_requests;
BEGIN
  SELECT * INTO v_w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF public.external_role(v_w.external_company_id) NOT IN ('ext_admin', 'ext_technician') THEN
    RAISE EXCEPTION 'No tienes permiso para aceptar esta orden.' USING ERRCODE = '42501';
  END IF;
  IF v_w.status IN ('completed', 'canceled') THEN
    RAISE EXCEPTION 'Esta orden ya está cerrada.' USING ERRCODE = '55000';
  END IF;
  IF v_w.offer_status = 'accepted' THEN
    RETURN;
  END IF;

  UPDATE public.work_requests
  SET offer_status = 'accepted', declined_reason = '', updated_at = now()
  WHERE id = p_request;

  PERFORM public.work_log(p_request, v_w.tenant_id, 'offer_accepted', NULL, NULL, '');
  PERFORM public.work_notify_staff(v_w.tenant_id, 'Orden aceptada: ' || v_w.title, 'La empresa externa aceptó la orden de mantenimiento.', p_request);

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id)
  VALUES (v_w.tenant_id, auth.uid(), 'work.offer_accepted', 'work_request', p_request::text);
END;
$$;

CREATE FUNCTION public.decline_work_offer(p_request uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_w      public.work_requests;
  v_reason text := left(trim(coalesce(p_reason, '')), 500);
BEGIN
  IF char_length(v_reason) < 3 THEN
    RAISE EXCEPTION 'Indica un motivo de rechazo (mínimo 3 caracteres).' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_w FROM public.work_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Solicitud no encontrada.' USING ERRCODE = 'P0002'; END IF;
  IF public.external_role(v_w.external_company_id) <> 'ext_admin' THEN
    RAISE EXCEPTION 'Solo el responsable de la empresa externa puede rechazar una orden.' USING ERRCODE = '42501';
  END IF;
  IF v_w.status NOT IN ('open', 'assigned') THEN
    RAISE EXCEPTION 'Solo se puede rechazar una orden que aún no ha iniciado.' USING ERRCODE = '55000';
  END IF;

  UPDATE public.work_requests
  SET offer_status = 'declined',
      declined_reason = v_reason,
      status = 'canceled',
      updated_at = now()
  WHERE id = p_request;

  -- Si vino de QSS, libera la OT para que el coordinador pueda ofrecerla a otro contratista.
  IF v_w.qss_order_id IS NOT NULL THEN
    UPDATE public.qss_orders SET work_request_id = NULL, updated_at = now()
    WHERE id = v_w.qss_order_id AND work_request_id = p_request;
  END IF;

  PERFORM public.work_log(p_request, v_w.tenant_id, 'offer_declined', NULL, NULL, v_reason);
  PERFORM public.work_notify_staff(v_w.tenant_id, 'Orden rechazada: ' || v_w.title, v_reason, p_request);

  INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
  VALUES (v_w.tenant_id, auth.uid(), 'work.offer_declined', 'work_request', p_request::text,
          jsonb_build_object('reason', v_reason));
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. RLS y permisos
-- ---------------------------------------------------------------------------
ALTER TABLE public.contractors              ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_members       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_links         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractors              FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_members       FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_links         FORCE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_subscriptions FORCE ROW LEVEL SECURITY;

CREATE POLICY contractors_select ON public.contractors FOR SELECT TO authenticated
  USING (
    public.is_contractor_member(id)
    OR EXISTS (
      SELECT 1 FROM public.contractor_links cl
      WHERE cl.contractor_id = contractors.id AND public.is_tenant_member(cl.tenant_id)
    )
  );

CREATE POLICY contractor_members_select ON public.contractor_members FOR SELECT TO authenticated
  USING (public.is_contractor_member(contractor_id));

CREATE POLICY contractor_links_select ON public.contractor_links FOR SELECT TO authenticated
  USING (public.is_contractor_member(contractor_id) OR public.is_tenant_member(tenant_id));

CREATE POLICY contractor_subs_select ON public.contractor_subscriptions FOR SELECT TO authenticated
  USING (public.is_contractor_member(contractor_id));

REVOKE ALL ON public.contractors, public.contractor_members, public.contractor_links, public.contractor_subscriptions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.contractors, public.contractor_members, public.contractor_links TO authenticated;
GRANT SELECT (contractor_id, plan_code, status, trial_ends_at, current_period_end, grace_ends_at, cancel_at_period_end)
  ON public.contractor_subscriptions TO authenticated;

REVOKE ALL ON FUNCTION
  public.mirror_contractor_status(),
  public.is_contractor_member(uuid),
  public.has_contractor_role(uuid, text[]),
  public.contractor_access(uuid),
  public.create_contractor(text, text, text),
  public.link_contractor_company(uuid, uuid),
  public.set_contractor_link_status(uuid, text),
  public.contractor_billing_overview(uuid),
  public.set_contractor_stripe_customer(uuid, text),
  public.apply_contractor_billing_event(text, text, timestamptz, uuid, text, text, jsonb),
  public.set_work_maintenance_meta(uuid, text, text, boolean),
  public.accept_work_offer(uuid),
  public.decline_work_offer(uuid, text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.is_contractor_member(uuid),
  public.has_contractor_role(uuid, text[]),
  public.contractor_access(uuid),
  public.create_contractor(text, text, text),
  public.link_contractor_company(uuid, uuid),
  public.set_contractor_link_status(uuid, text),
  public.contractor_billing_overview(uuid),
  public.set_work_maintenance_meta(uuid, text, text, boolean),
  public.accept_work_offer(uuid),
  public.decline_work_offer(uuid, text)
TO authenticated;

GRANT EXECUTE ON FUNCTION
  public.set_contractor_stripe_customer(uuid, text),
  public.apply_contractor_billing_event(text, text, timestamptz, uuid, text, text, jsonb)
TO service_role;

-- ===== 20261213000030_qss_offer_writeback.sql =====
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

-- ===== 20261213000031_qss_provider_snapshot.sql =====
-- QSS Communication · Migración 31: foto de proveedores para el directorio de QSS.
-- Solo el servidor (service_role) la lee, para enviarla a QSS con la API Key de la empresa.
CREATE OR REPLACE FUNCTION public.qss_provider_snapshot(p_tenant uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'ref', c.id::text,
    'name', c.name,
    'kind', CASE WHEN c.kind IN ('technician', 'mechanic') THEN 'individual' ELSE 'company' END,
    'taxId', c.tax_id,
    'contactName', c.contact_name,
    'contactEmail', c.contact_email,
    'contactPhone', c.contact_phone,
    'status', CASE WHEN c.status = 'active' THEN 'active' ELSE 'inactive' END,
    'peopleActive', (SELECT count(*) FROM public.external_members m WHERE m.external_company_id = c.id AND m.status = 'active'),
    'peopleApt', (SELECT count(*) FROM public.external_members m
                   WHERE m.external_company_id = c.id AND m.status = 'active' AND m.role IN ('ext_admin', 'ext_technician')
                     AND public.member_is_apt(p_tenant, c.id, m.id)),
    'docsExpiring', (SELECT count(*) FROM public.compliance_items(p_tenant) i WHERE i.company_id = c.id AND i.state = 'expiring'),
    'docsExpired', (SELECT count(*) FROM public.compliance_items(p_tenant) i WHERE i.company_id = c.id AND i.state = 'expired'),
    'openWorks', (SELECT count(*) FROM public.work_requests w
                   WHERE w.external_company_id = c.id AND w.status IN ('open', 'assigned', 'in_progress', 'submitted', 'rework')),
    'rating', (SELECT round(avg((r.quality + r.punctuality + r.safety) / 3.0), 2) FROM public.work_ratings r WHERE r.external_company_id = c.id),
    'ratingsCount', (SELECT count(*) FROM public.work_ratings r WHERE r.external_company_id = c.id)
  ) ORDER BY c.name), '[]'::jsonb)
  FROM public.external_companies c
  WHERE c.tenant_id = p_tenant
$$;
REVOKE ALL ON FUNCTION public.qss_provider_snapshot(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.qss_provider_snapshot(uuid) TO service_role;

-- ===== 20261213000032_work_comments.sql =====
-- QSS Communication · Migración 32: comentarios en los trabajos, sincronizados con las órdenes de QSS.
-- · add_work_comment: el personal o el proveedor escribe un comentario en el trabajo (queda en su historial).
-- · Si el trabajo está ligado a una OT de QSS y la conexión permite escribir, el comentario se envía a QSS.
-- · qss_ingest acepta 'work_order.commented': un comentario hecho en QSS aparece en el historial del trabajo.

ALTER TABLE public.qss_outbox DROP CONSTRAINT IF EXISTS qss_outbox_action_check;
ALTER TABLE public.qss_outbox ADD CONSTRAINT qss_outbox_action_check
  CHECK (action IN ('offered', 'accepted', 'declined', 'start', 'complete') OR action ~ '^comment:[0-9a-f-]{36}$');

-- Avisa a quien trabaja el trabajo (el técnico asignado y los responsables del proveedor).
CREATE OR REPLACE FUNCTION public.work_notify_external(p_request uuid, p_title text, p_body text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w record;
  r record;
BEGIN
  SELECT tenant_id, external_company_id, assigned_member_id INTO w FROM public.work_requests WHERE id = p_request;
  IF NOT FOUND THEN RETURN; END IF;
  FOR r IN
    SELECT DISTINCT m.user_id FROM public.external_members m
     WHERE m.external_company_id = w.external_company_id AND m.status = 'active'
       AND (m.role = 'ext_admin' OR m.id = w.assigned_member_id)
       AND m.user_id <> COALESCE(auth.uid(), '00000000-0000-0000-0000-000000000000')
  LOOP
    PERFORM public.notify(w.tenant_id, r.user_id, 'work', p_title, p_body, 'work', p_request);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.add_work_comment(p_request uuid, p_body text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  w record;
  v_body text := btrim(COALESCE(p_body, ''));
  v_is_staff boolean;
  v_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Autenticación requerida' USING ERRCODE = '28000'; END IF;
  IF char_length(v_body) < 1 OR char_length(v_body) > 1000 THEN
    RAISE EXCEPTION 'El comentario debe tener entre 1 y 1000 caracteres.' USING ERRCODE = '22023';
  END IF;
  SELECT r.id, r.tenant_id, r.external_company_id, r.assigned_member_id, r.title, r.status INTO w
    FROM public.work_requests r WHERE r.id = p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trabajo no encontrado' USING ERRCODE = 'P0002'; END IF;

  v_is_staff := public.has_tenant_role(w.tenant_id, ARRAY['admin', 'coordinator']);
  IF NOT v_is_staff AND NOT EXISTS (
    SELECT 1 FROM public.external_members m
     JOIN public.external_companies c ON c.id = m.external_company_id AND c.status = 'active'
     WHERE m.external_company_id = w.external_company_id AND m.user_id = auth.uid() AND m.status = 'active'
       AND (m.role = 'ext_admin' OR (m.role = 'ext_technician' AND m.id = w.assigned_member_id))
  ) THEN
    RAISE EXCEPTION 'Sin acceso' USING ERRCODE = '42501';
  END IF;
  IF w.status = 'canceled' THEN RAISE EXCEPTION 'El trabajo está cancelado' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, note)
  VALUES (w.id, w.tenant_id, 'comment', auth.uid(), v_body) RETURNING id INTO v_id;

  IF v_is_staff THEN
    PERFORM public.work_notify_external(w.id, 'Nuevo comentario: ' || w.title, left(v_body, 200));
  ELSE
    PERFORM public.work_notify_staff(w.tenant_id, 'Nuevo comentario: ' || w.title, left(v_body, 200), w.id);
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.add_work_comment(uuid, text), public.work_notify_external(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_work_comment(uuid, text) TO authenticated;

-- Un comentario del trabajo se encola hacia QSS (una fila por comentario: la acción lleva su id).
CREATE OR REPLACE FUNCTION public.qss_enqueue_comment()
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
    FROM public.profiles p WHERE p.id = NEW.actor_id;
  INSERT INTO public.qss_outbox (tenant_id, work_request_id, qss_order_id, action, payload)
  VALUES (NEW.tenant_id, NEW.request_id, v_order, 'comment:' || NEW.id::text,
          jsonb_build_object('body', NEW.note, 'author', COALESCE(v_author, 'Usuario')))
  ON CONFLICT (work_request_id, action) DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.qss_enqueue_comment() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_qss_comment ON public.work_events;
CREATE TRIGGER trg_qss_comment
  AFTER INSERT ON public.work_events
  FOR EACH ROW WHEN (NEW.kind = 'comment')
  EXECUTE FUNCTION public.qss_enqueue_comment();

-- Evento nuevo desde QSS: 'work_order.commented'. Misma función que antes, con la rama del comentario.
CREATE OR REPLACE FUNCTION public.qss_ingest(p_tenant uuid, p_delivery text, p_event text, p_data jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id text := NULLIF(trim(p_data ->> 'orderId'), '');
  v_state text;
  v_row public.qss_orders;
  v_completed timestamptz;
  v_body text;
  v_author text;
BEGIN
  IF p_event NOT IN ('work_order.created', 'work_order.completed', 'work_order.sync', 'work_order.commented') OR v_id IS NULL OR char_length(v_id) > 120 THEN
    RETURN 'ignored';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = p_tenant) THEN
    RETURN 'ignored';
  END IF;
  INSERT INTO public.qss_events (tenant_id, delivery_id, event_type) VALUES (p_tenant, left(p_delivery, 200), p_event)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  IF p_event = 'work_order.commented' THEN
    v_body := left(btrim(COALESCE(p_data ->> 'body', '')), 900);
    v_author := left(btrim(COALESCE(NULLIF(p_data ->> 'authorName', ''), 'QSS')), 80);
    SELECT * INTO v_row FROM public.qss_orders WHERE tenant_id = p_tenant AND qss_order_id = v_id;
    IF NOT FOUND OR v_row.work_request_id IS NULL OR v_body = '' THEN RETURN 'ignored'; END IF;
    INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, note)
    VALUES (v_row.work_request_id, p_tenant, 'qss_comment', NULL, left('[QSS · ' || v_author || '] ' || v_body, 1000));
    PERFORM public.work_notify_external(v_row.work_request_id, 'Comentario de QSS en ' || v_row.folio, left(v_body, 200));
    RETURN 'applied';
  END IF;

  v_state := CASE
    WHEN p_event = 'work_order.completed' THEN 'completed'
    WHEN p_data ->> 'status' = 'completed' THEN 'completed'
    WHEN p_data ->> 'status' IN ('cancelled', 'rejected') THEN 'closed'
    ELSE 'open' END;
  BEGIN
    v_completed := NULLIF(p_data ->> 'completedAt', '')::timestamptz;
  EXCEPTION WHEN others THEN v_completed := NULL;
  END;

  INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title, order_type, priority, equipment_code, equipment_name, state, completed_at)
  VALUES (p_tenant, v_id, left(coalesce(p_data ->> 'folio', ''), 60), left(coalesce(p_data ->> 'title', ''), 200),
          left(coalesce(p_data ->> 'orderType', ''), 40), left(coalesce(p_data ->> 'priority', ''), 40),
          left(coalesce(p_data ->> 'equipmentCode', ''), 60), left(coalesce(p_data ->> 'equipmentName', ''), 200),
          v_state, CASE WHEN v_state = 'completed' THEN coalesce(v_completed, now()) END)
  ON CONFLICT (tenant_id, qss_order_id) DO UPDATE SET
    folio = CASE WHEN EXCLUDED.folio <> '' THEN EXCLUDED.folio ELSE qss_orders.folio END,
    title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE qss_orders.title END,
    order_type = CASE WHEN EXCLUDED.order_type <> '' THEN EXCLUDED.order_type ELSE qss_orders.order_type END,
    priority = CASE WHEN EXCLUDED.priority <> '' THEN EXCLUDED.priority ELSE qss_orders.priority END,
    equipment_code = CASE WHEN EXCLUDED.equipment_code <> '' THEN EXCLUDED.equipment_code ELSE qss_orders.equipment_code END,
    equipment_name = CASE WHEN EXCLUDED.equipment_name <> '' THEN EXCLUDED.equipment_name ELSE qss_orders.equipment_name END,
    -- Una OT cerrada en QSS no se reabre por un evento atrasado.
    state = CASE WHEN qss_orders.state = 'open' THEN EXCLUDED.state ELSE qss_orders.state END,
    completed_at = COALESCE(qss_orders.completed_at, EXCLUDED.completed_at),
    updated_at = now()
  RETURNING * INTO v_row;

  UPDATE public.qss_connections SET last_event_at = now() WHERE tenant_id = p_tenant AND p_event <> 'work_order.sync';
  -- Si QSS la cerró por su lado mientras el externo sigue trabajando, se avisa al personal.
  IF v_row.state = 'completed' AND v_row.work_request_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.work_requests w WHERE w.id = v_row.work_request_id AND w.status NOT IN ('completed', 'canceled')) THEN
    PERFORM public.work_notify_staff(p_tenant, 'QSS marcó completada una OT en curso: ' || v_row.folio, v_row.title, v_row.work_request_id);
  END IF;
  RETURN 'applied';
END;
$$;

-- ===== 20261213000033_evidence_to_qss.sql =====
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

-- ===== 20261213000034_qss_review.sql =====
-- QSS Communication · Migración 34: el cierre hecho en QSS se refleja aquí.
-- · qss_ingest acepta 'work_order.reviewed': si el supervisor aprueba el cierre en QSS y el proveedor ya
--   entregó el reporte, el trabajo pasa a completado; si lo devuelve, a corrección, con su nota.
-- · Ese cambio no se envía de regreso a QSS (sin ciclo).

CREATE OR REPLACE FUNCTION public.qss_enqueue_writeback()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_company_name text;
BEGIN
  -- Un cambio que ya viene de QSS (aprobación o devolución) no se devuelve a QSS.
  IF NEW.qss_order_id IS NULL OR COALESCE(current_setting('qss.from_qss', true), '') = '1' THEN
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


CREATE OR REPLACE FUNCTION public.qss_ingest(p_tenant uuid, p_delivery text, p_event text, p_data jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_id text := NULLIF(trim(p_data ->> 'orderId'), '');
  v_state text;
  v_row public.qss_orders;
  v_completed timestamptz;
  v_body text;
  v_author text;
  v_work public.work_requests;
  v_user uuid;
BEGIN
  IF p_event NOT IN ('work_order.created', 'work_order.completed', 'work_order.sync', 'work_order.commented', 'work_order.reviewed') OR v_id IS NULL OR char_length(v_id) > 120 THEN
    RETURN 'ignored';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.qss_connections WHERE tenant_id = p_tenant) THEN
    RETURN 'ignored';
  END IF;
  INSERT INTO public.qss_events (tenant_id, delivery_id, event_type) VALUES (p_tenant, left(p_delivery, 200), p_event)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN 'duplicate'; END IF;

  IF p_event = 'work_order.reviewed' THEN
    SELECT * INTO v_row FROM public.qss_orders WHERE tenant_id = p_tenant AND qss_order_id = v_id;
    IF NOT FOUND OR v_row.work_request_id IS NULL OR p_data ->> 'decision' NOT IN ('approved', 'rejected') THEN RETURN 'ignored'; END IF;
    v_body := left(btrim(COALESCE(p_data ->> 'comment', '')), 500);
    v_author := left(btrim(COALESCE(NULLIF(p_data ->> 'reviewerName', ''), 'QSS')), 80);
    SELECT * INTO v_work FROM public.work_requests WHERE id = v_row.work_request_id AND tenant_id = p_tenant FOR UPDATE;
    IF NOT FOUND THEN RETURN 'ignored'; END IF;
    IF v_work.status <> 'submitted' THEN
      -- El proveedor aún no entrega el reporte (o ya está cerrado): solo se avisa al personal.
      IF v_work.status NOT IN ('completed', 'canceled') THEN
        PERFORM public.work_notify_staff(p_tenant,
          CASE WHEN p_data ->> 'decision' = 'approved' THEN 'QSS aprobó el cierre de ' ELSE 'QSS devolvió el cierre de ' END || v_row.folio || ' pero el trabajo sigue en curso',
          left(v_body, 200), v_work.id);
      END IF;
      RETURN 'applied';
    END IF;
    IF p_data ->> 'decision' = 'rejected' AND char_length(v_body) < 3 THEN v_body := 'QSS devolvió el trabajo para corrección.'; END IF;
    -- La decisión viene de QSS: no se devuelve a QSS.
    PERFORM set_config('qss.from_qss', '1', true);
    UPDATE public.work_reports SET decision = p_data ->> 'decision', review_note = v_body, reviewed_at = now()
     WHERE request_id = v_work.id AND decision IS NULL;
    UPDATE public.work_requests
       SET status = CASE WHEN p_data ->> 'decision' = 'approved' THEN 'completed' ELSE 'rework' END,
           completed_at = CASE WHEN p_data ->> 'decision' = 'approved' THEN now() END, updated_at = now()
     WHERE id = v_work.id;
    IF p_data ->> 'decision' = 'approved' THEN
      UPDATE public.qss_orders SET state = 'completed', completed_at = COALESCE(completed_at, now()), updated_at = now() WHERE id = v_row.id AND state = 'open';
    END IF;
    INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, note)
    VALUES (v_work.id, p_tenant, 'review_' || (p_data ->> 'decision'), NULL, left('[QSS · ' || v_author || '] ' || v_body, 500));
    INSERT INTO public.audit_logs (tenant_id, actor_id, action, entity_type, entity_id, details)
    VALUES (p_tenant, NULL, 'work.' || (p_data ->> 'decision'), 'work_request', v_work.id::text, jsonb_build_object('title', v_work.title, 'source', 'qss'));
    SELECT user_id INTO v_user FROM public.external_members WHERE id = v_work.assigned_member_id;
    IF v_user IS NOT NULL THEN
      PERFORM public.notify(p_tenant, v_user, 'work',
        CASE WHEN p_data ->> 'decision' = 'approved' THEN 'Trabajo aprobado: ' ELSE 'Trabajo con correcciones: ' END || v_work.title,
        left(v_body, 300), 'work', v_work.id);
    END IF;
    RETURN 'applied';
  END IF;

  IF p_event = 'work_order.commented' THEN
    v_body := left(btrim(COALESCE(p_data ->> 'body', '')), 900);
    v_author := left(btrim(COALESCE(NULLIF(p_data ->> 'authorName', ''), 'QSS')), 80);
    SELECT * INTO v_row FROM public.qss_orders WHERE tenant_id = p_tenant AND qss_order_id = v_id;
    IF NOT FOUND OR v_row.work_request_id IS NULL OR v_body = '' THEN RETURN 'ignored'; END IF;
    INSERT INTO public.work_events (request_id, tenant_id, kind, actor_id, note)
    VALUES (v_row.work_request_id, p_tenant, 'qss_comment', NULL, left('[QSS · ' || v_author || '] ' || v_body, 1000));
    PERFORM public.work_notify_external(v_row.work_request_id, 'Comentario de QSS en ' || v_row.folio, left(v_body, 200));
    RETURN 'applied';
  END IF;

  v_state := CASE
    WHEN p_event = 'work_order.completed' THEN 'completed'
    WHEN p_data ->> 'status' = 'completed' THEN 'completed'
    WHEN p_data ->> 'status' IN ('cancelled', 'rejected') THEN 'closed'
    ELSE 'open' END;
  BEGIN
    v_completed := NULLIF(p_data ->> 'completedAt', '')::timestamptz;
  EXCEPTION WHEN others THEN v_completed := NULL;
  END;

  INSERT INTO public.qss_orders (tenant_id, qss_order_id, folio, title, order_type, priority, equipment_code, equipment_name, state, completed_at)
  VALUES (p_tenant, v_id, left(coalesce(p_data ->> 'folio', ''), 60), left(coalesce(p_data ->> 'title', ''), 200),
          left(coalesce(p_data ->> 'orderType', ''), 40), left(coalesce(p_data ->> 'priority', ''), 40),
          left(coalesce(p_data ->> 'equipmentCode', ''), 60), left(coalesce(p_data ->> 'equipmentName', ''), 200),
          v_state, CASE WHEN v_state = 'completed' THEN coalesce(v_completed, now()) END)
  ON CONFLICT (tenant_id, qss_order_id) DO UPDATE SET
    folio = CASE WHEN EXCLUDED.folio <> '' THEN EXCLUDED.folio ELSE qss_orders.folio END,
    title = CASE WHEN EXCLUDED.title <> '' THEN EXCLUDED.title ELSE qss_orders.title END,
    order_type = CASE WHEN EXCLUDED.order_type <> '' THEN EXCLUDED.order_type ELSE qss_orders.order_type END,
    priority = CASE WHEN EXCLUDED.priority <> '' THEN EXCLUDED.priority ELSE qss_orders.priority END,
    equipment_code = CASE WHEN EXCLUDED.equipment_code <> '' THEN EXCLUDED.equipment_code ELSE qss_orders.equipment_code END,
    equipment_name = CASE WHEN EXCLUDED.equipment_name <> '' THEN EXCLUDED.equipment_name ELSE qss_orders.equipment_name END,
    -- Una OT cerrada en QSS no se reabre por un evento atrasado.
    state = CASE WHEN qss_orders.state = 'open' THEN EXCLUDED.state ELSE qss_orders.state END,
    completed_at = COALESCE(qss_orders.completed_at, EXCLUDED.completed_at),
    updated_at = now()
  RETURNING * INTO v_row;

  UPDATE public.qss_connections SET last_event_at = now() WHERE tenant_id = p_tenant AND p_event <> 'work_order.sync';
  -- Si QSS la cerró por su lado mientras el externo sigue trabajando, se avisa al personal.
  IF v_row.state = 'completed' AND v_row.work_request_id IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.work_requests w WHERE w.id = v_row.work_request_id AND w.status NOT IN ('completed', 'canceled')) THEN
    PERFORM public.work_notify_staff(p_tenant, 'QSS marcó completada una OT en curso: ' || v_row.folio, v_row.title, v_row.work_request_id);
  END IF;
  RETURN 'applied';
END;
$$;

REVOKE ALL ON FUNCTION public.qss_ingest(uuid, text, text, jsonb), public.qss_enqueue_writeback() FROM PUBLIC, anon, authenticated;

-- ===== 20261213000035_qss_retry.sql =====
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
