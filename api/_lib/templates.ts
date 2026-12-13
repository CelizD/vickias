export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export interface EmailContent {
  subject: string
  html: string
  text: string
}

const shell = (inner: string) =>
  `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#14213d">${inner}<p style="color:#5b6478;font-size:12px;margin-top:32px">QSS Communication</p></div>`

const button = (href: string, label: string) =>
  `<p><a href="${escapeHtml(href)}" style="display:inline-block;background:#2b59c3;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${escapeHtml(label)}</a></p>`

export function invitationEmail(input: { tenantName: string; roleLabel: string; companyName: string | null; link: string }): EmailContent {
  const who = input.companyName ? `${input.roleLabel} de ${input.companyName}` : input.roleLabel
  const subject = `${input.tenantName} te invitó a QSS Communication`
  const html = shell(
    `<h2 style="margin:0 0 12px">Te invitaron a QSS Communication</h2>` +
      `<p><strong>${escapeHtml(input.tenantName)}</strong> te invita como <strong>${escapeHtml(who)}</strong>.</p>` +
      `<p>Crea tu cuenta o inicia sesión con este mismo correo para aceptar. La invitación vence en 7 días.</p>` +
      button(input.link, 'Aceptar invitación') +
      `<p style="color:#5b6478;font-size:13px">Si no esperabas este correo, puedes ignorarlo.</p>`,
  )
  const text = `${input.tenantName} te invita a QSS Communication como ${who}.\n\nAcepta la invitación (vence en 7 días): ${input.link}\n\nSi no esperabas este correo, ignóralo.`
  return { subject, html, text }
}

export interface DigestItem {
  title: string
  body: string
}

const MAX_ITEMS = 10

export function digestEmail(input: { name: string; items: DigestItem[]; appUrl: string }): EmailContent {
  const shown = input.items.slice(0, MAX_ITEMS)
  const extra = input.items.length - shown.length
  const n = input.items.length
  const subject = n === 1 ? input.items[0].title : `Tienes ${n} novedades en QSS Communication`
  const rows = shown
    .map((i) => `<li style="margin-bottom:10px"><strong>${escapeHtml(i.title)}</strong>${i.body ? `<br><span style="color:#5b6478">${escapeHtml(i.body)}</span>` : ''}</li>`)
    .join('')
  const html = shell(
    `<h2 style="margin:0 0 12px">Hola${input.name ? `, ${escapeHtml(input.name)}` : ''}</h2>` +
      `<ul style="padding-left:18px">${rows}</ul>` +
      (extra > 0 ? `<p style="color:#5b6478">…y ${extra} más.</p>` : '') +
      button(input.appUrl, 'Abrir QSS Communication') +
      `<p style="color:#5b6478;font-size:13px">Puedes desactivar estos correos desde tu cuenta.</p>`,
  )
  const text =
    `Hola${input.name ? `, ${input.name}` : ''}\n\n` +
    shown.map((i) => `- ${i.title}${i.body ? `\n  ${i.body}` : ''}`).join('\n') +
    (extra > 0 ? `\n…y ${extra} más.` : '') +
    `\n\nAbrir: ${input.appUrl}\n`
  return { subject, html, text }
}
