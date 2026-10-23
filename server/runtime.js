import { createServer } from 'node:http'
import { createApp } from './app.js'
import { createPool } from './db/pool.js'
import { verifyRuntimePrivileges } from './db/runtimePrivileges.js'
import { BOOTSTRAPPED, DatabaseSafetyError } from './db/safety.js'
import { createEmailDispatcher } from './email/dispatcher.js'
import { createResendTransport } from './email/resendTransport.js'
import { createSinkTransport, withRecipientAllowlist } from './email/transport.js'
import { createAdminRealtime } from './realtime/adminRealtime.js'
import { createAuthService } from './services/authService.js'

// The configured email transport, or null: with no transport, Order emails simply stay pending.
// Password resets use the same transport, so the sink and the allowlist cover them too.
export function configuredTransport(config, { fetchImpl, logger } = {}) {
  if (config.email.delivery === 'sink') return createSinkTransport({ logger })
  if (config.email.delivery !== 'resend') return null
  const resend = createResendTransport({ apiKey: config.email.resendApiKey, from: config.email.from, fetchImpl })
  return config.email.recipientAllowlist ? withRecipientAllowlist(resend, config.email.recipientAllowlist) : resend
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Staging and production refuse to serve unless their database role holds exactly the runtime privilege matrix and
 * settings (security sweep B3, WP1/WP4), over TLS whenever the database is not on this machine (R19).
 */
async function assertRuntimeRole(pool, config) {
  const { role, ssl } = (await pool.query('SELECT current_user AS role, (SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()) AS ssl')).rows[0]
  const differences = await verifyRuntimePrivileges(pool, { role })
  if (!ssl && !LOOPBACK.has(new URL(config.databaseUrl).hostname)) differences.push('the database connection is not encrypted')
  if (differences.length) throw new DatabaseSafetyError(`The ${config.deployEnv} database role differs from the runtime privilege matrix:\n- ${differences.join('\n- ')}`)
}

/**
 * Starts one API process: pool, realtime, at most one email dispatcher, HTTP.
 * close() stops in order: realtime sockets and new upgrades, the dispatcher (after any
 * in-flight send), the HTTP server, then the pool. It is safe to call twice. A request still open after
 * shutdownGraceMs (e.g. a client trickling its body) is cut, so shutdown can never hang on one connection.
 */
// `appOptions`: extra createApp options (tests use it to lift the checkout limits that they do not exercise).
export async function startServer({ config, logger = console, transport = configuredTransport(config, { logger }), port = config.port, host, shutdownGraceMs = 10_000, appOptions = {} }) {
  const pool = createPool(config, logger)
  if (BOOTSTRAPPED.has(config.deployEnv)) {
    try {
      await assertRuntimeRole(pool, config)
    } catch (error) {
      await pool.end()
      throw error
    }
  }
  const realtime = createAdminRealtime({ authService: createAuthService(pool), config, logger })
  // The app owns the security event recorder (its alerts use the app's auth service); the dispatcher records through it.
  let app
  const securityEvents = { record: (entry) => app.locals.securityEvents.record(entry) }
  const emailDispatcher = transport ? createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger, securityEvents }) : null
  app = createApp({ db: pool, config, logger, realtime, emailDispatcher, emailTransport: transport, ...appOptions })
  const server = createServer(app)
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
