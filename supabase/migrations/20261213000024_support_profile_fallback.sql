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
