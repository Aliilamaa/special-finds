import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ConfigError, getConfig } from '../config.js'
import { createPool, withTransaction } from './pool.js'
import { reconcileRuntimePrivileges, RUNTIME_ROLE, runtimeRoleProblems, verifyRuntimePrivileges } from './runtimePrivileges.js'
import { BOOTSTRAPPED, DatabaseSafetyError } from './safety.js'

const MIGRATION_LOCK_ID = '83742590128461'
const DEFAULT_DIRECTORY = fileURLToPath(new URL('./migrations', import.meta.url))

export class MigrationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'MigrationError'
  }
}

async function migrationFiles(directory) {
  try {
    return (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, 'en'))
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

const checksum = (sql) => createHash('sha256').update(sql).digest('hex')

export async function runMigrations({ pool, directory = DEFAULT_DIRECTORY, logger = console }) {
  const client = await pool.connect()
  let locked = false
  try {
    await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_ID])
    locked = true
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        checksum char(64) NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `)

    const appliedResult = await client.query('SELECT name, checksum FROM schema_migrations ORDER BY name')
    const applied = new Map(appliedResult.rows.map((row) => [row.name, row.checksum.trim()]))
    let count = 0

    for (const name of await migrationFiles(directory)) {
      const sql = await readFile(path.join(directory, name), 'utf8')
      const digest = checksum(sql)
      const previous = applied.get(name)
      if (previous && previous !== digest) {
        throw new MigrationError(`Applied migration ${name} has been modified; restore its original contents.`)
      }
      if (previous) continue

      await client.query('BEGIN')
      try {
        await client.query(sql)
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [name, digest])
        await client.query('COMMIT')
      } catch (error) {
        try {
          await client.query('ROLLBACK')
        } catch {
          // Preserve the migration failure; releasing the client ends its session.
        }
        throw error
      }
      count += 1
      logger.info(`Applied migration ${name}.`)
    }

    logger.info(count ? `Applied ${count} migration${count === 1 ? '' : 's'}.` : 'Migrations are up to date.')
    return count
  } finally {
    if (locked) {
      try {
        await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_ID])
      } catch {
        // The session closing also releases the lock.
      }
    }
    client.release()
  }
}

/**
 * Staging and production (the pool's guard has already required their marker): the runtime role must exist before
 * any migration runs; afterwards one transaction makes its grants and settings exactly the matrix and verifies them.
 * A difference rolls that transaction back (the migrations stay applied) and fails the command.
 */
export async function migrateDeployment({ pool, directory, logger = console, privileges }) {
  if (!await runtimeRoleProblems(pool)) throw new MigrationError(`Role ${RUNTIME_ROLE} does not exist; bootstrap this database first.`)
  const count = await runMigrations({ pool, directory, logger })
  await withTransaction(pool, async (client) => {
    await reconcileRuntimePrivileges(client, { privileges })
    const differences = await verifyRuntimePrivileges(client, { privileges })
    if (differences.length) throw new MigrationError(`Runtime privileges differ from the matrix; nothing was granted:\n- ${differences.join('\n- ')}`)
  })
  logger.info(`Runtime privileges for ${RUNTIME_ROLE} match the matrix.`)
  return count
}

// Operator tools hold a session advisory lock, which a transaction-mode pooler would not keep.
export function assertDirectHost(databaseUrl) {
  if (new URL(databaseUrl).hostname.includes('-pooler.')) throw new ConfigError('Run operator tools against the direct (non-pooler) database host.')
}

async function main() {
  const config = getConfig()
  if (BOOTSTRAPPED.has(config.deployEnv)) assertDirectHost(config.databaseUrl)
  const pool = createPool(config)
  try {
    if (BOOTSTRAPPED.has(config.deployEnv)) await migrateDeployment({ pool })
    else await runMigrations({ pool })
  } finally {
    await pool.end()
  }
}

const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href
if (entry === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof MigrationError || error instanceof ConfigError || error instanceof DatabaseSafetyError ? error.message : 'Migration failed.')
    process.exitCode = 1
  })
}
