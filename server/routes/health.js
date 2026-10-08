import { Router } from 'express'
import { HttpError } from '../utils/http-error.js'

export function createHealthRouter({ db }) {
  const router = Router()

  router.get('/', async (_req, res, next) => {
    try {
      await db.query('SELECT 1')
      res.json({ status: 'ok', database: 'ok' })
    } catch (cause) {
      next(new HttpError(503, 'service_unavailable', 'Service unavailable.', { cause }))
    }
  })

  return router
}
