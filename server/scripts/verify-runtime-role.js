import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConfigError, getConfig } from '../config.js'
import { assertDirectHost } from '../db/migrate.js'
import { createPool } from '../db/pool.js'
import { RUNTIME_ROLE, verifyRuntimePrivileges } from '../db/runtimePrivileges.js'
import { BOOTSTRAPPED, DatabaseSafetyError } from '../db/safety.js'

// Each probe must be refused for insufficient privilege. None touches a row (WHERE false / LIMIT 0), and each
// runs in its own savepoint of one transaction that always rolls back.
// Append-only tables and an ordinary column of each (identity ids reject SET id = id before any privilege check).
const APPEND_ONLY = { order_items: 'order_id', order_status_history: 'order_id', payment_transactions: 'order_id', stock_movements: 'variant_id', content_versions: 'section' }
const PROBES = [
  'TRUNCATE payment_transactions',
  ...Object.entries(APPEND_ONLY).flatMap(([table, column]) => [`UPDATE ${table} SET ${column} = ${column} WHERE false`, `DELETE FROM ${table} WHERE false`]),
  'INSERT INTO deployment_environment SELECT * FROM deployment_environment WHERE false',
  'CREATE TABLE runtime_role_probe (id integer)',
  'ALTER TABLE payment_transactions DISABLE TRIGGER ALL',
  'SELECT 1 FROM schema_migrations LIMIT 0',
]

// Insufficient privilege, or Neon's own guard (restrictSetRole), which refuses SET ROLE neon_superuser for every role
// with XX000 before PostgreSQL's check runs (seen on staging 2026-10-24). Membership itself is covered by the matrix.
export const refusedProbe = (error) => error.code === '42501'
  || (error.code === 'XX000' && error.message === 'It is not allowed to change role to neon_superuser')

/**
 * Acceptance for the real staging or production LOGIN role, connected as itself: identity, the privilege matrix, refused role
 * switches and refused writes. Returns failed check names (no data); empty means PASS. The preflight (identity,
 * database, marker, then the matrix) must pass before any role switch or write is even attempted: probing as
 * the wrong role, on the wrong database, could succeed and change something.
 */
export async function runtimeRoleAcceptance(client, { database, role = RUNTIME_ROLE, environment = 'staging' }) {
  const failures = []
  const identity = (await client.query(`SELECT session_user AS login, current_user AS acting, current_database() AS database,
    to_regclass('public.deployment_environment') IS NOT NULL AS has_marker_table`)).rows[0]
  if (identity.login !== role || identity.acting !== role) failures.push(`connected as ${identity.login}/${identity.acting}, not ${role}`)
  if (identity.database !== database) failures.push(`connected to ${identity.database}, not ${database}`)
  if (failures.length) return failures
  const marker = identity.has_marker_table ? (await client.query('SELECT environment FROM public.deployment_environment')).rows[0]?.environment : null
  if (marker !== environment) return [`database is not marked ${environment}`]
  const differences = await verifyRuntimePrivileges(client, { role })
  if (differences.length) return differences

  // Every role that owns the database or an app object, and Neon's admin role where it exists.
  const targets = (await client.query(`
    SELECT pg_get_userbyid(datdba) AS name FROM pg_database WHERE datname = current_database()
    UNION SELECT pg_get_userbyid(relowner) FROM pg_class WHERE relnamespace = 'public'::regnamespace
    UNION SELECT rolname FROM pg_roles WHERE rolname = 'neon_superuser'`)).rows.map((row) => row.name).filter((name) => name !== role)
  const owner = (await client.query('SELECT pg_get_userbyid(datdba) AS name FROM pg_database WHERE datname = current_database()')).rows[0].name
  const quote = (name) => client.escapeIdentifier(name)
  const statements = [...targets.map((name) => `SET ROLE ${quote(name)}`), `SET SESSION AUTHORIZATION ${quote(owner)}`, ...PROBES]

  await client.query('BEGIN')
  try {
    for (const statement of statements) {
      await client.query('SAVEPOINT probe')
      const error = await client.query(statement).then(() => ({ code: 'allowed' }), (failure) => failure)
      await client.query('ROLLBACK TO SAVEPOINT probe')
      if (!refusedProbe(error)) failures.push(`not refused (${error.code}): ${statement}`)
    }
  } finally {
    await client.query('ROLLBACK')
  }
  return failures
}

async function main() {
  const config = getConfig()
  if (!BOOTSTRAPPED.has(config.deployEnv)) throw new ConfigError('db:verify-runtime runs only with DEPLOY_ENV=staging or production.')
  assertDirectHost(config.databaseUrl)
  const pool = createPool({ ...config, pgPoolMax: 1 })
  try {
    const client = await pool.connect()
    try {
      const failures = await runtimeRoleAcceptance(client, { database: decodeURIComponent(new URL(config.databaseUrl).pathname.slice(1)), environment: config.deployEnv })
      console.info(failures.length ? `FAIL\n- ${failures.join('\n- ')}` : 'PASS')
      if (failures.length) process.exitCode = 1
    } finally {
      client.release()
    }
  } finally {
    await pool.end()
  }
}

const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href
if (entry === import.meta.url) {
  main().catch((error) => {
    console.error(`FAIL\n${error instanceof ConfigError || error instanceof DatabaseSafetyError ? error.message : 'The check could not run.'}`)
    process.exitCode = 1
  })
}
