import { EMAIL_MESSAGE } from '../repositories/emailOutboxRepository.js'

const withoutControls = (value) => Array.from(String(value ?? ''), (character) => {
  const code = character.charCodeAt(0)
  return code <= 31 || (code >= 127 && code <= 159) ? ' ' : character
}).join('')
const clean = (value) => withoutControls(value).replace(/\s+/g, ' ').trim()
const escapeHtml = (value) => clean(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character])
const money = (cents) => `$${(Number(cents) / 100).toFixed(2)}`
const orderNumber = (number) => `#${String(number).padStart(3, '0')}`
const COLORS = Object.freeze({
  page: '#151416', panel: '#211f22', line: '#3a353b', text: '#ffffff', muted: '#bbb4bd', pink: '#e8a6d3', ink: '#251e24',
})
const font = "font-family:Arial,'Helvetica Neue',Helvetica,sans-serif"
const cell = `padding:0 28px;${font};color:${COLORS.text}`

function optionText(options) {
  if (Array.isArray(options)) return options.map(({ name, value }) => `${clean(name)}: ${clean(value)}`).join(', ')
  return Object.entries(options ?? {}).map(([name, value]) => `${clean(name)}: ${clean(value)}`).join(', ')
}

function textItems(items, { includeSku = false } = {}) {
  return items.map((item) => {
    const details = optionText(item.options)
    const sku = includeSku && item.sku ? ` | SKU: ${clean(item.sku)}` : ''
    const unit = item.sale_price_cents ?? item.unit_price_cents
    return `- ${clean(item.product_name)}${details ? ` (${details})` : ''}${sku} | Qty ${item.quantity} | ${money(unit)} each | ${money(item.line_total_cents)}`
  }).join('\n')
}

function htmlItems(items, { includeSku = false } = {}) {
  return items.map((item) => {
    const details = optionText(item.options)
    const sku = includeSku && item.sku ? ` &middot; SKU: ${escapeHtml(item.sku)}` : ''
    const unit = item.sale_price_cents ?? item.unit_price_cents
    const thumbnail = item.image_url ? `<td width="76" valign="top" style="padding-right:14px"><img src="${escapeHtml(item.image_url)}" alt="${escapeHtml(item.product_name)}" width="64" height="64" style="display:block;width:64px;height:64px;border:0;border-radius:12px;object-fit:cover"></td>` : ''
    return `<tr><td style="padding:16px 0;border-bottom:1px solid ${COLORS.line}"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr>${thumbnail}<td valign="top"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="${font};color:${COLORS.text};font-size:17px;line-height:1.35;font-weight:700">${escapeHtml(item.product_name)}</td><td align="right" style="${font};color:${COLORS.text};font-size:15px;line-height:1.35;font-weight:700;white-space:nowrap">${money(item.line_total_cents)}</td></tr>${details || sku ? `<tr><td colspan="2" style="padding-top:4px;${font};color:${COLORS.muted};font-size:13px;line-height:1.45">${details ? escapeHtml(details) : ''}${sku}</td></tr>` : ''}<tr><td colspan="2" style="padding-top:4px;${font};color:${COLORS.muted};font-size:14px;line-height:1.45">Qty ${item.quantity} &middot; ${money(unit)} each</td></tr></table></td></tr></table></td></tr>`
  }).join('')
}

function deliveryText(order) {
  const address = [order.delivery_address, order.delivery_building].map(clean).filter(Boolean).join(', ')
  return `${clean(order.delivery_area)} (${clean(order.delivery_zone)})\n${address}${order.delivery_notes ? `\nNotes: ${clean(order.delivery_notes)}` : ''}`
}

function totalsText(order) {
  return `Subtotal: ${money(order.subtotal_cents)}\nDelivery: ${order.delivery_fee_cents === 0 ? 'Free' : money(order.delivery_fee_cents)}\nTotal: ${money(order.total_cents)}`
}

function totalsHtml(order) {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="padding:5px 0;${font};color:${COLORS.muted};font-size:15px">Subtotal</td><td align="right" style="padding:5px 0;${font};color:${COLORS.text};font-size:15px">${money(order.subtotal_cents)}</td></tr><tr><td style="padding:5px 0 14px;${font};color:${COLORS.muted};font-size:15px;border-bottom:1px solid ${COLORS.line}">Delivery fee</td><td align="right" style="padding:5px 0 14px;${font};color:${COLORS.text};font-size:15px;border-bottom:1px solid ${COLORS.line}">${order.delivery_fee_cents === 0 ? 'Free' : money(order.delivery_fee_cents)}</td></tr><tr><td style="padding:14px 0 6px;${font};color:${COLORS.pink};font-size:22px;font-weight:700">Total</td><td align="right" style="padding:14px 0 6px;${font};color:${COLORS.pink};font-size:22px;font-weight:700">${money(order.total_cents)}</td></tr></table>`
}

const heading = (title) => `<h2 style="margin:0 0 10px;${font};color:${COLORS.text};font-size:21px;line-height:1.25">${title}</h2>`
const section = (content) => `<tr><td style="${cell};padding-top:22px;padding-bottom:22px;border-top:1px solid ${COLORS.line}">${content}</td></tr>`
// The internal sequential Order number is Admin-only: a customer email carries the public ID alone.
const adminMeta = (order) => `<p style="margin:0;${font};color:${COLORS.text};font-size:15px;line-height:1.55">Order ${orderNumber(order.number)}<br><span style="color:${COLORS.muted}">Tracking: ${escapeHtml(order.tracking_id)}</span></p>`
const customerMeta = (order) => `<p style="margin:0;${font};color:${COLORS.text};font-size:15px;line-height:1.55">Order ${escapeHtml(order.tracking_id)}<br><span style="color:${COLORS.muted}">Use this reference to track your order</span></p>`
const facts = () => `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="padding:5px 0;${font};color:${COLORS.muted};font-size:14px">Payment method</td><td align="right" style="padding:5px 0;${font};color:${COLORS.text};font-size:14px">Cash on delivery</td></tr><tr><td style="padding:5px 0;${font};color:${COLORS.muted};font-size:14px">Status at placement</td><td align="right" style="padding:5px 0;${font};color:${COLORS.text};font-size:14px">Pending confirmation</td></tr></table>`
const button = (href, label) => `<table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:16px"><tr><td bgcolor="${COLORS.pink}" style="border-radius:12px"><a href="${escapeHtml(href)}" style="display:inline-block;padding:14px 24px;${font};color:${COLORS.ink};font-size:16px;font-weight:700;text-decoration:none">${label}</a></td></tr></table>`
const shell = (body) => `<!doctype html><html><body style="margin:0;padding:0;background:${COLORS.page}"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${COLORS.page}"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="${COLORS.panel}" style="max-width:600px;border:1px solid ${COLORS.line};border-radius:18px;border-collapse:separate;overflow:hidden"><tr><td style="${cell};padding-top:22px;padding-bottom:22px;${font};color:${COLORS.pink};font-size:19px;font-weight:700">Special Finds</td></tr>${body}<tr><td style="${cell};padding-top:18px;padding-bottom:18px;border-top:1px solid ${COLORS.line};${font};color:${COLORS.muted};font-size:13px">Special Finds</td></tr></table></td></tr></table></body></html>`

export function renderPasswordResetEmail({ resetUrl }) {
  const subject = 'Reset your Special Finds Admin password'
  const text = `A password reset was requested for the Special Finds Admin account.\n\nChoose a new password: ${resetUrl}\n\nThis link expires in 30 minutes and can be used once. If you did not request it, you can ignore this email.`
  const html = shell(`<tr><td style="${cell};padding-top:30px;padding-bottom:30px;border-top:1px solid ${COLORS.line}"><h1 style="margin:0 0 16px;${font};color:${COLORS.text};font-size:32px;line-height:1.15">Reset your Admin password</h1><p style="margin:0;${font};color:${COLORS.muted};font-size:16px;line-height:1.55">A password reset was requested for your Special Finds Admin account.</p>${button(resetUrl, 'Choose a new password')}</td></tr>${section(`<p style="margin:0;${font};color:${COLORS.muted};font-size:14px;line-height:1.55">This secure link expires in 30 minutes and can be used once. If you did not request it, you can ignore this email.</p>`)}`)
  return { subject, text, html }
}

const SIGNED_OUT = 'Other signed-in Admin sessions were signed out and any unused password-reset link was cancelled.'
const IF_NOT_YOU = 'If you did not make this change, treat the Admin account as compromised: block it in Cloudflare Access, then reset the password with the operator command (admin:create) and review recent security events.'
const SECURITY_NOTICES = Object.freeze({
  account_changed: {
    title: 'Admin account details changed',
    body: 'The username or email of your Special Finds Admin account was changed.',
    next: [SIGNED_OUT, IF_NOT_YOU],
  },
  password_changed: {
    title: 'Admin password changed',
    body: 'The password of your Special Finds Admin account was changed through a reset link.',
    next: ['Every Admin session was signed out.', IF_NOT_YOU],
  },
  notification_email_changed: {
    title: 'New-order email changed',
    body: 'The email address that receives new-order notifications for Special Finds was changed. This address no longer receives them.',
    next: [SIGNED_OUT, IF_NOT_YOU],
  },
  // Security sweep B6.4 threshold alerts (server/security/events.js SECURITY_SIGNALS).
  alert_failed_sign_ins: {
    title: 'Repeated failed Admin sign-ins',
    body: 'At least 10 failed Admin sign-ins, password confirmations or password-reset attempts happened within an hour.',
    next: ['Review the security events on the Admin overview.', 'If they are not yours: keep Cloudflare Access limited to your own identity, reset the Admin password, and sign out of all devices.'],
  },
  alert_checkout_limits: {
    title: 'Checkout limits are being hit',
    body: 'At least 20 checkout attempts were refused by a limit within an hour. This can be someone trying to place many orders.',
    next: ['Review new Pending orders before confirming them. Ordinary cancellation sends the customer a cancellation email.', 'If it continues, ask the operator to pause checkout until it stops.'],
  },
  alert_email_delivery: {
    title: 'Order emails need attention',
    body: 'An order email failed, expired unsent, has waited over an hour, or was held because the daily customer-email limit was reached.',
    next: ['Open the affected Orders in Admin and check their email status.', 'Held emails stay unsent until they are reviewed and released; emails older than 24 hours are never sent.'],
  },
})

/**
 * A security notice or alert to the Admin (security sweep R05, B6.4): fixed, store-controlled text only, never a
 * token, link or value entered by anyone. `at` is the time of the change or alert.
 */
export function renderSecurityNotice(kind, { at = new Date() } = {}) {
  const notice = SECURITY_NOTICES[kind]
  if (!notice) throw new TypeError(`Unknown security notice ${kind}.`)
  const when = `${at.toISOString().replace('T', ' ').slice(0, 16)} UTC`
  const subject = `Special Finds: ${notice.title}`
  const text = `${notice.body}\n\nWhen: ${when}\n\n${notice.next.join('\n\n')}`
  const paragraphs = notice.next.map((line, index) => `<p style="margin:0${index < notice.next.length - 1 ? ' 0 12px' : ''};${font};color:${index ? COLORS.text : COLORS.muted};font-size:14px;line-height:1.55">${line}</p>`).join('')
  const html = shell(`<tr><td style="${cell};padding-top:30px;padding-bottom:30px;border-top:1px solid ${COLORS.line}"><h1 style="margin:0 0 16px;${font};color:${COLORS.text};font-size:28px;line-height:1.2">${notice.title}</h1><p style="margin:0 0 12px;${font};color:${COLORS.muted};font-size:16px;line-height:1.55">${notice.body}</p><p style="margin:0;${font};color:${COLORS.muted};font-size:14px;line-height:1.55">When: ${when}</p></td></tr>${section(paragraphs)}`)
  return { subject, text, html }
}

// Customer emails carry store-controlled content only (security sweep B5.2): no name, address, area, building or
// notes typed at checkout, so nobody can put their own words in front of a recipient through this sender. The
// store's new-order email and the confirmation page keep every detail.
const ZONE_LABELS = { inside_beirut: 'Inside Beirut', outside_beirut: 'Outside Beirut' }
const zoneLabel = (order) => ZONE_LABELS[order.delivery_zone] ?? 'Delivery'

function customerTemplate(snapshot, appOrigin) {
  const { order, items } = snapshot
  const trackUrl = `${appOrigin}/track-order`
  const reference = clean(order.tracking_id)
  const subject = `Special Finds order ${reference} received`
  const text = `Hello,

We received your Special Finds order ${reference}. It is pending confirmation.
Tracking reference: ${reference}

${textItems(items)}

${totalsText(order)}

Delivery zone: ${zoneLabel(order)}

Payment: Cash on delivery

Track your order at ${trackUrl} using your tracking reference and phone number.`
  const html = shell(`<tr><td style="${cell};padding-top:30px;padding-bottom:26px;border-top:1px solid ${COLORS.line}"><h1 style="margin:0 0 16px;${font};color:${COLORS.text};font-size:32px;line-height:1.15">Thank you for your order</h1><p style="margin:0 0 6px;${font};color:${COLORS.text};font-size:17px;line-height:1.55">Hello,</p><p style="margin:0 0 20px;${font};color:${COLORS.muted};font-size:16px;line-height:1.55">We&rsquo;ve received your order and will keep you updated.</p>${customerMeta(order)}</td></tr>${section(`${heading('Your items')}<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${htmlItems(items)}</table>`)}${section(`${heading('Order totals')}${totalsHtml(order)}<div style="height:14px"></div>${facts(order)}`)}${section(`${heading('Delivery')}<p style="margin:0;${font};color:${COLORS.text};font-size:15px;line-height:1.55">${zoneLabel(order)}</p>`)}${section(`${heading('Follow your order')}<p style="margin:0;${font};color:${COLORS.muted};font-size:15px;line-height:1.5">Use the reference above and your checkout phone number to track your order.</p>${button(trackUrl, 'Track your order')}`)}`)
  return { subject, text, html }
}

function adminTemplate(snapshot, appOrigin) {
  const { order, items } = snapshot
  const ordersUrl = `${appOrigin}/admin/orders`
  const subject = `New Special Finds order ${orderNumber(order.number)}`
  const text = `New order ${orderNumber(order.number)} is pending confirmation.
Tracking reference: ${clean(order.tracking_id)}

Customer: ${clean(order.customer_name)}
Email: ${clean(order.customer_email)}
Phone: ${clean(order.customer_phone)}

Delivery:
${deliveryText(order)}

${textItems(items, { includeSku: true })}

${totalsText(order)}
Payment: Cash on delivery

Review orders: ${ordersUrl}`
  const html = shell(`<tr><td style="${cell};padding-top:30px;padding-bottom:26px;border-top:1px solid ${COLORS.line}"><h1 style="margin:0 0 16px;${font};color:${COLORS.text};font-size:32px;line-height:1.15">New order received</h1>${adminMeta(order)}</td></tr>${section(`${heading('Customer &amp; contact')}<p style="margin:0;${font};color:${COLORS.text};font-size:15px;line-height:1.55">${escapeHtml(order.customer_name)}<br><a href="mailto:${escapeHtml(order.customer_email)}" style="color:${COLORS.pink};text-decoration:none">${escapeHtml(order.customer_email)}</a><br>${escapeHtml(order.customer_phone)}</p>`)}${section(`${heading('Delivery details')}<p style="margin:0;${font};color:${COLORS.text};font-size:15px;line-height:1.55">${escapeHtml(deliveryText(order)).replaceAll('\n', '<br>')}</p>`)}${section(`${heading('Your items')}<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${htmlItems(items, { includeSku: true })}</table>`)}${section(`${heading('Order totals')}${totalsHtml(order)}<div style="height:14px"></div>${facts(order)}${button(ordersUrl, 'Review order')}`)}`)
  return { subject, text, html }
}

// Cancellation is allowed only before confirmation, when nothing has been paid (COD is paid at dispatch,
// Whish only after confirmation). The wording follows the stored payment state and promises no refund.
function paymentNote(order) {
  return order.payment_status === 'unpaid' ? 'No payment was taken, so nothing is due.' : 'Contact Special Finds about this order’s payment.'
}

function cancellationTemplate(snapshot, appOrigin) {
  const { order, items } = snapshot
  const trackUrl = `${appOrigin}/track-order`
  const reference = clean(order.tracking_id)
  const subject = `Special Finds order ${reference} cancelled`
  const text = `Hello,

Your order has been cancelled.
Order ${reference}
Tracking reference: ${reference}
Status: Cancelled

${textItems(items)}

${totalsText(order)}

Payment: Cash on delivery. ${paymentNote(order)}

You can see this order's status at ${trackUrl} with your tracking reference and phone number.`
  const status = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="padding:5px 0;${font};color:${COLORS.muted};font-size:14px">Status</td><td align="right" style="padding:5px 0;${font};color:${COLORS.text};font-size:14px">Cancelled</td></tr><tr><td style="padding:5px 0;${font};color:${COLORS.muted};font-size:14px">Payment method</td><td align="right" style="padding:5px 0;${font};color:${COLORS.text};font-size:14px">Cash on delivery</td></tr></table><p style="margin:12px 0 0;${font};color:${COLORS.muted};font-size:14px;line-height:1.5">${escapeHtml(paymentNote(order))}</p>`
  const html = shell(`<tr><td style="${cell};padding-top:30px;padding-bottom:26px;border-top:1px solid ${COLORS.line}"><h1 style="margin:0 0 16px;${font};color:${COLORS.text};font-size:32px;line-height:1.15">Your order has been cancelled</h1><p style="margin:0 0 6px;${font};color:${COLORS.text};font-size:17px;line-height:1.55">Hello,</p><p style="margin:0 0 20px;${font};color:${COLORS.muted};font-size:16px;line-height:1.55">Your order has been cancelled and won&rsquo;t be delivered.</p>${customerMeta(order)}</td></tr>${section(`${heading('Order summary')}<table role="presentation" width="100%" cellspacing="0" cellpadding="0">${htmlItems(items)}</table>`)}${section(`${heading('Order totals')}${totalsHtml(order)}<div style="height:14px"></div>${status}`)}${section(`${heading('Order status')}<p style="margin:0;${font};color:${COLORS.muted};font-size:15px;line-height:1.5">Use the reference above and your checkout phone number to see this order&rsquo;s status.</p>${button(trackUrl, 'View order status')}`)}`)
  return { subject, text, html }
}

export function renderOrderEmail({ messageType, snapshot, appOrigin }) {
  if (!snapshot?.order || !Array.isArray(snapshot.items)) throw new TypeError('An Order email snapshot is required.')
  if (messageType === EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT) return customerTemplate(snapshot, appOrigin)
  if (messageType === EMAIL_MESSAGE.ADMIN_NEW_ORDER) return adminTemplate(snapshot, appOrigin)
  if (messageType === EMAIL_MESSAGE.CUSTOMER_CANCELLATION) return cancellationTemplate(snapshot, appOrigin)
  throw new TypeError('Unsupported Order email message type.')
}
