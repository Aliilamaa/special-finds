import express from 'express'
import { API_PREFIX } from '../shared/vocabulary.js'
import { errorHandler, notFound } from './middleware/errors.js'
import { requestId } from './middleware/request-id.js'
import { securityHeaders } from './middleware/security.js'
import { createHealthRouter } from './routes/health.js'

export function createApp({ db, config, logger = console }) {
  if (!db) throw new TypeError('createApp requires a database client.')
  if (!config) throw new TypeError('createApp requires configuration.')

  const app = express()
  app.disable('x-powered-by')
  app.use(requestId)
  app.use(securityHeaders)
  app.use(express.json({ limit: '100kb', strict: true }))

  app.use(`${API_PREFIX}/health`, createHealthRouter({ db }))
  app.use(notFound)
  app.use(errorHandler(logger))
  return app
}
