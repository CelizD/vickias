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
