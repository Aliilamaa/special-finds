import { sessionStore, subtotalCents } from '../cart/cart.js'
import { checkCustomerEmail } from '../../shared/customer-email.js'
import { normalizeLebaneseMobile } from '../../shared/phone.js'

export { normalizeLebaneseMobile, normalizeLebanesePhone } from '../../shared/phone.js'

// Order presentation and form helpers. PostgreSQL is the Order authority;
// sessionStorage keeps only the last successful confirmation response so a
// refresh can still show it.
export const CONFIRMATION_STORAGE_KEY = 'special-finds:last-confirmation:v1'

/** The only payment method for now. */
export const CASH_ON_DELIVERY = { id: 'cod', label: 'Cash on Delivery' }

/**
 * Shopper-facing wording for internal order statuses. The order's status only: never
 * its payment state, method or Whish details, which stay in Admin.
 */
export const CUSTOMER_STATUS = {
  pending_confirmation: 'Pending confirmation',
  confirmed: 'Confirmed',
  out_for_delivery: 'Out for delivery',
  delivery_failed: 'Delivery failed',
  cancelled: 'Cancelled',
}

// Phone ---------------------------------------------------------------------

/** "+9613123456" -> "+961 3 123 456", "+96170123456" -> "+961 70 123 456". */
export function formatPhone(canonical) {
  const n = canonical.slice(4)
  return `+961 ${n.slice(0, -6)} ${n.slice(-6, -3)} ${n.slice(-3)}`
}

/** Only the last three digits stay readable: "•• ••• 456". */
export const maskedPhoneEnd = (canonical) => canonical.slice(-3)

// Order reference -----------------------------------------------------------

/** "sf-7kq2mx", "SF 7KQ2MX", "7KQ2MX" -> "SF-7KQ2MX"; anything else null. */
export function normalizeOrderReference(input) {
  const code = String(input ?? '').toUpperCase().replace(/[\s-]/g, '').replace(/^SF/, '')
  return /^[A-Z0-9]{6}$/.test(code) ? `SF-${code}` : null
}

/** "#001": the Admin-facing sequential Order number. */
export const formatOrderNumber = (number) => `#${String(number).padStart(3, '0')}`

// Snapshot, totals, storage ---------------------------------------------------

/** A cart line as it is kept in an order (read-only from then on). */
export function orderLineFrom(item) {
  return {
    id: item.id,
    productId: item.productId,
    name: item.name,
    image: item.image,
    options: item.options,
    quantity: item.quantity,
    unitCents: item.unitCents,
    priceCents: item.price.regularCents,
    lineCents: item.lineCents,
  }
}

/** Where an order is delivered: the shopper picks one at checkout; Store Details prices each (`setting`). */
export const DELIVERY_ZONES = [
  { id: 'inside_beirut', label: 'Inside Beirut', setting: 'deliveryFeeInside' },
  { id: 'outside_beirut', label: 'Outside Beirut', setting: 'deliveryFeeOutside' },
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

export function saveConfirmation(order, storage = sessionStore()) {
  try { storage?.setItem(CONFIRMATION_STORAGE_KEY, JSON.stringify(order)) } catch { /* The current navigation still carries it. */ }
}

export function lastConfirmation(storage = sessionStore()) {
  try { return JSON.parse(storage?.getItem(CONFIRMATION_STORAGE_KEY) ?? 'null') } catch { return null }
}

// Forms ----------------------------------------------------------------------

const PHONE_ERROR = 'Enter a valid Lebanese mobile number.'

/** Checkout errors by field name; empty when the form can be placed. */
export function checkoutErrors(values) {
  const errors = {}
  if (!values.name.trim()) errors.name = 'Enter your full name.'
  const emailProblem = typeof values.email === 'string' && values.email.trim() ? checkCustomerEmail(values.email).error : null
  if (typeof values.email !== 'string') errors.email = 'Enter a valid email address.'
  else if (!values.email.trim()) errors.email = 'Enter your email address.'
  else if (emailProblem) errors.email = emailProblem
  if (typeof values.phone !== 'string') errors.phone = PHONE_ERROR
  else if (!values.phone.trim()) errors.phone = 'Enter your phone number.'
  else if (!normalizeLebaneseMobile(values.phone)) errors.phone = PHONE_ERROR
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
  if (typeof values.phone !== 'string') errors.phone = PHONE_ERROR
  else if (!values.phone.trim()) errors.phone = 'Enter the phone number used for the order.'
  else if (!normalizeLebaneseMobile(values.phone)) errors.phone = PHONE_ERROR
  return errors
}

const DATE = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short' })

/** "1 October 2026 at 14:32". */
export const formatOrderDate = (iso) => DATE.format(new Date(iso))
