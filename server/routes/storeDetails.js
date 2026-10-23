import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { validateStoreDetails } from '../validation/storeContent.js'

export function createStoreDetailsRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/', async (_req, res, next) => {
    try {
      res.json({ storeDetails: await service.get() })
    } catch (error) {
      next(error)
    }
  })
  router.put('/', async (req, res, next) => {
    try {
      res.json({ storeDetails: await service.update(validateStoreDetails(req.body), { adminId: req.admin.id, sessionTokenHash: req.sessionTokenHash, req }) })
    } catch (error) {
      next(error)
    }
  })
  return router
}
