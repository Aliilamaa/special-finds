import { Router } from 'express'

export function createAdminRouter({ requireAdmin }) {
  const router = Router()
  router.use(requireAdmin)
  return router
}
