import { createServer } from 'node:http'
import { createApp } from './app.js'
import { ConfigError, getConfig } from './config.js'
import { createPool } from './db/pool.js'

async function start() {
  const config = getConfig()
  const pool = createPool(config)
  const app = createApp({ db: pool, config })
  const server = createServer(app)

  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(config.port, resolve)
    })
  } catch (error) {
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
      await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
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
