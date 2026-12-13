// Revisión visual y de desbordes con un Chromium real. Compila la app apuntando a un Supabase FALSO,
// responde las peticiones con datos de ejemplo (no toca ningún servicio real) y revisa cada pestaña en
// celular, tablet y escritorio: captura de pantalla + que nada se salga del ancho de la pantalla.
//   Uso:  node scripts/visual-check.mjs [carpeta-de-capturas]      (por omisión /tmp/visual)
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createReadStream, existsSync, mkdirSync, statSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { extname, join, normalize } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')
const OUT = process.argv[2] ?? '/tmp/visual'
const DIST = '/tmp/visual-dist'
const MOCK = 'https://mock.supabase.co'
const VIEWPORTS = [
  { name: 'cel-360', width: 360, height: 740 },
  { name: 'cel-390', width: 390, height: 844 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'escritorio-1280', width: 1280, height: 800 },
]

// ---- compilar contra el Supabase falso ----
rmSync(DIST, { recursive: true, force: true })
execFileSync('npx', ['vite', 'build', '--outDir', DIST, '--emptyOutDir'], {
  stdio: 'ignore',
  env: { ...process.env, VITE_SUPABASE_URL: MOCK, VITE_SUPABASE_ANON_KEY: 'mock-anon-key' },
})

// ---- servidor estático con respaldo a index.html ----
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' }
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '')
  let file = join(DIST, path)
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html')
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
  createReadStream(file).pipe(res)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const BASE = `http://127.0.0.1:${server.address().port}`

// ---- datos de ejemplo ----
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10)
const iso = (n) => new Date(Date.now() + n * 86400000).toISOString()
const company = (id, name) => ({ id, name, kind: 'company', tax_id: 'XAXX010101000', contact_name: 'Contacto Largo Nombre Apellido', contact_email: 'contacto.muy.largo@proveedor-ejemplo.com.mx', contact_phone: '5555555555', status: 'active' })
const LONG = 'Mantenimiento preventivo anual de equipos de refrigeración industrial de la planta norte'
const fixtures = {
  external_companies: [company('c1', 'Servicios Industriales del Norte S.A. de C.V.'), company('c2', 'Acme')],
  list_contracts: [{ id: 'k1', company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.', number: 'CT-2026-001', title: LONG, start_date: day(-100), end_date: day(12), amount: 1250000.5, currency: 'MXN', notes: '', status: 'active', days_left: 12, orders: 3, ordered_total: 400000 }],
  list_purchase_orders: [{ id: 'o1', company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.', contract_id: 'k1', contract_title: LONG, number: 'OC-000123', description: LONG, amount: 85000, currency: 'MXN', issued_on: day(-5), status: 'open' }],
  list_quotes: [{ id: 'q1', company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.', work_id: null, work_title: null, title: LONG, description: LONG, amount: 45000, currency: 'MXN', valid_until: day(10), status: 'submitted', decision_note: '', created_at: iso(-2) }],
  list_invoices: [{ id: 'i1', company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.', po_id: 'o1', po_number: 'OC-000123', quote_id: null, quote_title: null, number: 'F-2026-0001', amount: 45000, currency: 'MXN', issued_on: day(-20), due_on: day(-3), notes: LONG, status: 'approved', decision_note: '', paid_at: null, created_at: iso(-20) }],
  list_incidents: [{ id: 'n1', title: LONG, kind: 'injury', severity: 'high', status: 'open', location: 'Planta norte', occurred_at: iso(-1), company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.', reporter: 'Ana Pérez', created_at: iso(-1) }, { id: 'n2', title: 'Derrame de aceite en almacén', kind: 'near_miss', severity: 'critical', status: 'investigating', location: 'Almacén', occurred_at: iso(-3), company_id: 'c1', company_name: 'Acme', reporter: 'Luis Gómez', created_at: iso(-3) }, { id: 'n3', title: 'Caída leve de escalera', kind: 'injury', severity: 'low', status: 'closed', location: '', occurred_at: iso(-12), company_id: 'c1', company_name: 'Acme', reporter: 'Marta Ruiz', created_at: iso(-12) }],
  rating_summary: [{ company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.', ratings: 4, quality: 4.5, punctuality: 4, safety: 5, overall: 4.5 }],
  compliance_summary: [{ company_id: 'c1', total: 6, ok: 3, expiring: 1, expired: 1, missing: 1, pending: 0, rejected: 0, compliant: false }],
  work_requests: [
    { id: 'w1', external_company_id: 'c1', title: 'Mantenimiento de compresor 3', description: 'Revisar fugas y cambiar filtros.', location: 'Planta norte', priority: 'urgent', due_on: day(3), checklist: ['Bloquear energía', 'Cambiar filtros', 'Prueba de presión'], requires_evidence: true, external_ref: 'OT-1042', status: 'in_progress', assigned_member_id: null, check_in_at: iso(-0.2), check_out_at: null, permit_kinds: [], created_at: iso(-2), external_companies: { name: 'Servicios Industriales del Norte S.A. de C.V.' } },
    { id: 'w2', external_company_id: 'c1', title: 'Limpieza de ductos', description: '', location: '', priority: 'normal', due_on: null, checklist: [], requires_evidence: false, external_ref: null, status: 'completed', assigned_member_id: null, check_in_at: null, check_out_at: null, permit_kinds: [], created_at: iso(-9), external_companies: { name: 'Acme' } },
    { id: 'w3', external_company_id: 'c1', title: 'Revisión eléctrica', description: '', location: '', priority: 'normal', due_on: null, checklist: [], requires_evidence: false, external_ref: null, status: 'rework', assigned_member_id: null, check_in_at: null, check_out_at: null, permit_kinds: [], created_at: iso(-5), external_companies: { name: 'Acme' } },
  ],
  threads: [
    { id: 'h1', external_company_id: 'c1', subject: 'Acceso a planta para el martes', audience: 'leads', created_by: 'u2', closed_at: null, last_message_at: iso(-0.1) },
    { id: 'h2', external_company_id: 'c1', subject: 'Facturas de noviembre', audience: 'all', created_by: 'u1', closed_at: iso(-3), last_message_at: iso(-4) },
  ],
  messages: [
    { id: 'g1', sender_id: 'u2', sender_name: 'Ana Pérez', sender_side: 'external', body: 'Buen día, ¿podemos entrar el martes a las 7:00?', created_at: iso(-0.3) },
    { id: 'g2', sender_id: 'u1', sender_name: 'Demo', sender_side: 'staff', body: 'Sí, avisa a vigilancia con los nombres del equipo.', created_at: iso(-0.2) },
    { id: 'g3', sender_id: 'u3', sender_name: 'Luis Gómez', sender_side: 'staff', body: 'Recuerda traer tus constancias vigentes.', created_at: iso(-0.1) },
  ],
  announcements: [
    { id: 'a1', title: 'Uso obligatorio de casco y chaleco en planta norte', body: 'A partir del lunes, todo el personal externo debe portar casco y chaleco reflectante dentro de la planta.\nLa vigilancia no permitirá el acceso sin ellos.', severity: 'safety', target: 'all', requires_ack: true, ack_due_on: day(5), published_at: iso(-1), archived_at: null },
    { id: 'a2', title: 'Cambio de horario de recepción de facturas', body: 'Recibimos facturas de lunes a jueves de 9:00 a 15:00.', severity: 'important', target: 'companies', requires_ack: false, ack_due_on: null, published_at: iso(-4), archived_at: null },
    { id: 'a3', title: 'Bienvenida al portal', body: 'Aquí encontrarás trabajos, documentos y mensajes.', severity: 'info', target: 'all', requires_ack: false, ack_due_on: null, published_at: iso(-20), archived_at: iso(-2) },
  ],
  external_members: [
    { id: 'e1', user_id: 'p1', external_company_id: 'c1', role: 'ext_admin', status: 'active' },
    { id: 'e2', user_id: 'p2', external_company_id: 'c1', role: 'ext_technician', status: 'active' },
    { id: 'e3', user_id: 'p3', external_company_id: 'c1', role: 'ext_technician', status: 'disabled' },
  ],
  profiles: [
    { id: 'p1', full_name: 'Ana Pérez Rodríguez', email: 'ana@norte.example' },
    { id: 'p2', full_name: 'Luis Gómez', email: 'luis@norte.example' },
    { id: 'p3', full_name: 'Marta Ruiz', email: 'marta@norte.example' },
  ],
  invitations: [{ id: 'v1', kind: 'external', role: 'ext_technician', external_company_id: 'c1', email: 'nuevo.tecnico@norte.example', expires_at: iso(6), accepted_at: null, revoked_at: null }],
  invitation_preview: [{ kind: 'external', tenant_name: 'Empresa Demostración con un Nombre Bastante Largo', company_name: 'Servicios Industriales del Norte S.A. de C.V.', role: 'ext_admin', email: 'nuevo@proveedor.com' }],
  incident_detail: { id: 'n2', title: 'Derrame de aceite en almacén', kind: 'near_miss', severity: 'critical', status: 'investigating', location: 'Almacén', occurred_at: iso(-3), description: 'Se derramaron unos 20 litros de aceite hidráulico cerca de la zona de carga.', reporter: 'Luis Gómez', company_name: 'Acme', work_title: 'Mantenimiento de compresor 3', updates: [{ body: 'Se contuvo el derrame y se avisó a seguridad.', author: 'Luis Gómez', created_at: iso(-3) }, { body: 'Se inicia investigación de causa.', author: 'Demo', created_at: iso(-2) }] },
  list_work_ratings: [{ id: 'r1', request_id: 'w1', title: 'Mantenimiento de compresor 3', company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.', quality: 5, punctuality: 4, safety: 5, comment: 'Trabajo limpio y a tiempo.', created_at: iso(-3) }],
  billing_overview: [{ plan_code: 'basic', plan_name: 'Plan Básico', status: 'trialing', access: 'full', trial_ends_at: iso(9), current_period_end: null, grace_ends_at: null, cancel_at_period_end: false, max_externals: 10, used_externals: 9, can_manage: true, has_billing: false }],
  plans: [{ code: 'basic', name: 'Básico', max_externals: 10, purchasable: true }, { code: 'pro', name: 'Profesional', max_externals: 50, purchasable: true }, { code: 'plus', name: 'Empresarial', max_externals: 200, purchasable: true }],
  list_support_requests: [
    { id: 's1', subject: 'No me carga el PDF de reportes', module: 'reports', description: 'Al pulsar Descargar PDF se queda en Generando…', state: 'sent', qss_folio: 'TCK-2026-0142', qss_status: 'in_progress', replies: [{ author: 'staff', body: 'Estamos revisando el problema; te avisamos en cuanto esté listo.', at: iso(-0.5) }], created_at: iso(-1) },
    { id: 's2', subject: 'Duda con la factura', module: 'billing', description: 'No encuentro dónde descargar mi factura.', state: 'queued', qss_folio: null, qss_status: 'new', replies: [], created_at: iso(-0.1) },
    { id: 's3', subject: 'Error al invitar', module: 'team', description: 'Resuelto ya.', state: 'sent', qss_folio: 'TCK-2026-0101', qss_status: 'resolved', replies: [], created_at: iso(-8) },
  ],
  list_schedule: [
    { entry: 'shift', id: 'h1', member_id: 'e1', member_name: 'Ana Pérez Rodríguez', company_id: 'c1', company_name: 'Servicios Industriales del Norte', starts_at: day(-5) + 'T07:00:00', ends_at: day(-5) + 'T15:00:00', status: 'scheduled', kind: null, note: null, work_title: 'Mantenimiento de compresor 3', location: 'Planta norte', conflict: false, can_edit: true },
    { entry: 'shift', id: 'h2', member_id: 'e2', member_name: 'Luis Gómez', company_id: 'c1', company_name: 'Servicios Industriales del Norte', starts_at: day(-3) + 'T22:00:00', ends_at: day(-2) + 'T06:00:00', status: 'scheduled', kind: null, note: null, work_title: null, location: '', conflict: true, can_edit: true },
    { entry: 'block', id: 'b1', member_id: 'e2', member_name: 'Luis Gómez', company_id: 'c1', company_name: 'Servicios Industriales del Norte', starts_at: day(-2) + 'T00:00:00', ends_at: day(-1) + 'T00:00:00', status: 'unavailable', kind: 'vacation', note: null, work_title: null, location: '', conflict: false, can_edit: true },
    { entry: 'shift', id: 'h3', member_id: 'e1', member_name: 'Ana Pérez Rodríguez', company_id: 'c1', company_name: 'Servicios Industriales del Norte', starts_at: day(0) + 'T08:00:00', ends_at: day(0) + 'T16:00:00', status: 'cancelled', kind: null, note: null, work_title: null, location: '', conflict: false, can_edit: true },
  ],
  my_mfa_state: { ok: true, required: false, enrolled: false, aal: 'aal1' },
  tenant_2fa_status: { required: false, staff_total: 3, staff_enrolled: 1, externals_total: 5, externals_enrolled: 2 },
  tenant_members: [{ role: 'admin', tenants: { id: 't1', name: 'Empresa Demostración con un Nombre Bastante Largo' } }],
  notifications: [{ id: 'a1', kind: 'work', title: LONG, body: '', target: 'work', entity_id: null, read_at: null, created_at: iso(-1) }],
}
const externalFixtures = { ...fixtures, tenant_members: [], technician_card: { member: { id: 'e2', role: 'ext_technician', status: 'active', company_id: 'c1', company_name: 'Servicios Industriales del Norte S.A. de C.V.' }, profile: { full_name: 'Luis Gómez Hernández', email: 'luis.gomez.hernandez@proveedor-ejemplo.com.mx', phone: '5512345678', job_title: 'Técnico electromecánico', avatar_path: '', skills: ['Soldadura', 'Electricidad', 'Neumática'], years_experience: 8 }, apt: false, documents: [{ type_name: 'IMSS', state: 'valid', expires_on: day(120) }, { type_name: 'Constancia de habilidades DC-3', state: 'expiring', expires_on: day(9) }, { type_name: 'Licencia de manejo', state: 'expired', expires_on: day(-4) }], courses: [{ title: 'Trabajo en alturas', required: true, state: 'valid', expires_at: iso(200) }, { title: 'Bloqueo y etiquetado', required: true, state: 'missing', expires_at: null }] }, external_members: [...fixtures.external_members, { id: 'm1', role: 'ext_admin', tenants: { id: 't1', name: 'Empresa Demostración con un Nombre Bastante Largo' }, external_companies: { id: 'c1', name: 'Servicios Industriales del Norte S.A. de C.V.' } }] }

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
const session = () => {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const user = { id: 'u1', aud: 'authenticated', role: 'authenticated', email: 'demo@example.com', app_metadata: {}, user_metadata: { full_name: 'Demo' }, created_at: iso(-30) }
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: 'u1', aud: 'authenticated', role: 'authenticated', exp })}.firma`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user }
}

async function newPage(browser, vp, fx, withSession) {
  const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1, hasTouch: vp.width < 800 })
  if (withSession) await ctx.addInitScript((s) => { localStorage.setItem('sb-mock-auth-token', JSON.stringify(s)); localStorage.setItem(`qssc:welcome:u1:staff`, '1'); localStorage.setItem(`qssc:welcome:u1:external`, '1') }, session())
  await ctx.route(`${MOCK}/**`, (route) => {
    const req = route.request()
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    const url = new URL(req.url())
    const json = (body, status = 200) => route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (url.pathname.startsWith('/auth/v1/')) return json(session().user)
    const m = url.pathname.match(/^\/rest\/v1\/(rpc\/)?([^/]+)/)
    if (!m) return json({})
    const name = m[2]
    const data = fx[name]
    const single = (req.headers()['accept'] ?? '').includes('vnd.pgrst.object')
    if (single) return Array.isArray(data) && data.length ? json(data[0]) : data && !Array.isArray(data) ? json(data) : json({ code: 'PGRST116', message: 'sin filas' }, 406)
    if (m[1]) return json(data ?? null)
    return json(Array.isArray(data) ? data : data ? [data] : [])
  })
  const page = await ctx.newPage()
  return { ctx, page }
}

// Elementos que se salen del ancho de la pantalla (ignorando lo que está dentro de un contenedor con scroll propio).
const overflowProbe = () => {
  const vw = document.documentElement.clientWidth
  const scrolls = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll') return true } return false }
  const bad = []
  for (const el of document.querySelectorAll('body *')) {
    const r = el.getBoundingClientRect()
    if (r.width === 0 || r.height === 0) continue
    if (r.right > vw + 1 && !scrolls(el)) bad.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''} «${(el.textContent || '').trim().slice(0, 30)}» (+${Math.round(r.right - vw)}px)`)
  }
  // Objetivos táctiles pequeños (botones, enlaces, campos) en pantallas táctiles.
  const small = []
  if (vw < 800) {
    for (const el of document.querySelectorAll('button, a[href], input:not([type=checkbox]):not([type=radio]), select, textarea')) {
      const r = el.getBoundingClientRect()
      if (r.width === 0 || r.height === 0) continue
      if (r.height < 36) small.push(`${el.tagName.toLowerCase()} «${(el.textContent || el.getAttribute('aria-label') || el.getAttribute('type') || '').trim().slice(0, 24)}» ${Math.round(r.height)}px`)
    }
  }
  return { scrollWidth: document.documentElement.scrollWidth, vw, bad: bad.slice(0, 6), small: small.slice(0, 6), smallCount: small.length }
}

mkdirSync(OUT, { recursive: true })
const browser = await chromium.launch()
const problems = []
const report = (label, r) => {
  const over = r.scrollWidth > r.vw + 1 || r.bad.length > 0
  console.log(`${over ? 'DESBORDA' : 'ok      '} ${label}${over ? `  (ancho ${r.scrollWidth} > ${r.vw}; ${r.bad.join(' | ')})` : ''}${r.smallCount ? `  [táctil pequeño: ${r.smallCount} p.ej. ${r.small.slice(0, 3).join(', ')}]` : ''}`)
  if (over) problems.push(label)
  return r
}

for (const vp of VIEWPORTS) {
  // Acceso y legales (sin sesión)
  {
    const { ctx, page } = await newPage(browser, vp, fixtures, false)
    for (const [name, path] of [['login', '/'], ['privacidad', '/privacidad'], ['invitacion', '/invitar/abc123']]) {
      await page.goto(BASE + path)
      await page.waitForSelector('h1')
      await page.screenshot({ path: join(OUT, `${vp.name}-${name}.png`), fullPage: true })
      report(`${vp.name} ${name}`, await page.evaluate(overflowProbe))
    }
    await ctx.close()
  }
  // Panel de la empresa: cada pestaña
  {
    const { ctx, page } = await newPage(browser, vp, fixtures, true)
    await page.goto(BASE + '/')
    await page.waitForSelector('nav.tabs button', { timeout: 15000 })
    const labels = await page.$$eval('nav.tabs > button', (bs) => bs.map((b) => b.textContent))
    for (const label of labels) {
      await page.click(`nav.tabs > button:text-is("${label}")`)
      await page.waitForTimeout(250)
      const slug = label.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-')
      await page.screenshot({ path: join(OUT, `${vp.name}-panel-${slug}.png`), fullPage: true })
      report(`${vp.name} panel/${label}`, await page.evaluate(overflowProbe))
    }
    await page.click('button:text-is("Guía")')
    await page.waitForSelector('.guide')
    await page.screenshot({ path: join(OUT, `${vp.name}-guia.png`) })
    report(`${vp.name} guia`, await page.evaluate(overflowProbe))
    await page.click('button:text-is("Entendido")')
    await page.click('nav.tabs > button:text-is("Externos")')
    await page.waitForTimeout(250)
    await page.click('button:text-is("Gestionar")')
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT, `${vp.name}-externos-detalle.png`), fullPage: true })
    report(`${vp.name} externos-detalle`, await page.evaluate(overflowProbe))
    for (const [tab, link, name] of [['Incidentes', 'Derrame de aceite en almacén', 'incidente-detalle']]) {
      await page.click(`nav.tabs > button:text-is("${tab}")`)
      await page.waitForTimeout(250)
      await page.click(`button:has-text("${link}")`)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT, `${vp.name}-${name}.png`), fullPage: true })
      report(`${vp.name} ${name}`, await page.evaluate(overflowProbe))
    }
    // Detalle de un trabajo y de una conversación
    for (const [tab, link, name] of [['Trabajos', 'Mantenimiento de compresor 3', 'trabajo-detalle'], ['Mensajes', 'Acceso a planta para el martes', 'mensajes-detalle']]) {
      await page.click(`nav.tabs > button:text-is("${tab}")`)
      await page.waitForTimeout(250)
      await page.click(`button:has-text("${link}")`)
      await page.waitForTimeout(400)
      await page.screenshot({ path: join(OUT, `${vp.name}-${name}.png`), fullPage: true })
      report(`${vp.name} ${name}`, await page.evaluate(overflowProbe))
    }
    for (const theme of ['dark', 'high-contrast']) {
      await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)
      for (const tab of ['Trabajos', 'Documentos']) {
        await page.click(`nav.tabs > button:text-is("${tab}")`)
        await page.waitForTimeout(250)
        await page.screenshot({ path: join(OUT, `${vp.name}-${theme}-${tab.toLowerCase()}.png`), fullPage: true })
      }
    }
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light' })
    // Perfil abierto y campana de avisos
    await page.click('button:text-is("Mi perfil")')
    await page.waitForTimeout(250)
    await page.screenshot({ path: join(OUT, `${vp.name}-perfil.png`), fullPage: true })
    report(`${vp.name} perfil`, await page.evaluate(overflowProbe))
    await ctx.close()
  }
  // Portal del proveedor
  {
    const { ctx, page } = await newPage(browser, vp, externalFixtures, true)
    await page.goto(BASE + '/')
    await page.waitForSelector('nav.tabs button', { timeout: 15000 })
    const labels = await page.$$eval('nav.tabs > button', (bs) => bs.map((b) => b.textContent))
    for (const label of labels) {
      await page.click(`nav.tabs > button:text-is("${label}")`)
      await page.waitForTimeout(250)
      const slug = label.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-')
      await page.screenshot({ path: join(OUT, `${vp.name}-portal-${slug}.png`), fullPage: true })
      report(`${vp.name} portal/${label}`, await page.evaluate(overflowProbe))
    }
    await page.click('nav.tabs > button:text-is("Mi equipo")')
    await page.waitForTimeout(300)
    await page.click('button:has-text("Ver ficha")')
    await page.waitForSelector('.tech-card')
    await page.screenshot({ path: join(OUT, `${vp.name}-portal-ficha.png`), fullPage: true })
    report(`${vp.name} portal ficha`, await page.evaluate(overflowProbe))
    await page.click('nav.tabs > button:text-is("Mensajes")')
    await page.waitForTimeout(250)
    await page.click('button:has-text("Acceso a planta para el martes")')
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT, `${vp.name}-portal-mensajes-detalle.png`), fullPage: true })
    report(`${vp.name} portal mensajes-detalle`, await page.evaluate(overflowProbe))
    await ctx.close()
  }
}
await browser.close()
server.close()
console.log(problems.length ? `\n${problems.length} pantalla(s) con desborde horizontal.` : '\nSin desbordes horizontales.')
console.log(`Capturas en ${OUT}`)
process.exit(problems.length ? 1 : 0)
