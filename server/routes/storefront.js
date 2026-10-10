import { Router } from 'express'
import { createStorefrontProductsRouter } from './storefrontProducts.js'

export function createStorefrontRouter({ service, productService }) {
  const router = Router()
  router.use('/products', createStorefrontProductsRouter({ service: productService }))
  router.get('/', async (_req, res, next) => {
    try {
      res.json(await service.get())
    } catch (error) {
      next(error)
    }
  })
  return router
}
