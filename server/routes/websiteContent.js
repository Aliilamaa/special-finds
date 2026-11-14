import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { validateContentSection, validateContentVersion, validateHomepagePictures } from '../validation/storeContent.js'

export function createWebsiteContentRouter({ service }) {
  const router = Router(ROUTER_OPTIONS)
  router.get('/', async (_req, res, next) => {
    try {
      res.json({ content: await service.getCurrent() })
    } catch (error) {
      next(error)
    }
  })
  router.put('/homepage-pictures', async (req, res, next) => {
    try { res.json({ pictures: await service.saveHomepagePictures(validateHomepagePictures(req.body)) }) }
    catch (error) { next(error) }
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
