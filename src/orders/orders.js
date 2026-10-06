import { sessionStore, subtotalCents } from '../cart/cart.js'

// Mock orders (Phases 2E-2F): the frontend stand-in for the order API.
// Checkout places an order here and Track Order reads the same record back;
// nothing is sent anywhere and no stock is touched. Orders live in this
// tab's sessionStorage, like the cart. Each order is a snapshot taken at
// checkout (names, options, prices, images), so later catalogue or cart
// changes never rewrite it.

export const ORDERS_STORAGE_KEY = 'special-finds:orders:v1'

/** The only payment method for now. */
export const CASH_ON_DELIVERY = { id: 'cash-on-delivery', label: 'Cash on Delivery' }

/**
 * Shopper-facing wording for internal order statuses (a new order is
 * "reserved" until the owner confirms it). The order's status only: never
 * its payment state, method or Whish details, which stay in Admin.
 */
export const CUSTOMER_STATUS = {
  reserved: 'Pending confirmation',
  confirmed: 'Confirmed',
  out_for_delivery: 'Out for delivery',
  delivery_failed: 'Delivery failed',
  cancelled: 'Cancelled',
}

// Phone ---------------------------------------------------------------------

/**
 * A Lebanese phone number in one canonical form, "+961" plus the national
 * number, or null. Accepts local and international writing (03 123 456,
 * 70-123-456, (01) 123 456, +961 3 123 456, 00961 71 123 456, 961…), with
 * spaces, dots, dashes or brackets, and a stray trunk 0. Deliberately broad:
 * any 7-digit national number (landlines, 03 mobiles) or an 8-digit one
 * starting with 7 or 8 (newer mobiles), so no real prefix is turned away.
 */
export function normalizeLebanesePhone(input) {
  const raw = String(input ?? '').trim()
  if (!/^\+?[\d\s().-]+$/.test(raw)) return null
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+') || digits.startsWith('00')) {
    digits = digits.replace(/^00/, '')
    if (!digits.startsWith('961')) return null
    digits = digits.slice(3)
  } else if (digits.startsWith('961') && digits.length >= 10) {
    digits = digits.slice(3)
  }
  digits = digits.replace(/^0/, '')
  return /^[1-9]\d{6}$/.test(digits) || /^[78]\d{7}$/.test(digits) ? `+961${digits}` : null
}

/** "+9613123456" -> "+961 3 123 456", "+96170123456" -> "+961 70 123 456". */
export function formatPhone(canonical) {
  const n = canonical.slice(4)
  return `+961 ${n.slice(0, -6)} ${n.slice(-6, -3)} ${n.slice(-3)}`
}

/** Only the last three digits stay readable: "•• ••• 456". */
export const maskedPhoneEnd = (canonical) => canonical.slice(-3)

// Order reference -----------------------------------------------------------

const REFERENCE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O, 1/I

function newReference() {
  const bytes = crypto.getRandomValues(new Uint8Array(6))
  return `SF-${[...bytes].map((byte) => REFERENCE_CHARS[byte % 32]).join('')}`
}

/** "sf-7kq2mx", "SF 7KQ2MX", "7KQ2MX" -> "SF-7KQ2MX"; anything else null. */
export function normalizeOrderReference(input) {
  const code = String(input ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/^SF/, '')
  return /^[A-Z0-9]{6}$/.test(code) ? `SF-${code}` : null
}

// Snapshot, totals, storage ---------------------------------------------------

/** A cart line as it is kept in an order (read-only from then on). */
export function orderLineFrom(item) {
  const image = item.product.images?.[0]
  return {
    id: item.id,
    productId: item.product.id,
    name: item.product.name,
    image: image ? { src: image.src, alt: image.alt ?? '' } : null,
    options: item.product.optionGroups.map((group) => ({
      name: group.name,
      value: item.variant.options[group.id],
    })),
    quantity: item.quantity,
    unitCents: item.unitCents,
    priceCents: item.variant.priceCents,
    lineCents: item.lineCents,
  }
}

/** Where an order is delivered: the shopper picks one at checkout; Store Details prices each (`setting`). */
export const DELIVERY_ZONES = [
  { id: 'inside-beirut', label: 'Inside Beirut', setting: 'deliveryFeeInside' },
  { id: 'outside-beirut', label: 'Outside Beirut', setting: 'deliveryFeeOutside' },
]

/** "Inside Beirut" (empty for an order saved before zones existed). */
export const zoneLabel = (id) => DELIVERY_ZONES.find((zone) => zone.id === id)?.label ?? ''

/**
 * The delivery fee for an order placed now in `zone`, first match wins: 0
 * (Free, everywhere) while the free-delivery promotion runs, else that zone's
 * fee from Store Details (`settings`), else null (unknown, "To be confirmed",
 * also while no zone is chosen). Checkout shows it and saves that same value
 * into the order, so a later promotion or fee change never rewrites an order
 * already placed.
 */
export function deliveryFeeCents(settings, zone) {
  if (settings.freeDelivery) return 0
  const fee = settings[DELIVERY_ZONES.find((item) => item.id === zone)?.setting]?.trim()
  return fee ? Math.round(Number(fee) * 100) : null
}

/**
 * Subtotal (the cart's own helper), the delivery fee (0 = Free), and a
 * total only when the fee is known: an unknown fee is never treated as 0.
 */
export function orderTotals(lines, deliveryFeeCents) {
  const subtotal = subtotalCents(lines)
  return {
    subtotalCents: subtotal,
    deliveryFeeCents,
    totalCents: deliveryFeeCents == null ? null : subtotal + deliveryFeeCents,
  }
}

export function readOrders(storage = sessionStore()) {
  try {
    const orders = JSON.parse(storage?.getItem(ORDERS_STORAGE_KEY) ?? '[]')
    return Array.isArray(orders) ? orders : []
  } catch {
    return []
  }
}

/** The order placed most recently in this tab (the confirmation page). */
export const lastOrder = (storage = sessionStore()) => readOrders(storage).at(-1) ?? null

/**
 * Places a mock order and keeps it for this tab: a snapshot of the cart
 * lines, the contact and delivery details, Cash on Delivery, and status
 * "reserved". Callers validate first (checkoutErrors).
 */
export function placeOrder({ items, contact, delivery, deliveryFeeCents }, storage = sessionStore()) {
  const orders = readOrders(storage)
  let reference
  do reference = newReference()
  while (orders.some((order) => order.reference === reference))
  const lines = items.map(orderLineFrom)
  const order = {
    reference,
    placedAt: new Date().toISOString(),
    status: 'reserved',
    paymentMethod: CASH_ON_DELIVERY.id,
    contact: { ...contact, phone: normalizeLebanesePhone(contact.phone) },
    delivery,
    lines,
    ...orderTotals(lines, deliveryFeeCents),
  }
  try {
    storage?.setItem(ORDERS_STORAGE_KEY, JSON.stringify([...orders, order]))
  } catch {
    // Blocked storage: the confirmation still shows this order this visit.
  }
  return order
}

/**
 * The order matching BOTH credentials exactly (after normalising), or null.
 * Every mismatch gets the same null, so an order number alone reveals
 * nothing.
 */
export function findOrder(reference, phone, storage = sessionStore()) {
  const ref = normalizeOrderReference(reference)
  const tel = normalizeLebanesePhone(phone)
  if (!ref || !tel) return null
  return readOrders(storage).find((order) => order.reference === ref && order.contact.phone === tel) ?? null
}

// Forms ----------------------------------------------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const PHONE_HINT = 'Enter a Lebanese number, like 03 123 456 or +961 70 123 456.'

/** Checkout errors by field name; empty when the form can be placed. */
export function checkoutErrors(values) {
  const errors = {}
  if (!values.name.trim()) errors.name = 'Enter your full name.'
  if (!values.email.trim()) errors.email = 'Enter your email address.'
  else if (!EMAIL.test(values.email.trim())) errors.email = 'Enter an email address like name@example.com.'
  if (!values.phone.trim()) errors.phone = 'Enter your phone number.'
  else if (!normalizeLebanesePhone(values.phone)) errors.phone = PHONE_HINT
  if (!DELIVERY_ZONES.some((zone) => zone.id === values.zone)) errors.zone = 'Choose Inside Beirut or Outside Beirut.'
  if (!values.area.trim()) errors.area = 'Enter your area or city.'
  if (!values.address.trim()) errors.address = 'Enter your delivery address.'
  return errors
}

/** Track Order errors by field name. */
export function trackingErrors(values) {
  const errors = {}
  if (!values.reference.trim()) errors.reference = 'Enter your tracking ID.'
  else if (!normalizeOrderReference(values.reference)) {
    errors.reference = 'Enter the tracking ID from your confirmation, like SF-7KQ2MX.'
  }
  if (!values.phone.trim()) errors.phone = 'Enter the phone number used for the order.'
  else if (!normalizeLebanesePhone(values.phone)) errors.phone = PHONE_HINT
  return errors
}

const DATE = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short' })

/** "1 October 2026 at 14:32". */
export const formatOrderDate = (iso) => DATE.format(new Date(iso))
