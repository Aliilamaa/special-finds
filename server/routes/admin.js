import { Router } from 'express'
import { createStoreDetailsRouter } from './storeDetails.js'
import { createWebsiteContentRouter } from './websiteContent.js'

export function createAdminRouter({ requireAdmin, storeDetailsService, websiteContentService }) {
  const router = Router()
  router.use(requireAdmin)
  router.use('/store-details', createStoreDetailsRouter({ service: storeDetailsService }))
  router.use('/website-content', createWebsiteContentRouter({ service: websiteContentService }))
  return router
}
