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
