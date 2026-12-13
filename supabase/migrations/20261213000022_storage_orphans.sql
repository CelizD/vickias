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
