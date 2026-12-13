/* QSS Communication · service worker.
 * - Guarda la aplicación (no los datos) para poder abrirla sin señal.
 * - NUNCA guarda respuestas de /api ni de Supabase: esos datos son privados y viven en la base de datos.
 * - Muestra notificaciones push (solo título y destino) y abre la app al tocarlas.
 */
const CACHE = 'qsscomm-shell-v1'
const SHELL = '/index.html'

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(SHELL, { cache: 'reload' }))).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('qsscomm-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return

  // Páginas: la red primero (siempre la versión nueva); sin señal, la última copia de la aplicación.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(CACHE).then((c) => c.put(SHELL, copy))
          }
          return res
        })
        .catch(() => caches.match(SHELL).then((r) => r || Response.error())),
    )
    return
  }

  // Archivos con nombre único (hash): se guardan y se reutilizan.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone()
              caches.open(CACHE).then((c) => c.put(req, copy))
            }
            return res
          }),
      ),
    )
  }
})

self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    /* sin contenido legible */
  }
  const title = typeof data.title === 'string' && data.title ? data.title.slice(0, 120) : 'QSS Communication'
  // Solo rutas internas de la propia aplicación.
  const url = typeof data.url === 'string' && /^\/\?open=[a-z]+$/.test(data.url) ? data.url : '/'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: 'Abre la aplicación para ver el detalle.',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag: typeof data.tag === 'string' ? data.tag.slice(0, 64) : undefined,
      data: { url },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data && event.notification.data.url ? event.notification.data.url : '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if ('focus' in w) {
          w.navigate(url).catch(() => undefined)
          return w.focus()
        }
      }
      return self.clients.openWindow(url)
    }),
  )
})
