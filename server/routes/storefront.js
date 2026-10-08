import { Router } from 'express'

export function createStorefrontRouter({ service }) {
  const router = Router()
  router.get('/', async (_req, res, next) => {
    try {
      res.json(await service.get())
    } catch (error) {
      next(error)
    }
  })
  return router
}
