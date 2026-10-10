import { createServer } from 'node:http'
import { createApp } from './app.js'
import { ConfigError, getConfig } from './config.js'
import { createPool } from './db/pool.js'
import { createAdminRealtime } from './realtime/adminRealtime.js'
import { createAuthService } from './services/authService.js'

async function start() {
  const config = getConfig()
  const pool = createPool(config)
  const realtime = createAdminRealtime({ authService: createAuthService(pool), config })
  const app = createApp({ db: pool, config, realtime })
  const server = createServer(app)
  realtime.attach(server)

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, resolve)
    })
  } catch (error) {
    await realtime.close()
    await pool.end()
    throw error
  }
  console.info(`Special Finds API listening on port ${config.port} (${config.nodeEnv}).`)

  let shuttingDown = false
  async function shutdown(signal) {
    if (shuttingDown) return
    shuttingDown = true
    console.info(`${signal} received; shutting down.`)
    try {
      const closed = new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
      await realtime.close()
      await closed
      await pool.end()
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
  console.error(error instanceof ConfigError ? error.message : 'Server failed to start.')
  process.exitCode = 1
})
