import express from 'express'
import { API_PREFIX } from '../shared/vocabulary.js'
import { errorHandler, notFound } from './middleware/errors.js'
import { createRequireAdmin } from './middleware/require-admin.js'
import { requestId } from './middleware/request-id.js'
import { securityHeaders } from './middleware/security.js'
import { requireSameOrigin } from './middleware/origin.js'
import { createLoginRateLimiter } from './rate-limit/login.js'
import { createAdminRouter } from './routes/admin.js'
import { createAuthRouter } from './routes/auth.js'
import { createHealthRouter } from './routes/health.js'
import { sessionCookie } from './security/session.js'
import { createAuthService } from './services/authService.js'

export function createApp({ db, config, logger = console, authRateLimiter = createLoginRateLimiter() }) {
  if (!db) throw new TypeError('createApp requires a database client.')
  if (!config) throw new TypeError('createApp requires configuration.')

  const app = express()
  app.disable('x-powered-by')
  app.use(requestId)
  app.use(securityHeaders)
  app.use(requireSameOrigin(config))
  app.use(express.json({ limit: '100kb', strict: true }))

  const authService = createAuthService(db)
  const cookie = sessionCookie(config)
  const requireAdmin = createRequireAdmin({ authService, cookie })
  app.use(`${API_PREFIX}/health`, createHealthRouter({ db }))
  app.use(`${API_PREFIX}/auth`, createAuthRouter({ authService, cookie, rateLimiter: authRateLimiter }))
  app.use(`${API_PREFIX}/admin`, createAdminRouter({ requireAdmin }))
  app.use(notFound)
  app.use(errorHandler(logger))
  return app
}
