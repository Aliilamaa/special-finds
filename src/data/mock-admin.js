// TEMPORARY Admin mock data (Phase 3, frontend only). Replaced by the order,
// payment and catalogue APIs later.
//
// Orders (and the notifications, transactions and revenue built from them)
// have no storefront equivalent, so they are generated here: deterministic
// (a seeded random), dated relative to today, and made only of real catalogue
// variants at their catalogue prices, snapshotted with checkout's own helpers.
// Each order has an Admin number (#001, in the order they were placed) beside
// the customer's tracking ID (SF-XXXXXX), which shoppers keep using. The
// catalogue views below take the live catalogue (mock-store.js), never a copy.
import { resolveLines } from '../cart/cart.js'
import { CASH_ON_DELIVERY, orderLineFrom, orderTotals } from '../orders/orders.js'
import { indexCategories } from '../utils/catalog.js'
import { formatPrice } from '../utils/money.js'
import { productLifecycle, seedNotifications, variantSku } from './mock-store.js'
import { MOCK_PRODUCTS } from './mock-storefront.js'

/** The one Admin account (identity only; no auth yet). */
export const ADMIN = { name: 'Ali Lamaa', role: 'Admin' }

/** Order statuses in their lifecycle order; words and tones live in admin-helpers.js (STATUS). */
export const ORDER_STATUSES = ['reserved', 'confirmed', 'out_for_delivery', 'paid', 'delivery_failed', 'denied']

/** Payment methods by id. Cash on Delivery only at launch. */
export const PAYMENT_METHODS = { [CASH_ON_DELIVERY.id]: CASH_ON_DELIVERY.label }

// Generated orders ------------------------------------------------------------

const DAY = 864e5
const NOW = Date.now()

// mulberry32: a tiny seeded PRNG, so every load shows the same mock.
let seed = 2026
function random() {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const pick = (list) => list[Math.floor(random() * list.length)]

const CUSTOMERS = [
  'Sarah Haddad', 'Nour Khalil', 'Rana Mansour', 'Maya Saad', 'Lara Aoun', 'Yasmine Bitar',
  'Dana Chahine', 'Rita Eid', 'Joelle Gemayel', 'Hiba Nasser', 'Zeina Rizk', 'Carla Tannous',
  'Nadine Wehbe', 'Rima Zein', 'Christelle Daher', 'Lynn Farah', 'Sara Jaber', 'Mira Karam',
  'Tala Moussa', 'Perla Nakhle', 'Grace Sfeir', 'Leila Abboud', 'Zainab Taher', 'Dina Rahal',
]
const AREAS = [
  'Achrafieh', 'Hamra', 'Gemmayzeh', 'Mar Mikhael', 'Verdun', 'Badaro', 'Jounieh', 'Jbeil',
  'Dbayeh', 'Antelias', 'Hazmieh', 'Broummana', 'Zahle', 'Saida', 'Batroun',
]
// The areas above that lie inside Beirut; every other one is Outside Beirut.
const BEIRUT = new Set(['Achrafieh', 'Hamra', 'Gemmayzeh', 'Mar Mikhael', 'Verdun', 'Badaro'])
const withZone = (delivery) => ({ zone: BEIRUT.has(delivery.area) ? 'inside-beirut' : 'outside-beirut', ...delivery })
const STREETS =['Rue Gouraud', 'Rue Monot', 'Hamra Street', 'Rue Pasteur', 'Rue Sursock', 'Main Road', 'Seaside Road']
const BUILDINGS = ['Haddad Building, 3rd floor', 'Cedar Tower, 5th floor', 'Saad Building', 'Rose Center, 2nd floor', '', '']
const NOTES = ['Call before arriving', 'Leave it with the concierge', 'Please deliver after 5 pm', '', '', '', '']
const PREFIXES = ['3', '70', '71', '76', '78', '79', '81']
const REF_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

/** Newer orders are still moving; older ones have mostly been paid. */
function statusFor(ageDays) {
  const roll = random()
  if (ageDays < 1) return roll < 0.75 ? 'reserved' : 'confirmed'
  if (ageDays < 3) {
    if (roll < 0.2) return 'reserved'
    if (roll < 0.6) return 'confirmed'
    return roll < 0.9 ? 'out_for_delivery' : 'denied'
  }
  if (ageDays < 5) return roll < 0.3 ? 'out_for_delivery' : roll < 0.88 ? 'paid' : 'delivery_failed'
  return roll < 0.86 ? 'paid' : roll < 0.93 ? 'delivery_failed' : 'denied'
}

function mockOrders(days) {
  const inStock = MOCK_PRODUCTS.flatMap((product) =>
    product.variants.filter((variant) => variant.stock > 0).map((variant) => ({ product, variant })),
  )
  const orders = []
  const references = new Set()
  for (let day = days - 1; day >= 0; day--) {
    for (let n = pick([0, 1, 1, 1, 2, 2, 3]); n > 0; n--) {
      const placed = NOW - day * DAY - (5 + Math.floor(random() * 600)) * 60000
      const age = (NOW - placed) / DAY
      const raw = new Map()
      for (let lines = pick([1, 1, 1, 2, 2, 3]); lines > 0; lines--) {
        const { product, variant } = pick(inStock)
        const id = `${product.id}::${variant.id}`
        raw.set(id, { id, productId: product.id, variantId: variant.id, quantity: pick([1, 1, 1, 2]) })
      }
      const lines = resolveLines([...raw.values()], MOCK_PRODUCTS).map(orderLineFrom)
      const name = pick(CUSTOMERS)
      const [first, last] = name.split(' ')
      let reference
      do reference = `SF-${Array.from({ length: 6 }, () => pick([...REF_CHARS])).join('')}`
      while (references.has(reference))
      references.add(reference)
      const status = statusFor(age)
      const paidAt =
        status === 'paid' ? Math.min(placed + (20 + Math.floor(random() * 40)) * 3600000, NOW - 3600000) : null
      orders.push({
        reference,
        placedAt: new Date(placed).toISOString(),
        status,
        paymentMethod: CASH_ON_DELIVERY.id,
        paidAt: paidAt && new Date(paidAt).toISOString(),
        contact: {
          name,
          email: `${first}.${last[0]}@example.com`.toLowerCase(),
          phone: `+961${pick(PREFIXES)}${String(Math.floor(random() * 1e6)).padStart(6, '0')}`,
        },
        delivery: withZone({ area: pick(AREAS), address: pick(STREETS), building: pick(BUILDINGS), notes: pick(NOTES) }),
        lines,
        // Free delivery for the first month (MOCK_PROMOTION), as checkout saved it.
        ...orderTotals(lines, 0),
      })
    }
  }
  // Admin numbers follow the order they were placed: #001 is the first.
  orders.sort((a, b) => a.placedAt.localeCompare(b.placedAt)).forEach((order, index) => {
    order.number = index + 1
  })
  return orders.reverse()
}

/** Newest first. Sixty days, so every 30-day figure has a previous period. */
export const MOCK_ORDERS = mockOrders(60)

/** "#001": the Admin's number for an order (shoppers see its SF- tracking ID). */
export const formatOrderNumber = (number) => `#${String(number).padStart(3, '0')}`

export const orderByNumber = (number) => MOCK_ORDERS.find((order) => order.number === Number(number)) ?? null

/** "Sarah Haddad" -> "Sarah H." for lists; the full name shows in details. */
export function shortName(name) {
  const [first, last] = name.split(' ')
  return last ? `${first} ${last[0]}.` : first
}

export const itemCount = (order) => order.lines.reduce((sum, line) => sum + line.quantity, 0)

/** Confirmed or out for delivery: accepted, cash not collected yet. */
export const inProgress = (order) => order.status === 'confirmed' || order.status === 'out_for_delivery'

// Periods ------------------------------------------------------------------------

const today = new Date(NOW)
today.setHours(0, 0, 0, 0)

/** [from, to) in ms: the last `days` calendar days, today included, or the `days` before them. */
function range(days, previous = false) {
  const from = new Date(today)
  from.setDate(from.getDate() - (days - 1) - (previous ? days : 0))
  const to = new Date(from)
  to.setDate(to.getDate() + days)
  return [from.getTime(), to.getTime()]
}

export function inPeriod(iso, days, previous = false) {
  if (!iso) return false
  const [from, to] = range(days, previous)
  const time = Date.parse(iso)
  return time >= from && time < to
}

/** One bucket per calendar day, oldest first: `at(order)` picks the date that counts. */
export function dailySeries(days, orders, at, valueOf = () => 1) {
  const key = (date) => date.toDateString()
  const buckets = Array.from({ length: days }, (_, i) => {
    const date = new Date(today)
    date.setDate(date.getDate() - (days - 1 - i))
    return { key: key(date), date, value: 0 }
  })
  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]))
  for (const order of orders) {
    const when = at(order)
    const bucket = when && byKey.get(key(new Date(when)))
    if (bucket) bucket.value += valueOf(order)
  }
  return buckets
}

/** Cash collected (paid orders) in the period. */
export const revenueCents = (days, previous = false) =>
  MOCK_ORDERS.filter((order) => inPeriod(order.paidAt, days, previous)).reduce((sum, order) => sum + order.totalCents, 0)

/** Orders placed in the period that still stand: not denied, delivery not failed. */
export const soldIn = (days) =>
  MOCK_ORDERS.filter(
    (order) => inPeriod(order.placedAt, days) && order.status !== 'denied' && order.status !== 'delivery_failed',
  )

/** Units and revenue per product across `orders`, best sellers first. */
export function topProducts(orders) {
  const totals = new Map()
  for (const order of orders) {
    for (const line of order.lines) {
      const entry = totals.get(line.productId) ?? { ...line, sold: 0, revenueCents: 0 }
      entry.sold += line.quantity
      entry.revenueCents += line.lineCents
      totals.set(line.productId, entry)
    }
  }
  return [...totals.values()].sort((a, b) => b.sold - a.sold || b.revenueCents - a.revenueCents)
}

// Notifications and transactions ------------------------------------------------------

/** New-order notifications: orders from the last three days; unread while unconfirmed. */
seedNotifications(
  MOCK_ORDERS.filter((order) => NOW - Date.parse(order.placedAt) < 3 * DAY).map((order) => {
    const count = itemCount(order)
    return {
      id: `order-${order.number}`,
      icon: 'orders',
      title: `New order ${formatOrderNumber(order.number)}`,
      detail: `${shortName(order.contact.name)} · ${count} ${count === 1 ? 'item' : 'items'} · ${formatPrice(order.totalCents)}`,
      at: order.placedAt,
      unread: order.status === 'reserved',
      to: `/admin/orders?order=${order.number}`,
    }
  }),
)

/**
 * Cash on Delivery money per order, once the order is accepted: collected
 * (paid), pending collection (confirmed or out for delivery), or not
 * collected (delivery failed). Denied and unconfirmed orders never owed money.
 */
const MONEY_STATE = { paid: 'collected', confirmed: 'pending', out_for_delivery: 'pending', delivery_failed: 'not_collected' }

export const TRANSACTIONS = MOCK_ORDERS.filter((order) => MONEY_STATE[order.status])
  .map((order) => ({ order, at: order.paidAt ?? order.placedAt }))
  .sort((a, b) => a.at.localeCompare(b.at))
  .map(({ order, at }, index) => ({
    id: `TR-${String(index + 1).padStart(4, '0')}`,
    orderNumber: order.number,
    method: order.paymentMethod,
    amountCents: order.totalCents,
    status: MONEY_STATE[order.status],
    at,
  }))
  .reverse()

// Catalogue views: functions of the live catalogue ----------------------------------------

const indexes = new WeakMap()
/** The category index for this tree, built once per catalogue state. */
export function categoryIndexOf(categories) {
  if (!indexes.has(categories)) indexes.set(categories, indexCategories(categories))
  return indexes.get(categories)
}

/** "Bags › Shoulder Bags". */
export const categoryPath = (categories, slug) => categoryIndexOf(categories).get(slug)?.names.join(' › ') ?? ''

/** Products in a category or any of its descendants. */
export function categoryProductCount({ products, categories }, slug) {
  const entry = categoryIndexOf(categories).get(slug)
  return entry ? products.filter((product) => entry.slugs.has(product.category)).length : 0
}

export const brandProductCount = (products, slug) => products.filter((product) => product.brandSlug === slug).length

export const totalStock = (product) => product.variants.reduce((sum, variant) => sum + variant.stock, 0)

/** A product's state in Admin: a draft or archived (both hidden), else sold out, running low, or on sale. */
export function productStatus(product) {
  const lifecycle = productLifecycle(product)
  if (lifecycle !== 'active') return lifecycle
  return totalStock(product) === 0 ? 'out_of_stock' : product.isLowStock ? 'low_stock' : 'active'
}

/** Low stock only below a saved threshold (null = none saved: in stock or out, never low). */
export const stockStatus = (stock, threshold) =>
  stock === 0 ? 'out_of_stock' : threshold != null && stock <= threshold ? 'low_stock' : 'in_stock'

/** One row per variant (each variant is one SKU), with its own low-stock threshold, if saved. */
export const inventoryRows = (products) =>
  products.flatMap((product) =>
    product.variants.map((variant) => {
      const threshold = variant.lowStockThreshold ?? null
      return {
        id: `${product.id}::${variant.id}`,
        product,
        variant,
        sku: variantSku(product, variant),
        options: Object.values(variant.options).join(' / ') || 'One option',
        stock: variant.stock,
        threshold,
        status: stockStatus(variant.stock, threshold),
      }
    }),
  )

// Stock history ----------------------------------------------------------------------------

// Sample movements before this session, oldest first: [reason, change, days ago].
// `s` is the variant's stock when the mock loaded; each pattern ends there.
const SAMPLE_HISTORY = [
  (s) => [['restock', s + 2, 26], ['sale-correction', -1, 15], ['damaged', -1, 5]],
  (s) => [['restock', s + 1, 22], ['returned', 1, 12], ['manual', -2, 3]],
  (s) => [['restock', s + 3, 19], ['damaged', -1, 10], ['sale-correction', -2, 4]],
  (s) => [['restock', s + 1, 24], ['manual', -1, 8]],
]
const SEED_STOCK = new Map(
  MOCK_PRODUCTS.flatMap((product) => product.variants.map((variant) => [`${product.id}::${variant.id}`, variant.stock])),
)

/**
 * A variant's stock movements, newest first: this session's (adjustments,
 * editor saves) above sample entries for the seed catalogue. Mock only: the
 * audit log comes with the backend.
 */
export function stockHistory(stockLog, row) {
  const session = stockLog
    .filter((entry) => entry.productId === row.product.id && entry.variantId === row.variant.id)
    .map((entry) => ({ ...entry, session: true }))
  const seed = SEED_STOCK.get(row.id)
  let sample = []
  if (seed !== undefined) {
    const hash = [...row.id].reduce((sum, char) => sum + char.charCodeAt(0), 0)
    let stock = 0
    sample = SAMPLE_HISTORY[hash % SAMPLE_HISTORY.length](seed).map(([reason, change, days]) => {
      const from = stock
      stock += change
      return { at: new Date(today.getTime() - days * DAY + 10 * 3600000).toISOString(), reason, change, from, to: stock }
    })
  }
  return [...sample, ...session].reverse()
}
