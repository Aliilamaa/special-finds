// TEMPORARY Admin mock data (Phase 3, frontend only). Replaced by the order,
// payment and catalogue APIs later.
//
// Orders (and the notifications, transactions and revenue built from them)
// have no storefront equivalent, so they are generated here: deterministic
// (a seeded random), dated relative to today, and made only of real catalogue
// variants at their catalogue prices, snapshotted with checkout's own helpers.
// Each order has an Admin number (#001, in the order they were placed) beside
// the customer's tracking ID (SF-XXXXXX), which shoppers keep using. Orders
// live in a session store, so Admin's status changes reach every reader (a
// reload restores the mock). The catalogue views below take the live
// catalogue (mock-store.js), never a copy.
import { useSyncExternalStore } from 'react'
import { resolveLines } from '../cart/cart.js'
import { CASH_ON_DELIVERY, orderLineFrom, orderTotals } from '../orders/orders.js'
import { indexCategories } from '../utils/catalog.js'
import { formatPrice } from '../utils/money.js'
import { createStore, productLifecycle, seedNotifications, showToast, variantSku } from './mock-store.js'
import { MOCK_PRODUCTS } from './mock-storefront.js'

/** The one Admin account (identity only; no auth yet). */
export const ADMIN = { name: 'Khadija Eldor', role: 'Admin' }

/** Order statuses in their lifecycle order; words and tones live in admin-helpers.js (STATUS). */
export const ORDER_STATUSES = ['reserved', 'confirmed', 'out_for_delivery', 'delivery_failed', 'cancelled']

/**
 * Payment is apart from the order's status. Each order carries:
 * `paymentStatus` 'unpaid' | 'paid'; `paymentMethod`, Cash on Delivery
 * (checkout's, the default) or Whish (a transfer Admin records, never offered
 * at checkout or shown to shoppers); `whishPublicId` (Whish only); `paidAt`,
 * when its money entered revenue; `reversedAt`, when a failed COD delivery
 * gave it back (the order is unpaid again).
 */
export const WHISH = { id: 'whish', label: 'Whish' }

/** Payment methods by id. */
export const PAYMENT_METHODS = { [CASH_ON_DELIVERY.id]: CASH_ON_DELIVERY.label, [WHISH.id]: WHISH.label }

const SHORT_METHOD = { [CASH_ON_DELIVERY.id]: 'COD', [WHISH.id]: 'Whish' }

/** "Unpaid", "Paid · COD" or "Paid · Whish": an order's payment in Admin's words. */
export const paymentLabel = (order) => (order.paymentStatus === 'paid' ? `Paid · ${SHORT_METHOD[order.paymentMethod]}` : 'Unpaid')

/**
 * What Admin can do with an order next, the move forward first. Pending
 * confirmation: confirm or cancel. Confirmed: out for delivery, or, while
 * unpaid, record a Whish payment ('whish'). Out for delivery: Delivery
 * failed. Cancelled and Delivery failed end it.
 */
export function orderActions(order) {
  if (order.status === 'reserved') return ['confirmed', 'cancelled']
  if (order.status === 'confirmed') return order.paymentStatus === 'paid' ? ['out_for_delivery'] : ['out_for_delivery', 'whish']
  if (order.status === 'out_for_delivery') return ['delivery_failed']
  return []
}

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

/** Newer orders are still waiting on Admin; older ones went out for delivery (paid), a few failed or were cancelled. */
function statusFor(ageDays) {
  const roll = random()
  if (ageDays < 2) return roll < 0.6 ? 'reserved' : 'confirmed'
  if (ageDays < 4) {
    if (roll < 0.15) return 'reserved'
    if (roll < 0.5) return 'confirmed'
    return roll < 0.9 ? 'out_for_delivery' : 'cancelled'
  }
  if (ageDays < 6) return roll < 0.88 ? 'out_for_delivery' : 'delivery_failed'
  return roll < 0.86 ? 'out_for_delivery' : roll < 0.93 ? 'delivery_failed' : 'cancelled'
}

/** `hours` after `from`, or halfway to now when now comes sooner: every step stays in the past. */
const after = (from, hours) => Math.min(from + hours * 36e5, from + (NOW - from) / 2)
const iso = (time) => (time ? new Date(time).toISOString() : null)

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
      // When each step happened: confirmed within hours, out the next day or so, a failure hours later.
      const confirmed = ['confirmed', 'out_for_delivery', 'delivery_failed'].includes(status) ? after(placed, 1 + random() * 5) : null
      const dispatched = ['out_for_delivery', 'delivery_failed'].includes(status) ? after(confirmed, 12 + random() * 30) : null
      orders.push({
        reference,
        placedAt: new Date(placed).toISOString(),
        status,
        paymentMethod: CASH_ON_DELIVERY.id,
        confirmedAt: iso(confirmed),
        dispatchedAt: iso(dispatched),
        failedAt: iso(status === 'delivery_failed' && after(dispatched, 6)),
        cancelledAt: iso(status === 'cancelled' && after(placed, 3)),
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
  // Newest first. Payments, so every case shows: COD paid as the order went out (reversed if that
  // delivery failed); the newest confirmed order, the newest failed delivery and every fourth order out
  // for delivery were paid via Whish instead.
  const newest = orders.reverse()
  const whish = new Set([
    newest.find((order) => order.status === 'confirmed'),
    newest.find((order) => order.status === 'delivery_failed'),
    ...newest.filter((order) => order.status === 'out_for_delivery' && order.number % 4 === 0),
  ])
  return newest.map((order) => withPayment(order, whish.has(order)))
}

/** A seeded order's payment (`whish`: paid by a Whish transfer after it was confirmed). */
function withPayment(order, whish) {
  if (whish) {
    const confirmed = Date.parse(order.confirmedAt)
    const paid = order.dispatchedAt ? (confirmed + Date.parse(order.dispatchedAt)) / 2 : after(confirmed, 2)
    // A mock Public ID, unique per order (never a real one).
    const publicId = String(10000000 + ((order.number * 7919) % 90000000))
    return { ...order, paymentStatus: 'paid', paymentMethod: WHISH.id, whishPublicId: publicId, paidAt: iso(paid) }
  }
  if (!order.dispatchedAt) return { ...order, paymentStatus: 'unpaid' }
  const failed = order.status === 'delivery_failed'
  return { ...order, paymentStatus: failed ? 'unpaid' : 'paid', paidAt: order.dispatchedAt, reversedAt: failed ? order.failedAt : null }
}

/** Newest first. Sixty days, so every 30-day figure has a previous period. */
const orders = createStore(mockOrders(60))

/** Every order, newest first; a status change re-renders every reader. */
export const useOrders = () => useSyncExternalStore(orders.subscribe, orders.get)

/** "#001": the Admin's number for an order (shoppers see its SF- tracking ID). */
export const formatOrderNumber = (number) => `#${String(number).padStart(3, '0')}`

export const orderByNumber = (list, number) => list.find((order) => order.number === Number(number)) ?? null

const STAMPS = { confirmed: 'confirmedAt', out_for_delivery: 'dispatchedAt', delivery_failed: 'failedAt', cancelled: 'cancelledAt' }

function updateOrder(order, changes) {
  orders.set((list) => list.map((item) => (item === order ? { ...item, ...changes } : item)))
}

/**
 * Moves an order to `status` when orderActions allows it (anything else is
 * refused) and notes when. Out for delivery while unpaid is the COD path: it
 * is paid by COD at that moment and enters revenue. Delivery failed gives a
 * COD payment back (the order is unpaid again, out of revenue); a Whish
 * payment stays paid and counted: Special Finds does not refund it.
 */
export function moveOrder(number, status) {
  const order = orderByNumber(orders.get(), number)
  if (!order || status === 'whish' || !orderActions(order).includes(status)) return
  const at = new Date().toISOString()
  const cod = order.paymentMethod !== WHISH.id
  const changes = { status, [STAMPS[status]]: at }
  let note = ''
  if (status === 'out_for_delivery' && order.paymentStatus !== 'paid') {
    Object.assign(changes, { paymentStatus: 'paid', paymentMethod: CASH_ON_DELIVERY.id, paidAt: at })
    note = ' and paid by COD'
  }
  if (status === 'delivery_failed') {
    if (cod) Object.assign(changes, { paymentStatus: 'unpaid', reversedAt: at })
    note = cod ? ': its COD payment was reversed' : ': its Whish payment stays recorded'
  }
  updateOrder(order, changes)
  const done = { confirmed: 'confirmed', cancelled: 'cancelled', out_for_delivery: 'is out for delivery', delivery_failed: 'marked Delivery failed' }
  showToast(`Order ${formatOrderNumber(order.number)} ${done[status]}${note}.`)
}

/** Why a Whish Public ID can't be recorded ('' when it can): it is required, and once per session. */
export function whishIdProblem(list, value) {
  const id = value.trim()
  if (!id) return 'Enter the Whish Public ID.'
  const used = list.find((order) => order.whishPublicId === id)
  return used ? `This Public ID is already recorded on order ${formatOrderNumber(used.number)}.` : ''
}

/**
 * Mark as paid via Whish: a confirmed, unpaid order is paid by Whish (its
 * Public ID kept as entered, trimmed) and enters revenue now. It stays
 * Confirmed; going out for delivery later adds nothing more.
 */
export function recordWhishPayment(number, value) {
  const order = orderByNumber(orders.get(), number)
  if (!order || !orderActions(order).includes('whish') || whishIdProblem(orders.get(), value)) return false
  updateOrder(order, { paymentStatus: 'paid', paymentMethod: WHISH.id, whishPublicId: value.trim(), paidAt: new Date().toISOString() })
  showToast('Whish payment recorded.')
  return true
}

/** "Sarah Haddad" -> "Sarah H." for lists; the full name shows in details. */
export function shortName(name) {
  const [first, last] = name.split(' ')
  return last ? `${first} ${last[0]}.` : first
}

export const itemCount = (order) => order.lines.reduce((sum, line) => sum + line.quantity, 0)

/** In progress: confirmed, not out for delivery yet. */
export const inProgress = (order) => order.status === 'confirmed'

/**
 * Reserved: units of one variant (an Inventory row id, "productId::variantId",
 * as order lines are keyed) in orders that have not gone out for delivery:
 * pending confirmation or confirmed. Informational: the mock never takes
 * them off the stock on hand.
 */
export const reservedUnits = (list, rowId) =>
  list
    .filter((order) => order.status === 'reserved' || order.status === 'confirmed')
    .flatMap((order) => order.lines)
    .filter((line) => line.id === rowId)
    .reduce((sum, line) => sum + line.quantity, 0)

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

// Money -------------------------------------------------------------------------------
// Revenue is every paid order, counted from the moment it was paid (`paidAt`).
// COD: paid as the order goes out for delivery (the delivery company pays the
// shop then); if that delivery fails the shop pays it back, so it leaves
// revenue (reversed). Whish: paid when Admin records the transfer, and kept
// through Out for delivery and even Delivery failed (no refunds). Unpaid and
// cancelled orders never count.

export const isPaid = (order) => order.paymentStatus === 'paid'
export const isReversed = (order) => Boolean(order.reversedAt)
export const totalOf = (list) => list.reduce((sum, order) => sum + order.totalCents, 0)

/** Paid orders whose money arrived in the period. */
export const paidIn = (list, days, previous = false) =>
  list.filter((order) => isPaid(order) && inPeriod(order.paidAt, days, previous))

/** Revenue: what paid orders brought in during the period, reversed COD payments already taken out. */
export const revenueCents = (list, days, previous = false) => totalOf(paidIn(list, days, previous))

/** COD payments reversed in the period (failed deliveries): out of revenue. */
export const reversedIn = (list, days) => list.filter((order) => isReversed(order) && inPeriod(order.reversedAt, days))

/** Revenue per day, by the day each paid order was paid. */
export const revenueSeries = (list, days) =>
  dailySeries(days, list, (order) => isPaid(order) && order.paidAt, (order) => order.totalCents)

/** Orders placed in the period that still stand: not cancelled, delivery not failed. */
export const soldIn = (list, days) =>
  list.filter((order) => inPeriod(order.placedAt, days) && order.status !== 'cancelled' && order.status !== 'delivery_failed')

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
  orders.get().filter((order) => NOW - Date.parse(order.placedAt) < 3 * DAY).map((order) => {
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
 * One transaction per payment, newest first, its state read from the order:
 * Paid (dated when paid: COD as it went out for delivery, Whish when
 * recorded) or Reversed (a failed COD delivery, dated then). A Whish order
 * going out later is the same payment, never a second one. Numbered in the
 * order the money arrived, so a new one never renumbers the others.
 */
export const transactionsOf = (list) =>
  list
    .filter((order) => order.paidAt)
    .sort((a, b) => a.paidAt.localeCompare(b.paidAt))
    .map((order, index) => ({
      id: `TR-${String(index + 1).padStart(4, '0')}`,
      orderNumber: order.number,
      method: order.paymentMethod,
      amountCents: order.totalCents,
      status: isReversed(order) ? 'reversed' : 'paid',
      at: order.reversedAt ?? order.paidAt,
    }))
    .sort((a, b) => b.at.localeCompare(a.at))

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
