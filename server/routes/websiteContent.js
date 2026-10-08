import { Router } from 'express'
import { validateContentSection, validateContentVersion } from '../validation/storeContent.js'

export function createWebsiteContentRouter({ service }) {
  const router = Router()
  router.get('/', async (_req, res, next) => {
    try {
      res.json({ content: await service.getCurrent() })
    } catch (error) {
      next(error)
    }
  })
  router.post('/:section', async (req, res, next) => {
    try {
      const section = validateContentSection(req.params.section)
      const content = await service.publish(section, validateContentVersion(section, req.body), req.admin.id)
      res.status(201).json({ content })
    } catch (error) {
      next(error)
    }
  })
  return router
}
