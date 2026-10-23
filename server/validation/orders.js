import { checkCustomerEmail } from '../../shared/customer-email.js'
import { ORDER_LINE_QUANTITY_MAX, ORDER_LINES_MAX } from '../../shared/limits.js'
import { normalizePhone } from '../../shared/phone.js'
import { HttpError } from '../utils/http-error.js'

const ID = /^[1-9]\d{0,17}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const TRACKING = /^SF-[A-HJ-NP-Z2-9]{6}$/
// Customer-entered snapshots are plain text; database control characters are never valid here.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const PHONE_MESSAGE = 'Enter a valid phone number for the chosen country.'
const ZONES = new Set(['inside_beirut', 'outside_beirut'])
const STATUSES = new Set(['pending_confirmation', 'confirmed', 'out_for_delivery', 'delivery_failed', 'cancelled'])
const ACTIONS = new Set(['confirm', 'cancel', 'cancel-spam', 'out-for-delivery', 'delivery-failed'])
const SPAM_CANCEL_MAX = 100

const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const invalid = (fields) => new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
const only = (value, allowed, fields, prefix = '') => {
  if (!object(value)) { fields[prefix.slice(0, -1) || 'request'] = 'Send a JSON object.'; return false }
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fields[`${prefix}${key}`] = 'This field is not allowed.'
  return true
}
const text = (value, key, fields, max, { optional = false } = {}) => {
  if (optional && (value == null || value === '')) return null
  if (typeof value !== 'string') { fields[key] = 'Enter text.'; return null }
  const result = value.trim()
  if (!result || result.length > max || CONTROL.test(result)) fields[key] = `Enter 1 to ${max} characters.`
  return result
}
const id = (value, key, fields) => {
  const result = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof result !== 'string' || !ID.test(result)) fields[key] = 'Choose a valid item.'
  return result
}
const cents = (value, key, fields) => {
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) fields[key] = 'Enter a valid whole number of cents.'
  return value
}

export function validateCheckout(body) {
  const fields = {}
  if (!only(body, ['checkoutKey', 'customer', 'delivery', 'lines', 'expected'], fields)) throw invalid(fields)
  if (typeof body.checkoutKey !== 'string' || !UUID.test(body.checkoutKey)) fields.checkoutKey = 'Send a valid checkout key.'

  const customer = only(body.customer, ['name', 'email', 'phone'], fields, 'customer.') ? body.customer : {}
  const name = text(customer.name, 'customer.name', fields, 120)
  // Approved mainstream providers only (shared/customer-email.js), enforced here whatever the client did.
  const checked = checkCustomerEmail(customer.email)
  if (checked.error) fields['customer.email'] = checked.error
  const email = checked.email ?? null
  // Canonical E.164, re-validated here whatever the client sent; a bare national
  // number is read as Lebanese, so every historical Lebanese format still passes.
  const phone = normalizePhone(customer.phone)
  if (!phone) fields['customer.phone'] = PHONE_MESSAGE

  const delivery = only(body.delivery, ['zone', 'area', 'address', 'building', 'notes'], fields, 'delivery.') ? body.delivery : {}
  const zone = delivery.zone
  if (typeof zone !== 'string' || !ZONES.has(zone)) fields['delivery.zone'] = 'Choose Inside Beirut or Outside Beirut.'
  const area = text(delivery.area, 'delivery.area', fields, 80)
  const address = text(delivery.address, 'delivery.address', fields, 200)
  const building = text(delivery.building, 'delivery.building', fields, 120, { optional: true })
  const notes = text(delivery.notes, 'delivery.notes', fields, 500, { optional: true })

  // Order shape caps (B5.1/D01): enforced here whatever the cart allowed.
  if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > ORDER_LINES_MAX) fields.lines = `Add 1 to ${ORDER_LINES_MAX} different items.`
  const seen = new Set()
  const lines = Array.isArray(body.lines) ? body.lines.map((line, index) => {
    const prefix = `lines.${index}.`
    if (!only(line, ['productId', 'variantId', 'quantity', 'expectedRegularCents', 'expectedUnitCents'], fields, prefix)) return null
    const productId = id(line.productId, `${prefix}productId`, fields)
    const variantId = id(line.variantId, `${prefix}variantId`, fields)
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || line.quantity > ORDER_LINE_QUANTITY_MAX) fields[`${prefix}quantity`] = `Choose 1 to ${ORDER_LINE_QUANTITY_MAX} of each item.`
    const expectedRegularCents = cents(line.expectedRegularCents, `${prefix}expectedRegularCents`, fields)
    const expectedUnitCents = cents(line.expectedUnitCents, `${prefix}expectedUnitCents`, fields)
    if (Number.isSafeInteger(expectedRegularCents) && Number.isSafeInteger(expectedUnitCents) && expectedUnitCents > expectedRegularCents) fields[`${prefix}expectedUnitCents`] = 'The expected price is invalid.'
    const key = `${productId}:${variantId}`
    if (seen.has(key)) fields[`${prefix}variantId`] = 'Each Product and Variant may appear only once.'
    seen.add(key)
    return { productId, variantId, quantity: line.quantity, expectedRegularCents, expectedUnitCents }
  }).filter(Boolean) : []

  const expected = only(body.expected, ['subtotalCents', 'deliveryFeeCents', 'totalCents'], fields, 'expected.') ? body.expected : {}
  const subtotalCents = cents(expected.subtotalCents, 'expected.subtotalCents', fields)
  const deliveryFeeCents = cents(expected.deliveryFeeCents, 'expected.deliveryFeeCents', fields)
  const totalCents = cents(expected.totalCents, 'expected.totalCents', fields)
  if (Number.isSafeInteger(subtotalCents) && Number.isSafeInteger(deliveryFeeCents) && Number.isSafeInteger(totalCents) && totalCents !== subtotalCents + deliveryFeeCents) fields['expected.totalCents'] = 'The expected total is invalid.'
  if (Object.keys(fields).length) throw invalid(fields)
  return {
    checkoutKey: body.checkoutKey.toLowerCase(), customer: { name, email, phone },
    delivery: { zone, area, address, building, notes }, lines,
    expected: { subtotalCents, deliveryFeeCents, totalCents },
  }
}

export function validateTrackOrder(body) {
  const fields = {}
  if (!only(body, ['trackingId', 'phone'], fields)) throw invalid(fields)
  const trackingId = typeof body.trackingId === 'string' ? body.trackingId.trim().toUpperCase() : ''
  const phone = normalizePhone(body.phone)
  if (!TRACKING.test(trackingId)) fields.trackingId = 'Enter a valid tracking ID.'
  if (!phone) fields.phone = PHONE_MESSAGE
  if (Object.keys(fields).length) throw invalid(fields)
  return { trackingId, phone }
}

export function validateOrderId(value) {
  const fields = {}; const result = id(value, 'id', fields)
  if (Object.keys(fields).length) throw invalid(fields)
  return result
}

export function validateOrderList(query) {
  const fields = {}
  only(query, ['page', 'pageSize', 'search', 'status', 'payment', 'period'], fields)
  const page = query.page == null ? 1 : Number(query.page)
  const pageSize = query.pageSize == null ? 10 : Number(query.pageSize)
  if (!Number.isInteger(page) || page < 1 || page > 100_000) fields.page = 'Choose a valid page.'
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fields.pageSize = 'Choose 1 to 100 items per page.'
  const search = typeof query.search === 'string' ? query.search.trim() : ''
  if (search.length > 100 || (query.search != null && typeof query.search !== 'string')) fields.search = 'Enter a valid search.'
  const status = query.status ?? ''
  if (status && status !== 'in_progress' && !STATUSES.has(status)) fields.status = 'Choose a valid status.'
  const payment = query.payment ?? ''
  if (payment && !['unpaid', 'cod', 'whish'].includes(payment)) fields.payment = 'Choose a valid payment filter.'
  const period = query.period ?? 'all'
  if (!['all', '1', '7', '30'].includes(period)) fields.period = 'Choose a valid date range.'
  if (Object.keys(fields).length) throw invalid(fields)
  return { page, pageSize, search, status, payment, period }
}

export function validateOrderAction(value) {
  if (!ACTIONS.has(value)) throw invalid({ action: 'Choose a valid Order action.' })
  return value
}

export function validateWhishPayment(body) {
  const fields = {}
  if (!only(body, ['publicId'], fields)) throw invalid(fields)
  const publicId = text(body.publicId, 'publicId', fields, 64)
  if (Object.keys(fields).length) throw invalid(fields)
  return { publicId }
}

export function validateTransactionList(query) {
  const base = validateOrderList({ page: query.page, pageSize: query.pageSize, search: query.search, period: query.period })
  const fields = {}
  only(query, ['page', 'pageSize', 'search', 'status', 'period'], fields)
  const status = query.status ?? ''
  if (status && !['paid', 'reversed'].includes(status)) fields.status = 'Choose a valid transaction state.'
  if (Object.keys(fields).length) throw invalid(fields)
  return { page: base.page, pageSize: base.pageSize, search: base.search, period: base.period, status }
}

export function validateRevenue(query) {
  const fields = {}
  only(query, ['days'], fields)
  const days = Number(query.days ?? 30)
  if (![7, 30].includes(days)) fields.days = 'Choose 7 or 30 days.'
  if (Object.keys(fields).length) throw invalid(fields)
  return { days }
}

export function validateNotificationRead(body) {
  const fields = {}
  if (!only(body, ['read'], fields)) throw invalid(fields)
  if (typeof body.read !== 'boolean') fields.read = 'Choose true or false.'
  if (Object.keys(fields).length) throw invalid(fields)
  return body.read
}

/** Bulk cancel-as-spam (owner decision D10): 1 to SPAM_CANCEL_MAX distinct Order ids. */
export function validateSpamCancel(body) {
  const fields = {}
  if (!only(body, ['orderIds'], fields)) throw invalid(fields)
  const ids = Array.isArray(body.orderIds) ? body.orderIds.map((value, index) => id(value, `orderIds.${index}`, fields)) : []
  if (!Array.isArray(body.orderIds) || ids.length < 1 || ids.length > SPAM_CANCEL_MAX || new Set(ids).size !== ids.length) {
    fields.orderIds = `Choose 1 to ${SPAM_CANCEL_MAX} different Orders.`
  }
  if (Object.keys(fields).length) throw invalid(fields)
  return { orderIds: ids }
}

export function validateCheckoutStatus(body) {
  const fields = {}
  if (!only(body, ['paused'], fields)) throw invalid(fields)
  if (typeof body.paused !== 'boolean') fields.paused = 'Choose whether checkout is paused.'
  if (Object.keys(fields).length) throw invalid(fields)
  return body.paused
}
