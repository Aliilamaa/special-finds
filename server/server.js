import { ConfigError, getConfig } from './config.js'
import { DatabaseSafetyError } from './db/safety.js'
import { startServer } from './runtime.js'

async function start() {
  const config = getConfig()
  const runtime = await startServer({ config })
  if (runtime.maintenance) console.warn('Maintenance mode: no database connection, no email; every request but /api/v1/health/live answers 503.')
  console.info(`Special Finds API listening on port ${config.port} (${config.nodeEnv}).`)
  console.info(`Order email delivery: ${config.email.delivery}. Media storage: ${config.mediaStorage}.`)
  if (config.nodeEnv === 'production' && config.email.delivery === 'disabled') {
    console.warn('Order emails are disabled: they will queue as pending and nothing will be sent.')
  }

  let shuttingDown = false
  async function shutdown(signal) {
    if (shuttingDown) return
    shuttingDown = true
    console.info(`${signal} received; shutting down.`)
    try {
      await runtime.close()
      console.info('Shutdown complete.')
      process.exitCode = 0
    } catch {
      console.error('Shutdown did not complete cleanly.')
      process.exitCode = 1
    }
  }

  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}

start().catch((error) => {
  console.error(error instanceof ConfigError || error instanceof DatabaseSafetyError ? error.message : 'Server failed to start.')
  process.exitCode = 1
})
