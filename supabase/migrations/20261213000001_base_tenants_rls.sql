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
