import { Router } from 'express'
import { ROUTER_OPTIONS } from './options.js'
import { jsonBody } from '../middleware/security.js'
import { createBrandsRouter } from './brands.js'
import { createCategoriesRouter } from './categories.js'
import { createInventoryRouter } from './inventory.js'
import { createMediaUploadRouter } from './media.js'
import { createAdminOrdersRouter, createFinanceRouter, createNotificationsRouter } from './orders.js'
import { createProductsRouter } from './products.js'
import { createProductSaveOperationsRouter } from './productSaveOperations.js'
import { createStoreDetailsRouter } from './storeDetails.js'
import { createWebsiteContentRouter } from './websiteContent.js'
import { createAccountRouter } from './account.js'
import { validateCheckoutStatus } from '../validation/orders.js'

export function createAdminRouter({ requireAdmin, authService, brandService, categoryService, inventoryService, mediaService, orderService, productService, productSaveService, securityService, storeDetailsService, websiteContentService }) {
  const router = Router(ROUTER_OPTIONS)
  router.use(requireAdmin)
  router.use('/media', createMediaUploadRouter({ service: mediaService }))
  router.use(jsonBody())
  router.use('/account', createAccountRouter({ authService }))
  router.use('/brands', createBrandsRouter({ service: brandService }))
  router.use('/products', createProductsRouter({ service: productService }))
  router.use('/product-save-operations', createProductSaveOperationsRouter({ service: productSaveService }))
  router.use('/inventory', createInventoryRouter({ service: inventoryService }))
  router.use('/orders', createAdminOrdersRouter({ service: orderService }))
  router.use('/finance', createFinanceRouter({ service: orderService }))
  router.use('/notifications', createNotificationsRouter({ service: orderService }))
  router.get('/overview', async (_req, res, next) => { try { res.json(await orderService.overview()) } catch (error) { next(error) } })
  router.get('/security', async (_req, res, next) => { try { res.json(await securityService.summary()) } catch (error) { next(error) } })
  // The checkout kill switch (security sweep B5.1).
  router.get('/checkout', async (_req, res, next) => { try { res.json(await orderService.checkoutStatus()) } catch (error) { next(error) } })
  router.put('/checkout', async (req, res, next) => {
    try { res.json(await orderService.setCheckoutPaused(validateCheckoutStatus(req.body), req.admin.id, { req })) } catch (error) { next(error) }
  })
  router.use('/categories', createCategoriesRouter({ service: categoryService }))
  router.use('/store-details', createStoreDetailsRouter({ service: storeDetailsService }))
  router.use('/website-content', createWebsiteContentRouter({ service: websiteContentService }))
  return router
}
