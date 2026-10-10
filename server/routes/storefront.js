import { Router } from 'express'
import { createPublicOrdersRouter } from './orders.js'
import { createStorefrontProductsRouter } from './storefrontProducts.js'

export function createStorefrontRouter({ service, productService, orderService, trackRateLimiter }) {
  const router = Router()
  router.use('/products', createStorefrontProductsRouter({ service: productService }))
  router.use('/', createPublicOrdersRouter({ service: orderService, trackRateLimiter }))
  router.get('/', async (_req, res, next) => {
    try {
      res.json(await service.get())
    } catch (error) {
      next(error)
    }
  })
  return router
}
