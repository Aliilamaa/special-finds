import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { validateAccountUpdate } from '../validation/auth.js'

export function createAccountRouter({ authService }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/', (req, res) => res.json({ admin: req.admin }))
  router.put('/', async (req, res, next) => {
    try {
      res.json({ admin: await authService.updateAccount(req.admin.id, validateAccountUpdate(req.body), { sessionTokenHash: req.sessionTokenHash, req }) })
    } catch (error) {
      next(error)
    }
  })
  return router
}
