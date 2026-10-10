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
    return `<li><strong>${escapeHtml(item.product_name)}</strong>${details ? ` (${escapeHtml(details)})` : ''}${sku} &middot; Qty ${item.quantity} &middot; ${money(unit)} each &middot; ${money(item.line_total_cents)}</li>`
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
  return `<p>Subtotal: ${money(order.subtotal_cents)}<br>Delivery: ${order.delivery_fee_cents === 0 ? 'Free' : money(order.delivery_fee_cents)}<br><strong>Total: ${money(order.total_cents)}</strong></p>`
}

function customerTemplate(snapshot, appOrigin) {
  const { order, items } = snapshot
  const trackUrl = `${appOrigin}/track-order`
  const subject = `Special Finds order ${orderNumber(order.number)} received`
  const text = `Hi ${clean(order.customer_name)},

We received your Special Finds order ${orderNumber(order.number)}. It is pending confirmation.
Tracking reference: ${clean(order.tracking_id)}

${textItems(items)}

${totalsText(order)}

Delivery to:
${deliveryText(order)}

Payment: Cash on delivery

Track your order at ${trackUrl} using your tracking reference and phone number.`
  const html = `<h1>We received your order</h1><p>Hi ${escapeHtml(order.customer_name)},</p><p>Your Special Finds order <strong>${orderNumber(order.number)}</strong> is <strong>pending confirmation</strong>.</p><p>Tracking reference: <strong>${escapeHtml(order.tracking_id)}</strong></p><ul>${htmlItems(items)}</ul>${totalsHtml(order)}<p><strong>Delivery to</strong><br>${escapeHtml(deliveryText(order)).replaceAll('\n', '<br>')}</p><p>Payment: Cash on delivery</p><p><a href="${escapeHtml(trackUrl)}">Track your order</a> using your tracking reference and phone number.</p>`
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
  const html = `<h1>New order ${orderNumber(order.number)}</h1><p>Status: <strong>Pending confirmation</strong><br>Tracking reference: <strong>${escapeHtml(order.tracking_id)}</strong></p><p><strong>Customer</strong><br>${escapeHtml(order.customer_name)}<br>${escapeHtml(order.customer_email)}<br>${escapeHtml(order.customer_phone)}</p><p><strong>Delivery</strong><br>${escapeHtml(deliveryText(order)).replaceAll('\n', '<br>')}</p><ul>${htmlItems(items, { includeSku: true })}</ul>${totalsHtml(order)}<p>Payment: Cash on delivery</p><p><a href="${escapeHtml(ordersUrl)}">Review orders</a></p>`
  return { subject, text, html }
}

export function renderOrderEmail({ messageType, snapshot, appOrigin }) {
  if (!snapshot?.order || !Array.isArray(snapshot.items)) throw new TypeError('An Order email snapshot is required.')
  if (messageType === EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT) return customerTemplate(snapshot, appOrigin)
  if (messageType === EMAIL_MESSAGE.ADMIN_NEW_ORDER) return adminTemplate(snapshot, appOrigin)
  throw new TypeError('Unsupported Order email message type.')
}
