import { useCallback, useEffect, useRef, useState } from 'react'

/** Carga datos asíncronos y permite recargarlos (ignora respuestas obsoletas). */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const reqId = useRef(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      reqId.current += 1
    }
  }, [])

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(() => {
    const id = ++reqId.current
    setLoading(true)
    load()
      .then((d) => {
        if (!alive.current || id !== reqId.current) return
        setData(d)
        setError(null)
      })
      .catch((e: unknown) => {
        if (!alive.current || id !== reqId.current) return
        setError(e instanceof Error ? e.message : 'Error al cargar.')
      })
      .finally(() => {
        if (!alive.current || id !== reqId.current) return
        setLoading(false)
      })
  }, deps)

  useEffect(run, [run])
  return { data, error, loading, reload: run }
}
