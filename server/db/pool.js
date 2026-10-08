import pg from 'pg'

const { Pool } = pg

export function createPool(config, logger = console) {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    max: config.pgPoolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    application_name: 'special-finds-api',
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
