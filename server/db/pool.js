import pg from 'pg'
import { verifyConnection } from './safety.js'

const { Pool } = pg

// mode 'bootstrap' is requested only in code, by the staging bootstrap script (safety.js verifyConnection).
export function createPool(config, logger = console, { mode = 'ordinary' } = {}) {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.pgPoolMax,
    // A new TLS connection to Neon costs ~5 round trips. Neon suspends only after 5 minutes without
    // queries (idle connections do not count) and closes connections then, so close ours just before.
    idleTimeoutMillis: 240_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'special-finds-api',
    onConnect: (client) => verifyConnection(client, { databaseUrl: config.databaseUrl, deployEnv: config.deployEnv, mode }),
  })

  pool.on('error', () => logger.error('Unexpected idle PostgreSQL connection error.'))
  return pool
}

export async function withTransaction(pool, callback) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await callback(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // Preserve the original failure; the connection is released below.
    }
    throw error
  } finally {
    client.release()
  }
}
