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
