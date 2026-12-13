-- Verificación después de instalar (Supabase → SQL Editor). Solo lee; no cambia nada.

-- 1) Debe devolver 0 filas: ninguna tabla pública sin seguridad por filas (RLS).
select tablename from pg_tables where schemaname = 'public' and not rowsecurity;

-- 2) Debe devolver 38 (tablas creadas).
select count(*) as tablas from pg_tables where schemaname = 'public';

-- 3) Debe devolver 2 filas: los buckets privados de archivos.
select id, public from storage.buckets where id in ('documents', 'evidence');

-- 4) Debe devolver 1 fila: el disparador que crea el perfil al registrarse.
select tgname from pg_trigger where tgname = 'on_auth_user_created';

-- 5) Debe devolver 0 filas: funciones públicas ejecutables por usuarios SIN sesión (anon).
select p.proname
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prokind = 'f'
  and has_function_privilege('anon', p.oid, 'EXECUTE')
  and p.proname not in ('is_tenant_member', 'has_tenant_role');
