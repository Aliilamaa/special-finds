import { Router } from 'express'
import { jsonBody } from '../middleware/security.js'
import {
  validateCheckout,
  validateNotificationRead,
  validateOrderAction,
  validateOrderId,
  validateOrderList,
  validateRevenue,
  validateTrackOrder,
  validateTransactionList,
  validateWhishPayment,
} from '../validation/orders.js'
import { HttpError } from '../utils/http-error.js'

const handle = (work) => async (req, res, next) => { try { await work(req, res) } catch (error) { next(error) } }

export function createPublicOrdersRouter({ service, trackRateLimiter }) {
  const router = Router()
  router.use(jsonBody())
  router.post('/orders', handle(async (req, res) => {
    res.status(201).json({ order: await service.checkout(validateCheckout(req.body)) })
  }))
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
  const router = Router()
  router.get('/', handle(async (req, res) => res.json(await service.list(validateOrderList(req.query)))))
  router.get('/:id/emails', handle(async (req, res) => res.json({ emails: await service.emails(validateOrderId(req.params.id)) })))
  router.get('/:id', handle(async (req, res) => res.json({ order: await service.get(validateOrderId(req.params.id)) })))
  router.post('/:id/mark-whish-paid', handle(async (req, res) => {
    const order = await service.markWhishPaid(validateOrderId(req.params.id), validateWhishPayment(req.body), req.admin.id)
    res.json({ order })
  }))
  router.post('/:id/:action', handle(async (req, res) => {
    const id = validateOrderId(req.params.id)
    const action = validateOrderAction(req.params.action)
    let order
    if (action === 'out-for-delivery') order = await service.dispatch(id, req.admin.id)
    else if (action === 'delivery-failed') order = await service.deliveryFailed(id, req.admin.id)
    else order = await service.transition(id, action, req.admin.id)
    res.json({ order })
  }))
  return router
}

export function createFinanceRouter({ service }) {
  const router = Router()
  router.get('/transactions', handle(async (req, res) => res.json(await service.transactions(validateTransactionList(req.query)))))
  router.get('/revenue', handle(async (req, res) => res.json(await service.revenue(validateRevenue(req.query)))))
  return router
}

export function createNotificationsRouter({ service }) {
  const router = Router()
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
