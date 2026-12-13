import type { SupabaseClient } from '@supabase/supabase-js'

export interface PurgeResult { found: number; removed: number; failed: number }

/**
 * Borra del almacenamiento los archivos huérfanos (subidos pero sin registro, con más de 3 días).
 * La lista la decide la base de datos (`orphan_storage_objects`); aquí solo se borra, por cubeta y en lotes.
 */
export async function purgeOrphanFiles(admin: Pick<SupabaseClient, 'rpc' | 'storage'>, limit = 200): Promise<PurgeResult> {
  const { data, error } = await admin.rpc('orphan_storage_objects', { p_min_age: '3 days', p_limit: limit })
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as { bucket_id: string; name: string }[]
  const byBucket = new Map<string, string[]>()
  for (const r of rows) byBucket.set(r.bucket_id, [...(byBucket.get(r.bucket_id) ?? []), r.name])
  let removed = 0, failed = 0
  for (const [bucket, names] of byBucket) {
    const { error: e } = await admin.storage.from(bucket).remove(names)
    if (e) { failed += names.length; console.error('orphan purge failed', bucket, e.message) } else removed += names.length
  }
  return { found: rows.length, removed, failed }
}
