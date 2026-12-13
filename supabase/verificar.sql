-- Verificación después de instalar (Supabase → SQL Editor). Solo lee; no cambia nada.

-- 1) Debe devolver 0 filas: ninguna tabla pública sin seguridad por filas (RLS).
select tablename from pg_tables where schemaname = 'public' and not rowsecurity;

-- 2) Debe devolver 49 (tablas creadas).
select count(*) as tablas from pg_tables where schemaname = 'public';

-- 3) Debe devolver 4 filas (todas con public = false): los buckets privados de archivos.
select id, public from storage.buckets where id in ('documents', 'evidence', 'avatars', 'attachments');

-- 4) Debe devolver 1 fila: el disparador que crea el perfil al registrarse.
select tgname from pg_trigger where tgname = 'on_auth_user_created';

-- 5) Funciones públicas ejecutables SIN sesión (anon). Lo esperado son solo estas 7:
--    is_tenant_member, has_tenant_role, handle_new_user, protect_last_admin, touch_updated_at, invitation_preview, enforce_mfa.
--    (enforce_mfa es a propósito: PostgREST la llama antes de cada petición; no devuelve datos.)
--    (invitation_preview es a propósito: muestra a quién invitan antes de crear la cuenta.)
--    Si aparece CUALQUIER otra, avísame con el nombre: Supabase da permisos por defecto a funciones nuevas.
select p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prokind = 'f'
  and has_function_privilege('anon', p.oid, 'EXECUTE')
order by 1;

-- 6) Debe devolver 1 fila que contenga  pgrst.db_pre_request=public.enforce_mfa  : el control de la verificación en dos pasos.
--    Si sale vacío, ejecuta:  alter role authenticator set pgrst.db_pre_request = 'public.enforce_mfa';  notify pgrst, 'reload config';
select rolname, rolconfig from pg_roles where rolname = 'authenticator' and rolconfig::text like '%pgrst.db_pre_request=public.enforce_mfa%';
