import { useCallback, useEffect, useState } from 'react'

/** Carga datos asíncronos y permite recargarlos. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(() => {
    setLoading(true)
    load()
      .then((d) => {
        setData(d)
        setError(null)
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Error al cargar.'))
      .finally(() => setLoading(false))
  }, deps)

  useEffect(run, [run])
  return { data, error, loading, reload: run }
}
