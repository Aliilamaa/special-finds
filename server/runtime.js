import { createServer } from 'node:http'
import { createApp } from './app.js'
import { createPool } from './db/pool.js'
import { createEmailDispatcher } from './email/dispatcher.js'
import { createResendTransport } from './email/resendTransport.js'
import { createAdminRealtime } from './realtime/adminRealtime.js'
import { createAuthService } from './services/authService.js'

// The configured email transport, or null: with no transport, Order emails simply stay pending.
export function configuredTransport(config, { fetchImpl } = {}) {
  if (config.email.delivery !== 'resend') return null
  return createResendTransport({ apiKey: config.email.resendApiKey, from: config.email.from, fetchImpl })
}

/**
 * Starts one API process: pool, realtime, at most one email dispatcher, HTTP.
 * close() stops in order: realtime sockets and new upgrades, the dispatcher (after any
 * in-flight send), the HTTP server, then the pool. It is safe to call twice. A request still open after
 * shutdownGraceMs (e.g. a client trickling its body) is cut, so shutdown can never hang on one connection.
 */
export async function startServer({ config, logger = console, transport = configuredTransport(config), port = config.port, host, shutdownGraceMs = 10_000 }) {
  const pool = createPool(config, logger)
  const realtime = createAdminRealtime({ authService: createAuthService(pool), config, logger })
  const emailDispatcher = transport ? createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger }) : null
  const server = createServer(createApp({ db: pool, config, logger, realtime, emailDispatcher, emailTransport: transport }))
  realtime.attach(server)
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, resolve)
    })
  } catch (error) {
    await realtime.close()
    await pool.end()
    throw error
  }
  emailDispatcher?.start()

  let closing = null
  return Object.freeze({
    server,
    emailDispatcher,
    close() {
      closing ??= (async () => {
        const httpClosed = new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
        await realtime.close()
        await emailDispatcher?.stop()
        const grace = setTimeout(() => server.closeAllConnections(), shutdownGraceMs)
        try { await httpClosed } finally { clearTimeout(grace) }
        await pool.end()
      })()
      return closing
    },
  })
}
