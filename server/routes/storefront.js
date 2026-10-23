import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { createPublicOrdersRouter } from './orders.js'
import { createStorefrontProductsRouter } from './storefrontProducts.js'

export function createStorefrontRouter({ service, productService, orderService, trackRateLimiter, checkoutRateLimiter, checkoutGlobalRateLimiter, securityEvents }) {
  const router = Router(ROUTER_OPTIONS)
  router.use('/products', createStorefrontProductsRouter({ service: productService }))
  router.use('/', createPublicOrdersRouter({ service: orderService, trackRateLimiter, checkoutRateLimiter, checkoutGlobalRateLimiter, securityEvents }))
  router.get('/', async (_req, res, next) => {
    try {
      res.json(await service.get())
    } catch (error) {
      next(error)
    }
  })
  return router
}
