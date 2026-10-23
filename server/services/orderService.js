import { randomBytes } from 'node:crypto'
import { ORDERS_PER_CONTACT_PER_DAY } from '../../shared/limits.js'
import { withTransaction } from '../db/pool.js'
import { variantPrice } from '../domain/product.js'
import { enqueueCancellationEmail, enqueueOrderEmails, findOrderEmailStates } from '../repositories/emailOutboxRepository.js'
import {
  changeVariantStock,
  deleteNotification,
  findNotifications,
  findOrderByCheckoutKey,
  findOrderById,
  findOrderHistory,
  findOrderItems,
  findOrders,
  findPayment,
  findStoreDeliverySettings,
  findTrackedOrder,
  findTransactions,
  insertOrder,
  insertOrderItem,
  insertOrderMovement,
  insertOrderNotification,
  insertPayment,
  insertStatusHistory,
  lockAndCountContactOrders,
  lockCheckoutVariants,
  lockOrderVariants,
  lockProducts,
  markAllNotificationsRead,
  overviewFacts,
  revenueFacts,
  setCheckoutPaused,
  setNotificationRead,
  updateOrderPayment,
  updateOrderStatus,
} from '../repositories/orderRepository.js'
import { insertSecurityEvent, SECURITY_EVENTS } from '../security/events.js'
import { HttpError } from '../utils/http-error.js'

const TRACKING_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const transition = () => new HttpError(409, 'order_transition_invalid', 'This Order action is no longer available.')
const notFound = () => new HttpError(404, 'order_not_found', 'Order not found.')
const trackedNotFound = () => new HttpError(404, 'order_not_found', 'We could not find an Order matching those details.')
const number = (value) => Number(value)
const iso = (value) => value?.toISOString?.() ?? value ?? null
function trackingId() {
  const bytes = randomBytes(6)
  return `SF-${[...bytes].map((byte) => TRACKING_CHARS[byte % TRACKING_CHARS.length]).join('')}`
}

// COD only at launch (owner decision D24, 2026-10-22): Whish payments are no longer recorded; existing Whish rows stay
// readable. Cancel as spam sends the customer nothing (D10).
const allowedActions = (order) => {
  if (order.status === 'pending_confirmation') return ['confirm', 'cancel', 'cancel_spam']
  if (order.status === 'confirmed') return ['out_for_delivery']
  if (order.status === 'out_for_delivery') return ['delivery_failed']
  return []
}

function lineDto(row, baseUrl) {
  const regular = row.unit_price_cents
  const current = row.sale_price_cents ?? regular
  return {
    // A deleted Product leaves only the snapshot: its live ids are null.
    id: String(row.id), productId: row.product_id == null ? null : String(row.product_id), variantId: row.variant_id == null ? null : String(row.variant_id),
    name: row.product_name, sku: row.sku, options: row.options,
    image: row.image_url || row.image_key ? { src: row.image_url ?? `${baseUrl}/${row.image_key}`, alt: row.image_alt ?? '' } : null,
    quantity: row.quantity, priceCents: regular, salePriceCents: row.sale_price_cents,
    unitCents: current, lineCents: row.line_total_cents,
  }
}

function orderBase(row) {
  return {
    id: String(row.id), number: row.number, reference: row.tracking_id, status: row.status,
    placedAt: iso(row.placed_at),
    contact: { name: row.customer_name, email: row.customer_email, phone: row.customer_phone },
    delivery: {
      zone: row.delivery_zone, area: row.delivery_area, address: row.delivery_address,
      building: row.delivery_building ?? '', notes: row.delivery_notes ?? '',
    },
    subtotalCents: row.subtotal_cents, deliveryFeeCents: row.delivery_fee_cents, totalCents: row.total_cents,
  }
}

function orderSummaryDto(row) {
  return {
    ...orderBase(row), paymentStatus: row.payment_status, paymentMethod: row.payment_method,
    paidAt: iso(row.paid_at), reversedAt: iso(row.reversed_at), itemCount: Number(row.item_count ?? 0),
  }
}

async function aggregate(db, row, baseUrl, { publicOnly = false, confirmation = false, tracking = false } = {}) {
  const [items, history] = await Promise.all([findOrderItems(db, row.id), publicOnly ? null : findOrderHistory(db, row.id)])
  const dto = { ...orderBase(row), lines: items.map((item) => lineDto(item, baseUrl)) }
  if (!publicOnly) {
    Object.assign(dto, {
      paymentStatus: row.payment_status, paymentMethod: row.payment_method,
      whishPublicId: row.whish_public_id ?? null, paidAt: iso(row.paid_at), reversedAt: iso(row.reversed_at),
      allowedActions: allowedActions(row),
      history: history.map((item) => ({
        id: String(item.id), fromStatus: item.from_status, toStatus: item.to_status,
        at: iso(item.created_at), by: item.admin_name ?? null,
      })),
    })
  } else {
    delete dto.id
    delete dto.number
    dto.lines = dto.lines.map((line, index) => {
      const { id: _id, productId: _productId, variantId: _variantId, sku: _sku, ...safe } = line
      return { id: `line-${index + 1}`, ...safe }
    })
    if (tracking) {
      dto.contact = { firstName: row.customer_name.split(/\s+/)[0], phoneEnding: row.customer_phone.slice(-3) }
      dto.delivery = { zone: row.delivery_zone, area: row.delivery_area }
    } else if (confirmation) {
      dto.paymentMethod = 'cod'
    }
  }
  return dto
}

function quoteLine(row, requested, baseUrl) {
  const price = variantPrice(row, row, row.adjustment_cents)
  const valid = row.product_status === 'active' && row.is_active
    && row.product_name && price.regularCents > 0
    && row.option_count === row.valid_value_count && row.valid_value_count === row.mapped_value_count
    && ((row.option_count === 0 && row.combination_key === '' && row.variant_sku == null && row.product_sku)
      || (row.option_count > 0 && row.combination_key !== '' && row.variant_sku))
  if (!valid || String(row.product_id) !== requested.productId) {
    throw new HttpError(409, 'item_unavailable', 'A cart item is no longer available. Please review your cart.')
  }
  if (Number(row.available) < requested.quantity) {
    throw new HttpError(409, 'stock_changed', 'A cart quantity is no longer available. Please review your cart.', {
      details: { productId: requested.productId, variantId: requested.variantId, availableQuantity: Number(row.available) },
    })
  }
  if (price.regularCents !== requested.expectedRegularCents || price.currentCents !== requested.expectedUnitCents) {
    throw new HttpError(409, 'quote_changed', 'Prices or delivery details changed. Please review your Order.')
  }
  return {
    productId: requested.productId, variantId: requested.variantId, quantity: requested.quantity,
    productName: row.product_name, sku: row.option_count ? row.variant_sku : row.product_sku,
    options: row.options, imageFileId: row.image_file_id, imageAlt: row.image_alt,
    imageUrl: row.image_key ? `${baseUrl.replace(/\/$/, '')}/${row.image_key}` : null,
    regularCents: price.regularCents, saleCents: price.saleCents,
    currentCents: price.currentCents, lineCents: price.currentCents * requested.quantity,
  }
}

function deliveryFee(settings, zone) {
  if (settings.free_delivery) return 0
  return zone === 'inside_beirut' ? settings.delivery_fee_inside_cents : settings.delivery_fee_outside_cents
}

function sameCheckout(existing, values, items) {
  const sameOrder = existing.customer_name === values.customer.name
    && existing.customer_email === values.customer.email
    && existing.customer_phone === values.customer.phone
    && existing.delivery_zone === values.delivery.zone
    && existing.delivery_area === values.delivery.area
    && existing.delivery_address === values.delivery.address
    && (existing.delivery_building ?? null) === values.delivery.building
    && (existing.delivery_notes ?? null) === values.delivery.notes
    && existing.subtotal_cents === values.expected.subtotalCents
    && existing.delivery_fee_cents === values.expected.deliveryFeeCents
    && existing.total_cents === values.expected.totalCents
  return sameOrder && items.length === values.lines.length && items.every((item, index) => {
    const line = values.lines[index]
    return String(item.product_id) === line.productId && String(item.variant_id) === line.variantId
      && item.quantity === line.quantity && item.unit_price_cents === line.expectedRegularCents
      && (item.sale_price_cents ?? item.unit_price_cents) === line.expectedUnitCents
  })
}

async function existingConfirmation(db, checkoutKey, values, baseUrl) {
  const existing = await findOrderByCheckoutKey(db, checkoutKey)
  if (!existing) return null
  const items = await findOrderItems(db, existing.id)
  if (!sameCheckout(existing, values, items)) throw new HttpError(409, 'checkout_already_processed', 'This checkout was already processed.')
  return aggregate(db, existing, baseUrl, { publicOnly: true, confirmation: true })
}

function translate(error) {
  if (error instanceof HttpError) return error
  if (error?.code === '23505' && error?.constraint === 'payment_transactions_whish_public_id_key') {
    return new HttpError(409, 'whish_public_id_used', 'This Whish Public ID is already recorded.')
  }
  return error
}

const paused = () => new HttpError(503, 'checkout_paused', 'Checkout is paused right now. Please try again later.')
const contactLimit = () => new HttpError(429, 'order_limit_reached', 'This email or phone number has reached today’s order limit. Please contact Special Finds to order more.')

// Post-commit and best-effort: an email wake or realtime invalidation never fails or delays the action.
const fire = (hook) => { try { Promise.resolve(hook?.()).catch(() => {}) } catch { /* ignored */ } }

/**
 * `securityEvents` (createSecurityEvents) records what happens after a rollback (a refused checkout) or after commit
 * (customer emails held by the budget); audits that belong to a change commit with it.
 */
export function createOrderService({ db, baseUrl = '/media', onEmailsEnqueued, onOrderCreated, securityEvents, ordersPerContactPerDay = ORDERS_PER_CONTACT_PER_DAY }) {
  const record = (entry) => securityEvents?.record(entry)
  return Object.freeze({
    async checkout(values, { req } = {}) {
      try {
        const result = await withTransaction(db, async (client) => {
          const replay = await existingConfirmation(client, values.checkoutKey, values, baseUrl)
          if (replay) return { confirmation: replay, created: false }
          // Kill switch and per-contact caps (B5.1): before any row lock, so a refused attempt blocks nobody.
          const settings = await findStoreDeliverySettings(client)
          if (settings.checkout_paused) throw paused()
          const contact = await lockAndCountContactOrders(client, values.customer)
          // An identical retry may have committed this very Order while this one waited on the contact lock: it is a
          // replay (same payload binding), not a new Order, so it must not meet the cap.
          const afterContactWait = await existingConfirmation(client, values.checkoutKey, values, baseUrl)
          if (afterContactWait) return { confirmation: afterContactWait, created: false }
          if (contact.by_email >= ordersPerContactPerDay || contact.by_phone >= ordersPerContactPerDay) throw contactLimit()

          const productIds = [...new Set(values.lines.map(({ productId }) => productId))].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1)
          const variantIds = [...new Set(values.lines.map(({ variantId }) => variantId))].sort((a, b) => BigInt(a) < BigInt(b) ? -1 : 1)
          await lockProducts(client, productIds)
          const rows = await lockCheckoutVariants(client, variantIds)

          // A simultaneous retry of the same checkout waits on these same locks.
          const afterWait = await existingConfirmation(client, values.checkoutKey, values, baseUrl)
          if (afterWait) return { confirmation: afterWait, created: false }
          if (rows.length !== variantIds.length) throw new HttpError(409, 'item_unavailable', 'A cart item is no longer available. Please review your cart.')

          const byId = new Map(rows.map((row) => [String(row.variant_id), row]))
          const lines = values.lines.map((line) => quoteLine(byId.get(line.variantId) ?? {}, line, baseUrl))
          const subtotalCents = lines.reduce((sum, line) => sum + line.lineCents, 0)
          const deliveryFeeCents = deliveryFee(settings, values.delivery.zone)
          if (deliveryFeeCents == null) throw new HttpError(409, 'delivery_unavailable', 'Delivery is not configured for the selected zone.')
          const totalCents = subtotalCents + deliveryFeeCents
          if (subtotalCents !== values.expected.subtotalCents
            || deliveryFeeCents !== values.expected.deliveryFeeCents
            || totalCents !== values.expected.totalCents) {
            throw new HttpError(409, 'quote_changed', 'Prices or delivery details changed. Please review your Order.', {
              details: { subtotalCents, deliveryFeeCents, totalCents },
            })
          }

          let order
          for (let attempt = 0; attempt < 5 && !order; attempt += 1) {
            order = await insertOrder(client, { ...values, subtotalCents, deliveryFeeCents, totalCents }, trackingId())
            if (!order) {
              const duplicate = await existingConfirmation(client, values.checkoutKey, values, baseUrl)
              if (duplicate) return { confirmation: duplicate, created: false }
            }
          }
          if (!order) throw new Error('Unable to allocate a unique Order tracking ID.')
          for (let index = 0; index < lines.length; index += 1) await insertOrderItem(client, order.id, index + 1, lines[index])
          await insertStatusHistory(client, order.id, null, 'pending_confirmation')
          await insertOrderNotification(client, order.id)
          const emails = await enqueueOrderEmails(client, {
            orderId: order.id,
            reference: order.tracking_id,
            customerEmail: order.customer_email,
            adminEmail: settings.order_notification_email,
          })
          return {
            confirmation: await aggregate(client, order, baseUrl, { publicOnly: true, confirmation: true }),
            created: true,
            orderId: order.id,
            emails,
          }
        })
        if (result.created) {
          fire(onEmailsEnqueued)
          fire(onOrderCreated)
          if (result.emails.held) await record({ event: SECURITY_EVENTS.emailBudgetHeld, outcome: 'refused', orderId: result.orderId, req })
        }
        return result.confirmation
      } catch (error) {
        if (error?.code === 'order_limit_reached') await record({ event: SECURITY_EVENTS.orderLimitReached, outcome: 'refused', req })
        throw translate(error)
      }
    },

    async track({ trackingId: id, phone }) {
      const row = await findTrackedOrder(db, id, phone)
      if (!row) throw trackedNotFound()
      return aggregate(db, row, baseUrl, { publicOnly: true, tracking: true })
    },

    async list(filters) {
      const { rows, total, counts } = await findOrders(db, filters)
      return {
        items: rows.map(orderSummaryDto), counts,
        pagination: { page: filters.page, pageSize: filters.pageSize, total, pages: Math.max(1, Math.ceil(total / filters.pageSize)) },
      }
    },

    async get(id) {
      const row = await findOrderById(db, id)
      if (!row) throw notFound()
      return aggregate(db, row, baseUrl)
    },

    async emails(id) {
      const [order, rows] = await Promise.all([findOrderById(db, id), findOrderEmailStates(db, id)])
      if (!order) throw notFound()
      return rows.map((row) => ({
        type: row.message_type,
        recipientEmail: row.recipient_email,
        status: row.status,
        attempts: row.attempt_count,
        sentAt: iso(row.sent_at),
        lastFailure: row.last_error_at
          ? (row.last_error_retryable ? 'Temporary delivery failure' : 'Delivery failed')
          : null,
      }))
    },

    async transition(id, action, adminId, { req } = {}) {
      let emails = { queued: 0, held: 0 }
      try {
        emails = await withTransaction(db, async (client) => {
          const order = await findOrderById(client, id, { lock: true })
          if (!order) throw notFound()
          const target = {
            confirm: ['pending_confirmation', 'confirmed'], cancel: ['pending_confirmation', 'cancelled'], 'cancel-spam': ['pending_confirmation', 'cancelled'],
          }[action]
          if (!target || order.status !== target[0]) throw transition()
          await updateOrderStatus(client, id, target[1])
          await insertStatusHistory(client, id, target[0], target[1], adminId)
          // Cancel as spam: no customer email, an audit row instead (D10).
          if (action === 'cancel-spam') {
            await insertSecurityEvent(client, { event: SECURITY_EVENTS.orderSpamCancelled, outcome: 'success', adminId, orderId: id, req })
            return { queued: 0, held: 0 }
          }
          // The customer's cancellation email commits with the cancellation, to their checkout email snapshot.
          return action === 'cancel'
            ? enqueueCancellationEmail(client, { orderId: id, reference: order.tracking_id, customerEmail: order.customer_email })
            : { queued: 0, held: 0 }
        })
      } catch (error) { throw translate(error) }
      if (emails.queued) fire(onEmailsEnqueued)
      if (emails.held) await record({ event: SECURITY_EVENTS.emailBudgetHeld, outcome: 'refused', orderId: id, req })
      return this.get(id)
    },

    /**
     * Bulk cancel as spam (D10): every given Order must still be Pending, or nothing changes. Locks are taken in id
     * order. No customer email; one audit row per Order.
     */
    async cancelSpam(orderIds, adminId, { req } = {}) {
      const ids = [...orderIds].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1))
      try {
        await withTransaction(db, async (client) => {
          const orders = []
          for (const id of ids) orders.push(await findOrderById(client, id, { lock: true }))
          const blocked = ids.filter((id, index) => orders[index]?.status !== 'pending_confirmation')
          if (blocked.length) {
            throw new HttpError(409, 'orders_not_pending', 'Only Pending orders can be cancelled as spam. Refresh the list and try again.', { details: { orderIds: blocked } })
          }
          for (const id of ids) {
            await updateOrderStatus(client, id, 'cancelled')
            await insertStatusHistory(client, id, 'pending_confirmation', 'cancelled', adminId)
            await insertSecurityEvent(client, { event: SECURITY_EVENTS.orderSpamCancelled, outcome: 'success', adminId, orderId: id, req })
          }
        })
      } catch (error) { throw translate(error) }
      return { cancelled: ids }
    },

    // COD only (D24): the manual Whish recording is refused; nothing is written.
    async markWhishPaid() {
      throw new HttpError(409, 'whish_disabled', 'This store accepts cash on delivery only; Whish payments are not recorded.')
    },

    // The checkout kill switch (B5.1), audited.
    async checkoutStatus() {
      return { paused: Boolean((await findStoreDeliverySettings(db)).checkout_paused) }
    },
    async setCheckoutPaused(paused, adminId, { req } = {}) {
      return withTransaction(db, async (client) => {
        const value = await setCheckoutPaused(client, paused)
        await insertSecurityEvent(client, { event: SECURITY_EVENTS.checkoutPausedChanged, outcome: 'success', adminId, req })
        return { paused: value }
      })
    },

    async dispatch(id, adminId) {
      try {
        await withTransaction(db, async (client) => {
          const order = await findOrderById(client, id, { lock: true })
          if (!order) throw notFound()
          if (order.status !== 'confirmed') throw transition()
          const variants = await lockOrderVariants(client, id)
          if (variants.some((row) => Number(row.stock ?? 0) < Number(row.reserved))) {
            throw new HttpError(409, 'dispatch_stock_shortage', 'Stock must be restored before this Order can go out for delivery.')
          }
          for (const row of variants) {
            const next = Number(row.stock ?? 0) - row.quantity
            await changeVariantStock(client, row.variant_id, next)
            await insertOrderMovement(client, { variantId: row.variant_id, change: -row.quantity, stockAfter: next, reason: 'order_dispatch', orderId: id, adminId })
          }
          if (order.payment_status === 'unpaid') {
            if (order.payment_method !== 'cod') throw transition()
            await insertPayment(client, { orderId: id, kind: 'payment', method: 'cod', amountCents: order.total_cents, adminId })
            await updateOrderPayment(client, id, 'paid', 'cod')
          } else if (order.payment_method !== 'whish' || !await findPayment(client, id)) throw transition()
          await updateOrderStatus(client, id, 'out_for_delivery')
          await insertStatusHistory(client, id, 'confirmed', 'out_for_delivery', adminId)
        })
      } catch (error) { throw translate(error) }
      return this.get(id)
    },

    async deliveryFailed(id, adminId) {
      try {
        await withTransaction(db, async (client) => {
          const order = await findOrderById(client, id, { lock: true })
          if (!order) throw notFound()
          if (order.status !== 'out_for_delivery') throw transition()
          const variants = await lockOrderVariants(client, id)
          for (const row of variants) {
            const next = Number(row.stock ?? 0) + row.quantity
            await changeVariantStock(client, row.variant_id, next)
            await insertOrderMovement(client, { variantId: row.variant_id, change: row.quantity, stockAfter: next, reason: 'delivery_failed_return', orderId: id, adminId })
          }
          if (order.payment_method === 'cod') {
            const payment = await findPayment(client, id)
            if (!payment || await findPayment(client, id, 'reversal')) throw transition()
            await insertPayment(client, { orderId: id, kind: 'reversal', method: 'cod', amountCents: -payment.amount_cents, reversesId: payment.id, adminId })
            await updateOrderPayment(client, id, 'unpaid', 'cod')
          }
          await updateOrderStatus(client, id, 'delivery_failed')
          await insertStatusHistory(client, id, 'out_for_delivery', 'delivery_failed', adminId)
        })
      } catch (error) { throw translate(error) }
      return this.get(id)
    },

    async transactions(filters) {
      const { rows, total, totals } = await findTransactions(db, filters)
      return {
        items: rows.map((row) => ({
          id: String(row.id), reference: `TR-${String(row.id).padStart(4, '0')}`,
          orderId: String(row.order_id), orderNumber: row.order_number,
          status: row.kind === 'payment' ? 'paid' : 'reversed', method: row.method,
          amountCents: row.amount_cents, at: iso(row.occurred_at),
        })),
        totals: { paidCents: number(totals.paid), reversedCents: number(totals.reversed) },
        pagination: { page: filters.page, pageSize: filters.pageSize, total, pages: Math.max(1, Math.ceil(total / filters.pageSize)) },
      }
    },

    async revenue({ days }) {
      const facts = await revenueFacts(db, days)
      const mapTotals = (row) => ({ revenueCents: number(row.revenue), paidOrders: row.paid_orders, reversedCents: number(row.reversed) })
      const current = mapTotals(facts.current)
      return {
        days, current: { ...current, averageOrderCents: current.paidOrders ? Math.round(current.revenueCents / current.paidOrders) : 0 },
        previous: mapTotals(facts.previous),
        series: facts.series.map((row) => {
          const date = row.day instanceof Date ? row.day.toISOString().slice(0, 10) : String(row.day)
          return { key: date, date, value: number(row.value) }
        }),
        payments: {
          codCents: number(facts.payments.cod), whishCents: number(facts.payments.whish),
          reversedCents: number(facts.payments.reversed), unpaidOrders: facts.payments.unpaid, cancelledOrders: facts.payments.cancelled,
        },
        topProducts: facts.top.map((row) => ({
          productId: row.product_id == null ? null : String(row.product_id), name: row.product_name, sold: row.sold,
          revenueCents: number(row.revenue), image: row.image_key ? { src: `${baseUrl}/${row.image_key}`, alt: row.image_alt ?? '' } : null,
        })),
      }
    },

    async overview() {
      const [orders, revenue] = await Promise.all([overviewFacts(db), this.revenue({ days: 30 })])
      return { orderCounts: { pendingConfirmation: orders.counts.pending, confirmed: orders.counts.confirmed }, recentOrders: orders.recent.map(orderSummaryDto), revenue }
    },

    async notifications() {
      const rows = await findNotifications(db)
      return {
        items: rows.map((row) => ({
          id: String(row.id), orderId: String(row.order_id), unread: row.read_at == null,
          icon: 'orders',
          title: `New order #${String(row.number).padStart(3, '0')}`,
          detail: `${row.customer_name} · ${row.item_count} ${row.item_count === 1 ? 'item' : 'items'} · $${(row.total_cents / 100).toFixed(2)}`,
          at: iso(row.created_at), to: `/admin/orders?order=${row.order_id}`,
        })),
        unreadCount: rows.filter((row) => row.read_at == null).length,
      }
    },

    async setNotificationRead(id, read) {
      if (!await setNotificationRead(db, id, read)) throw new HttpError(404, 'notification_not_found', 'Notification not found.')
    },
    async deleteNotification(id) {
      if (!await deleteNotification(db, id)) throw new HttpError(404, 'notification_not_found', 'Notification not found.')
    },
    async markAllNotificationsRead() { await markAllNotificationsRead(db) },
  })
}
