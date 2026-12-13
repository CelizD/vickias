// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { cacheClear, cacheGet, cacheSet } from '../src/lib/cache'
import { consumeOpenParam } from '../src/lib/pwa'
import { urlBase64ToUint8Array } from '../src/lib/push'

describe('copia local', () => {
  it('guarda, lee y borra todo al cerrar sesión', () => {
    cacheSet('a', { x: 1 })
    cacheSet('b', [1])
    localStorage.setItem('otra-cosa', 'no se toca')
    expect(cacheGet('a')).toEqual({ x: 1 })
    cacheClear()
    expect(cacheGet('a')).toBeNull()
    expect(cacheGet('b')).toBeNull()
    expect(localStorage.getItem('otra-cosa')).toBe('no se toca')
  })
  it('un valor dañado no rompe nada', () => {
    localStorage.setItem('qsscomm.cache.mal', '{no json')
    expect(cacheGet('mal')).toBeNull()
  })
})

describe('destino de un aviso (?open=)', () => {
  afterEach(() => window.history.replaceState(null, '', '/'))
  it('lee un destino permitido y lo quita de la dirección', () => {
    window.history.replaceState(null, '', '/?open=work&x=1')
    expect(consumeOpenParam(['work', 'messages'] as const)).toBe('work')
    expect(window.location.search).toBe('?x=1')
  })
  it('ignora destinos que no conoce', () => {
    window.history.replaceState(null, '', '/?open=https://evil.com')
    expect(consumeOpenParam(['work'] as const)).toBeNull()
    expect(window.location.search).toBe('')
  })
  it('sin parámetro no hace nada', () => expect(consumeOpenParam(['work'] as const)).toBeNull())
})

describe('llave pública VAPID', () => {
  it('convierte base64 url-safe a bytes', () => {
    expect(Array.from(urlBase64ToUint8Array('AQID'))).toEqual([1, 2, 3])
    expect(Array.from(urlBase64ToUint8Array('-_8'))).toEqual([251, 255])
  })
})

// El service worker se ejecuta tal cual, con un entorno simulado.
function loadSw() {
  const listeners: Record<string, (e: any) => void> = {}
  const shown: Array<{ title: string; opts: any }> = []
  const opened: string[] = []
  const store = new Map<string, unknown>()
  const self: any = {
    location: { origin: 'https://app.test' },
    addEventListener: (t: string, f: (e: any) => void) => (listeners[t] = f),
    skipWaiting: () => Promise.resolve(),
    clients: { claim: () => Promise.resolve(), matchAll: async () => [], openWindow: async (u: string) => void opened.push(u) },
    registration: { showNotification: async (title: string, opts: any) => void shown.push({ title, opts }) },
  }
  const caches = {
    open: async () => ({ add: async () => undefined, put: async (k: any, v: unknown) => void store.set(String(k.url ?? k), v) }),
    match: async (k: any) => store.get(String(k.url ?? k)),
    keys: async () => [],
    delete: async () => true,
  }
  class Req { constructor(public url: string, public init?: any) {} }
  runInNewContext(readFileSync(join(__dirname, '..', 'public', 'sw.js'), 'utf8'), { self, caches, URL, Request: Req, Response: { error: () => 'error' }, fetch: async () => ({ ok: true, clone: () => ({}) }) })
  const fetchEvent = (url: string, method = 'GET', mode = 'cors') => {
    let responded = false
    listeners.fetch({ request: { url, method, mode }, respondWith: () => (responded = true) })
    return responded
  }
  return { listeners, shown, opened, fetchEvent, store }
}

describe('service worker', () => {
  it('nunca intercepta ni guarda las llamadas a /api, a otros dominios ni lo que no sea GET', () => {
    const sw = loadSw()
    expect(sw.fetchEvent('https://app.test/api/qss/webhook')).toBe(false)
    expect(sw.fetchEvent('https://app.test/api/billing/checkout', 'POST')).toBe(false)
    expect(sw.fetchEvent('https://proyecto.supabase.co/rest/v1/work_requests')).toBe(false)
    expect(sw.fetchEvent('https://app.test/assets/x.js', 'POST')).toBe(false)
    expect(sw.fetchEvent('https://app.test/algo.json')).toBe(false)
    expect(sw.store.size).toBe(0)
  })
  it('sí atiende las páginas y los archivos con hash', () => {
    const sw = loadSw()
    expect(sw.fetchEvent('https://app.test/', 'GET', 'navigate')).toBe(true)
    expect(sw.fetchEvent('https://app.test/assets/index-abc.js')).toBe(true)
  })
  const push = (sw: ReturnType<typeof loadSw>, data: unknown) => {
    let p: Promise<unknown> = Promise.resolve()
    sw.listeners.push({ data: { json: () => data }, waitUntil: (x: Promise<unknown>) => (p = x) })
    return p
  }
  it('muestra el aviso con título y destino; no incluye texto del cuerpo del servidor', async () => {
    const sw = loadSw()
    await push(sw, { title: 'Trabajo asignado: Bomba', url: '/?open=work', tag: 'n1', body: 'secreto' })
    expect(sw.shown[0].title).toBe('Trabajo asignado: Bomba')
    expect(sw.shown[0].opts.data.url).toBe('/?open=work')
    expect(sw.shown[0].opts.body).not.toContain('secreto')
  })
  it('un destino que no es interno se reemplaza por la portada', async () => {
    const sw = loadSw()
    for (const url of ['https://evil.com', '//evil.com', 'javascript:alert(1)', '/?open=../x']) {
      await push(sw, { title: 't', url })
      expect(sw.shown.at(-1)!.opts.data.url, url).toBe('/')
    }
  })
  it('un aviso sin contenido legible igual se muestra', async () => {
    const sw = loadSw()
    let p: Promise<unknown> = Promise.resolve()
    sw.listeners.push({ data: { json: () => { throw new Error('x') } }, waitUntil: (x: Promise<unknown>) => (p = x) })
    await p
    expect(sw.shown[0].title).toBe('QSS Communication')
  })
  it('al tocar el aviso abre la app en el destino', async () => {
    const sw = loadSw()
    let p: Promise<unknown> = Promise.resolve()
    sw.listeners.notificationclick({ notification: { close: () => undefined, data: { url: '/?open=work' } }, waitUntil: (x: Promise<unknown>) => (p = x) })
    await p
    expect(sw.opened).toEqual(['/?open=work'])
  })
})
