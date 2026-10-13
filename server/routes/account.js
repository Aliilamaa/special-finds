import { Router } from 'express'
import { validateAccountUpdate } from '../validation/auth.js'

export function createAccountRouter({ authService }) {
  const router = Router()
  router.get('/', (req, res) => res.json({ admin: req.admin }))
  router.put('/', async (req, res, next) => {
    try {
      res.json({ admin: await authService.updateAccount(req.admin.id, validateAccountUpdate(req.body)) })
    } catch (error) {
      next(error)
    }
  })
  return router
}
