import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { jsonBody } from '../middleware/security.js'
import {
  validateCheckout,
  validateNotificationRead,
  validateOrderAction,
  validateOrderId,
  validateOrderList,
  validateRevenue,
  validateSpamCancel,
  validateTrackOrder,
  validateTransactionList,
} from '../validation/orders.js'
import { SECURITY_EVENTS } from '../security/events.js'
import { HttpError } from '../utils/http-error.js'
import { limitKey } from '../utils/ip.js'

const handle = (work) => async (req, res, next) => { try { await work(req, res) } catch (error) { next(error) } }

/**
 * Checkout attempt limits (security sweep B5.1, D01): per client (an IPv4 address or IPv6 /64, generous enough for
 * shared mobile addresses) and in total. Every attempt counts, including ones refused later as 409 or 422, and the
 * check runs before the body is even validated, so a refused attempt costs no database work and takes no lock.
 */
export function createPublicOrdersRouter({ service, trackRateLimiter, checkoutRateLimiter, checkoutGlobalRateLimiter, securityEvents }) {
  const router = Router(ROUTER_OPTIONS)
  async function limitCheckout(req, res, next) {
    const clientKey = `checkout:${limitKey(req.ip ?? req.socket.remoteAddress)}`
    const clientRetry = checkoutRateLimiter?.consume(clientKey) ?? 0
    const globalRetry = clientRetry ? 0 : checkoutGlobalRateLimiter?.consume('checkout:global') ?? 0
    if (!clientRetry && !globalRetry) return next()
    const [limiter, key] = clientRetry ? [checkoutRateLimiter, clientKey] : [checkoutGlobalRateLimiter, 'checkout:global']
    // Every refusal counts toward the checkout alert (in memory); the event log keeps one row per client per window.
    await securityEvents?.tally('checkout_limits')
    if (limiter.reportable(key)) await securityEvents?.record({ event: SECURITY_EVENTS.checkoutRateLimited, outcome: 'refused', req })
    res.setHeader('Retry-After', String(clientRetry || globalRetry))
    next(new HttpError(429, 'checkout_rate_limited', 'Too many checkout attempts. Please wait a few minutes and try again.'))
  }
  router.post('/orders', limitCheckout, jsonBody(), handle(async (req, res) => {
    res.status(201).json({ order: await service.checkout(validateCheckout(req.body), { req }) })
  }))
  router.use(jsonBody())
  router.post('/track-order', handle(async (req, res) => {
    const retryAfter = trackRateLimiter?.consume(req.ip ?? 'unknown') ?? 0
    if (retryAfter) {
      res.setHeader('Retry-After', String(retryAfter))
      throw new HttpError(429, 'rate_limited', 'Too many tracking attempts. Please try again later.')
    }
    res.json({ order: await service.track(validateTrackOrder(req.body)) })
  }))
  return router
}

export function createAdminOrdersRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/', handle(async (req, res) => res.json(await service.list(validateOrderList(req.query)))))
  router.get('/:id/emails', handle(async (req, res) => res.json({ emails: await service.emails(validateOrderId(req.params.id)) })))
  router.get('/:id', handle(async (req, res) => res.json({ order: await service.get(validateOrderId(req.params.id)) })))
  // Bulk cancel as spam (D10): all or nothing, no customer email, audited per Order.
  router.post('/cancel-spam', handle(async (req, res) => res.json(await service.cancelSpam(validateSpamCancel(req.body).orderIds, req.admin.id, { req }))))
  // COD only (D24): refused with 409 for any Order; kept so an old client gets a clear answer rather than a 404.
  router.post('/:id/mark-whish-paid', handle(async (req) => {
    validateOrderId(req.params.id)
    await service.markWhishPaid()
  }))
  router.post('/:id/:action', handle(async (req, res) => {
    const id = validateOrderId(req.params.id)
    const action = validateOrderAction(req.params.action)
    let order
    if (action === 'out-for-delivery') order = await service.dispatch(id, req.admin.id)
    else if (action === 'delivery-failed') order = await service.deliveryFailed(id, req.admin.id)
    else order = await service.transition(id, action, req.admin.id, { req })
    res.json({ order })
  }))
  return router
}

export function createFinanceRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/transactions', handle(async (req, res) => res.json(await service.transactions(validateTransactionList(req.query)))))
  router.get('/revenue', handle(async (req, res) => res.json(await service.revenue(validateRevenue(req.query)))))
  return router
}

export function createNotificationsRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/', handle(async (_req, res) => res.json(await service.notifications())))
  router.patch('/read-all', handle(async (_req, res) => { await service.markAllNotificationsRead(); res.status(204).end() }))
  router.patch('/:id', handle(async (req, res) => {
    await service.setNotificationRead(validateOrderId(req.params.id), validateNotificationRead(req.body))
    res.status(204).end()
  }))
  router.delete('/:id', handle(async (req, res) => {
    await service.deleteNotification(validateOrderId(req.params.id))
    res.status(204).end()
  }))
  return router
}
