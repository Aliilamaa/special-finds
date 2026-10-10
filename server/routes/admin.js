import { Router } from 'express'
import { jsonBody } from '../middleware/security.js'
import { createBrandsRouter } from './brands.js'
import { createCategoriesRouter } from './categories.js'
import { createInventoryRouter } from './inventory.js'
import { createMediaUploadRouter } from './media.js'
import { createProductsRouter } from './products.js'
import { createStoreDetailsRouter } from './storeDetails.js'
import { createWebsiteContentRouter } from './websiteContent.js'

export function createAdminRouter({ requireAdmin, brandService, categoryService, inventoryService, mediaService, productService, storeDetailsService, websiteContentService }) {
  const router = Router()
  router.use(requireAdmin)
  router.use('/media', createMediaUploadRouter({ service: mediaService }))
  router.use(jsonBody())
  router.use('/brands', createBrandsRouter({ service: brandService }))
  router.use('/products', createProductsRouter({ service: productService }))
  router.use('/inventory', createInventoryRouter({ service: inventoryService }))
  router.use('/categories', createCategoriesRouter({ service: categoryService }))
  router.use('/store-details', createStoreDetailsRouter({ service: storeDetailsService }))
  router.use('/website-content', createWebsiteContentRouter({ service: websiteContentService }))
  return router
}
