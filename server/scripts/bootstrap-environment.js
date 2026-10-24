import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { ConfigError, getConfig } from '../config.js'
import { assertDirectHost, MigrationError, runMigrations } from '../db/migrate.js'
import { createPool, withTransaction } from '../db/pool.js'
import { defaultPrivilegeProblems, reconcileRuntimePrivileges, RUNTIME_ROLE, runtimeRoleProblems, verifyRuntimePrivileges } from '../db/runtimePrivileges.js'
import { BOOTSTRAPPED, DatabaseSafetyError } from '../db/safety.js'

export class BootstrapError extends Error {
  constructor(message) {
    super(message)
    this.name = 'BootstrapError'
  }
}

const listed = (heading, problems) => `${heading}\n- ${problems.join('\n- ')}`

/**
 * Database-wide, catalog-only proof that the target is a fresh, empty database (names only, never data).
 * Accepting anything else a new Neon project turns out to contain is a reviewed code change, not an override.
 */
export async function baselineProblems(db, { database }) {
  const state = (await db.query(`
    SELECT current_database() AS database, current_schema() AS schema,
      ARRAY(SELECT nspname::text FROM pg_namespace WHERE nspname NOT IN ('public', 'pg_catalog', 'information_schema', 'pg_toast')
        AND nspname !~ '^pg_(toast_)?temp_[0-9]+$' ORDER BY 1) AS schemas,
      ARRAY(SELECT relname::text FROM pg_class WHERE relnamespace = 'public'::regnamespace ORDER BY 1) AS relations,
      ARRAY(SELECT proname::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY 1) AS functions,
      ARRAY(SELECT typname::text FROM pg_type WHERE typnamespace = 'public'::regnamespace ORDER BY 1) AS types,
      ARRAY(SELECT extname::text FROM pg_extension WHERE extname <> 'plpgsql' ORDER BY 1) AS extensions`)).rows[0]
  const problems = []
  if (state.database !== database) problems.push(`connected to database ${state.database}, not ${database}`)
  if (state.schema !== 'public') problems.push(`current schema is ${state.schema ?? 'none'}, not public`)
  for (const kind of ['schemas', 'relations', 'functions', 'types', 'extensions']) {
    for (const name of state[kind]) problems.push(`unexpected ${kind.slice(0, -1)} ${name}`)
  }
  // An existing runtime role is kept only if nothing about it needs changing beyond grants.
  problems.push(...await runtimeRoleProblems(db) ?? [])
  problems.push(...await defaultPrivilegeProblems(db))
  return problems
}

/**
 * Builds a staging or production database from empty through one bootstrap-mode pool (max 1; its guard requires
 * DEPLOY_ENV=staging or production and no marker on every physical connection). Migrations commit one by one, as
 * always. The final transaction creates the runtime role, makes its grants and settings exactly the matrix, verifies
 * them and writes the `environment` marker; CREATE ROLE is transactional, so a failure there leaves no role, no
 * grants and no marker. Any failure leaves the database unmarked, which ordinary tools and the runtime refuse, and
 * non-empty, which a re-run refuses.
 */
export async function bootstrapEnvironment({ pool, database, environment = 'staging', directory, logger = console, privileges }) {
  if (!BOOTSTRAPPED.has(environment)) throw new BootstrapError('Bootstrap builds only a staging or production database.')
  const problems = await baselineProblems(pool, { database })
  if (problems.length) throw new BootstrapError(listed('The target is not a fresh, empty database; nothing was changed:', problems))
  const migrations = await runMigrations({ pool, directory, logger })
  const bootstrapId = randomUUID()
  await withTransaction(pool, async (client) => {
    if (!await runtimeRoleProblems(client)) await client.query(`CREATE ROLE ${RUNTIME_ROLE} LOGIN`)
    await reconcileRuntimePrivileges(client, { privileges })
    const differences = await verifyRuntimePrivileges(client, { privileges })
    if (differences.length) throw new BootstrapError(listed('Runtime privileges differ from the matrix; the database stays unmarked:', differences))
    // The only statement anywhere that writes the marker (a test asserts it).
    await client.query('INSERT INTO deployment_environment (environment, bootstrap_id) VALUES ($1, $2)', [environment, bootstrapId])
    // A new production store goes public with checkout paused; the owner resumes it in Store Details after the launch checks.
    if (environment === 'production') await client.query('UPDATE store_settings SET checkout_paused = true WHERE id = 1')
  })
  return { bootstrapId, migrations }
}

// The operator retypes the Neon endpoint ID (first label of the host) and the database name.
export function confirmTarget(databaseUrl, { endpoint, database }) {
  const url = new URL(databaseUrl)
  if (endpoint.trim() !== url.hostname.split('.')[0] || database.trim() !== decodeURIComponent(url.pathname.slice(1))) {
    throw new BootstrapError('The typed endpoint ID or database name does not match DATABASE_URL; nothing was changed.')
  }
}

async function prompt(question) {
  const terminal = createInterface({ input: stdin, output: stdout })
  try {
    return await terminal.question(question)
  } finally {
    terminal.close()
  }
}

async function main() {
  const check = process.argv.includes('--check')
  if (!stdin.isTTY || !stdout.isTTY) throw new BootstrapError('Bootstrap requires an interactive terminal.')
  // A staging or production config (staging: an allowlisted, non-loopback host; both: verified TLS for a remote host and
  // no inherited PG* variables).
  const config = getConfig()
  if (!BOOTSTRAPPED.has(config.deployEnv)) throw new BootstrapError('Bootstrap runs only with DEPLOY_ENV=staging or production.')
  assertDirectHost(config.databaseUrl)
  const database = await prompt('Database name: ')
  confirmTarget(config.databaseUrl, { endpoint: await prompt('Neon endpoint ID: '), database })

  const pool = createPool({ ...config, pgPoolMax: 1 }, console, { mode: 'bootstrap' })
  try {
    if (check) {
      const problems = await baselineProblems(pool, { database: database.trim() })
      if (problems.length) throw new BootstrapError(listed('Check failed:', problems))
      stdout.write('Check passed: identity confirmed and the database is fresh and empty. Nothing was changed.\n')
      return
    }
    const { bootstrapId, migrations } = await bootstrapEnvironment({ pool, database: database.trim(), environment: config.deployEnv })
    stdout.write(`Bootstrapped ${config.deployEnv}: ${migrations} migrations, bootstrap ID ${bootstrapId}.\n`)
    stdout.write(`Next, give ${RUNTIME_ROLE} its password: server/PRODUCTION.md, "The runtime password".\n`)
  } finally {
    await pool.end()
  }
}

const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href
if (entry === import.meta.url) {
  main().catch((error) => {
    const known = [BootstrapError, ConfigError, DatabaseSafetyError, MigrationError].some((type) => error instanceof type)
    console.error(known ? error.message : 'Bootstrap failed.')
    process.exitCode = 1
  })
}
