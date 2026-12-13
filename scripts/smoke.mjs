// Prueba de humo contra un despliegue real: node scripts/smoke.mjs https://tu-app.vercel.app [CRON_SECRET]
// Solo hace peticiones de lectura o que deben ser rechazadas; no crea datos.
const base = (process.argv[2] ?? '').replace(/\/$/, '')
const cron = process.argv[3]
if (!/^https:\/\//.test(base)) {
  console.error('Uso: node scripts/smoke.mjs https://tu-app.vercel.app [CRON_SECRET]')
  process.exit(2)
}
let failed = 0
const check = (name, ok, extra = '') => {
  if (!ok) failed++
  console.log(`${ok ? 'OK  ' : 'FALLA'} ${name}${extra ? ' — ' + extra : ''}`)
}
const get = (path, init) => fetch(base + path, { redirect: 'manual', ...init })

const home = await get('/')
const html = await home.text()
check('la página principal carga', home.status === 200 && html.includes('id="root"'), String(home.status))
for (const h of ['content-security-policy', 'strict-transport-security', 'x-content-type-options', 'x-frame-options']) {
  check(`cabecera ${h}`, Boolean(home.headers.get(h)))
}
const sw = await get('/sw.js')
check('service worker sin caché', sw.status === 200 && /no-cache|no-store/.test(sw.headers.get('cache-control') ?? ''))
const mf = await get('/manifest.webmanifest')
check('manifest', mf.status === 200 && Boolean((await mf.json()).name))
const spa = await get('/panel/ruta-inexistente')
check('las rutas de la app caen en index.html', spa.status === 200)

const health = await get('/api/health')
const hj = await health.json().catch(() => ({}))
check('/api/health responde', health.status === 200 && hj.ok === true)
console.log('     configuración:', JSON.stringify(hj.config))
check('Supabase configurado en el servidor', hj.config?.supabaseUrl === true && hj.config?.serviceRole === true)
check('Stripe configurado', hj.config?.stripe === true)

for (const path of ['/api/cron/document-alerts', '/api/cron/send-notifications', '/api/cron/qss-sync', '/api/cron/send-push', '/api/cron/retention']) {
  const r = await get(path)
  check(`${path} rechaza sin secreto`, r.status === 401, String(r.status))
  if (cron) {
    const ok = await get(path, { headers: { authorization: `Bearer ${cron}` } })
    check(`${path} acepta el secreto`, ok.status === 200, String(ok.status))
  }
}
const wh = await get('/api/qss/webhook?c=00000000-0000-0000-0000-000000000000', { method: 'POST', body: '{}' })
check('webhook de QSS rechaza peticiones sin firma', wh.status >= 400 && wh.status < 500, String(wh.status))
const co = await get('/api/billing/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
check('checkout rechaza sin sesión', co.status >= 400 && co.status < 500, String(co.status))

console.log(failed ? `\n${failed} comprobación(es) fallaron.` : '\nTodo en orden.')
process.exit(failed ? 1 : 0)
