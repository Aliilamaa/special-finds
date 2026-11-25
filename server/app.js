import express from 'express'
import { CHECKOUT_ATTEMPTS_GLOBAL, CHECKOUT_ATTEMPTS_PER_CLIENT, CHECKOUT_WINDOW_MINUTES, ORDERS_PER_CONTACT_PER_DAY } from '../shared/limits.js'
import { API_PREFIX, CANONICAL_API_PATH, isApiPath } from '../shared/vocabulary.js'
import { HttpError } from './utils/http-error.js'
import { errorHandler, notFound } from './middleware/errors.js'
import { createRequireAdmin } from './middleware/require-admin.js'
import { requestId } from './middleware/request-id.js'
import { jsonBody, refuseZstd, securityHeaders } from './middleware/security.js'
import { requireSameOrigin } from './middleware/origin.js'
import { createLoginRateLimiter } from './rate-limit/login.js'
import { createAdminRouter } from './routes/admin.js'
import { createAuthRouter } from './routes/auth.js'
import { createHealthRouter } from './routes/health.js'
import { createInternalMaintenanceRouter } from './routes/internalMaintenance.js'
import { createPublicMediaRouter } from './routes/media.js'
import { createStorefrontRouter } from './routes/storefront.js'
import { sessionCookie } from './security/session.js'
import { createSecurityEvents } from './security/events.js'
import { createAuthService } from './services/authService.js'
import { createBrandService } from './services/brandService.js'
import { createCategoryService } from './services/categoryService.js'
import { createInventoryService } from './services/inventoryService.js'
import { createMediaService } from './services/mediaService.js'
import { createOrderService } from './services/orderService.js'
import { createProductService } from './services/productService.js'
import { createProductSaveService } from './services/productSaveService.js'
import { createSecurityService } from './services/securityService.js'
import { createStoreDetailsService } from './services/storeDetailsService.js'
import { createStorefrontService } from './services/storefrontService.js'
import { createStorefrontProductService } from './services/storefrontProductService.js'
import { createWebsiteContentService } from './services/websiteContentService.js'
import { createLocalMediaStorage } from './storage/localMediaStorage.js'
import { createR2Client, createR2MediaStorage, createR2PrivateMediaStorage } from './storage/r2MediaStorage.js'

const MAINTENANCE_MESSAGE = 'Special Finds is briefly unavailable for maintenance. Please try again soon.'

/**
 * The fenced app (MAINTENANCE_MODE=on): no database, no email, no realtime. The liveness probe answers and says it is
 * fenced (so an operator can tell this instance from an older one); every other request gets an uncached 503.
 */
export function createMaintenanceApp() {
  const app = express()
  app.disable('x-powered-by')
  app.use(requestId)
  app.get(`${API_PREFIX}/health/live`, (_req, res) => res.set('Cache-Control', 'no-store').json({ status: 'ok', maintenance: true }))
  app.use((_req, res) => res.status(503).set({ 'Cache-Control': 'no-store', 'Retry-After': '300' }).json({ error: { code: 'maintenance', message: MAINTENANCE_MESSAGE } }))
  return app
}

export function configuredMediaStorage(config) {
  if (!config.mediaStorage || config.mediaStorage === 'local') return createLocalMediaStorage(config.mediaDir ?? 'server/uploads')
  if (config.mediaStorage === 'r2') {
    return createR2MediaStorage({
      client: createR2Client(config.r2),
      bucketName: config.r2.bucketName,
      publicBaseUrl: config.r2.publicBaseUrl,
    })
  }
  throw new TypeError('Unsupported media storage configuration.')
}

export function configuredStagingStorage(config) {
  if (!config.mediaStorage || config.mediaStorage === 'local') return createLocalMediaStorage(config.mediaStagingDir ?? `${config.mediaDir}-staging`)
  if (config.mediaStorage === 'r2') {
    if (!config.r2Staging) return null
    return createR2PrivateMediaStorage({ client: createR2Client(config.r2Staging), bucketName: config.r2Staging.bucketName })
  }
  throw new TypeError('Unsupported staging media storage configuration.')
}

export function createApp({
  db,
  config,
  logger = console,
  authRateLimiter = createLoginRateLimiter(),
  trackRateLimiter = createLoginRateLimiter({ limit: 30 }),
  resetRateLimiter = createLoginRateLimiter({ limit: 10 }),
  resetGlobalRateLimiter = createLoginRateLimiter({ limit: 60 }),
  stepUpRateLimiter = createLoginRateLimiter(),
  checkoutRateLimiter = createLoginRateLimiter({ limit: CHECKOUT_ATTEMPTS_PER_CLIENT, windowMs: CHECKOUT_WINDOW_MINUTES * 60_000 }),
  checkoutGlobalRateLimiter = createLoginRateLimiter({ limit: CHECKOUT_ATTEMPTS_GLOBAL, windowMs: CHECKOUT_WINDOW_MINUTES * 60_000 }),
  ordersPerContactPerDay = ORDERS_PER_CONTACT_PER_DAY,
  mediaStorage,
  stagingStorage,
  storageTimeoutMs,
  emailDispatcher,
  emailTransport,
  realtime,
}) {
  if (!db) throw new TypeError('createApp requires a database client.')
  if (!config) throw new TypeError('createApp requires configuration.')
  const activeMediaStorage = mediaStorage ?? configuredMediaStorage(config)
  const activeStagingStorage = stagingStorage ?? configuredStagingStorage(config)

  const app = express()
  app.disable('x-powered-by')
  // Exact path matching (R29); every child router also gets ROUTER_OPTIONS, which these settings do not reach.
  app.set('case sensitive routing', true)
  app.set('strict routing', true)
  // Hop count from config (0 = Node faces clients); req.ip feeds the login and Track Order limiters.
  app.set('trust proxy', config.trustProxy ?? 0)
  app.use(requestId)
  app.use(securityHeaders)
  app.use((req, res, next) => {
    const pathname = req.originalUrl.split('?')[0] // raw, as received: no decoding or dot-segment resolution
    if (!isApiPath(pathname)) return next()
    // API answers are per-user or live data: never stored by a browser, Cloudflare or any shared cache.
    res.setHeader('Cache-Control', 'no-store')
    // The Worker already refuses non-canonical API paths; this covers any other way in (B1.3, R29).
    next(CANONICAL_API_PATH.test(pathname) ? undefined : new HttpError(404, 'not_found', 'No route exists for this path.'))
  })
  app.use(requireSameOrigin(config))
  app.use(refuseZstd)

  // B6.4: security events, with threshold alerts to the Admin through the same email transport.
  const securityEvents = createSecurityEvents({ db, logger, alert: (signal) => authService.alertAdmins(signal) })
  app.locals.securityEvents = securityEvents // the runtime gives it to the email dispatcher
  const authService = createAuthService(db, { emailTransport, appOrigin: config.appOrigin, logger, stepUpRateLimiter, securityEvents })
  const mediaBaseUrl = activeMediaStorage.publicBaseUrl ?? config.mediaBaseUrl ?? '/media'
  const mediaService = createMediaService({ db, storage: activeMediaStorage, baseUrl: mediaBaseUrl, logger })
  const productService = createProductService({ db, baseUrl: mediaBaseUrl, storage: activeMediaStorage, logger })
  const productSaveService = createProductSaveService({ db, productService, stagingStorage: activeStagingStorage, publicStorage: activeMediaStorage, logger, storageTimeoutMs })
  app.locals.productSaveService = productSaveService
  const inventoryService = createInventoryService({ db, baseUrl: mediaBaseUrl })
  const orderService = createOrderService({
    db,
    baseUrl: mediaBaseUrl,
    onEmailsEnqueued: emailDispatcher ? () => emailDispatcher.wake() : undefined,
    onOrderCreated: realtime ? () => realtime.publishNewOrderNotification() : undefined,
    securityEvents,
    ordersPerContactPerDay,
  })
  const brandService = createBrandService({ db, storage: activeMediaStorage, baseUrl: mediaBaseUrl })
  const categoryService = createCategoryService({ db, storage: activeMediaStorage, baseUrl: mediaBaseUrl })
  const storeDetailsService = createStoreDetailsService(db, { authService })
  const websiteContentService = createWebsiteContentService(db, { mediaBaseUrl })
  const storefrontService = createStorefrontService(db, { mediaBaseUrl })
  const storefrontProductService = createStorefrontProductService(db, { mediaBaseUrl })
  const cookie = sessionCookie(config)
  const requireAdmin = createRequireAdmin({ authService, cookie })
  app.use(`${API_PREFIX}/health`, createHealthRouter({ db }))
  app.use(`${API_PREFIX}/auth`, jsonBody(), createAuthRouter({ authService, cookie, rateLimiter: authRateLimiter, resetRateLimiter, resetGlobalRateLimiter, securityEvents, logger }))
  app.use(`${API_PREFIX}/internal/maintenance`, createInternalMaintenanceRouter({ config, productSaveService, logger }))
  app.use(`${API_PREFIX}/admin`, createAdminRouter({ requireAdmin, authService, brandService, categoryService, inventoryService, mediaService, orderService, productService, productSaveService, securityService: createSecurityService(db, { securityEvents }), storeDetailsService, websiteContentService }))
  app.use(`${API_PREFIX}/storefront`, createStorefrontRouter({ service: storefrontService, productService: storefrontProductService, orderService, trackRateLimiter, checkoutRateLimiter, checkoutGlobalRateLimiter, securityEvents }))
  if (config.mediaStorage !== 'r2') {
    app.use(config.mediaBaseUrl ?? '/media', createPublicMediaRouter({ service: mediaService, storage: activeMediaStorage }))
  }
  app.use(notFound)
  app.use(errorHandler(logger))
  return app
}
