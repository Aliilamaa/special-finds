export class DatabaseSafetyError extends Error {
  constructor(message) {
    super(message)
    this.name = 'DatabaseSafetyError'
  }
}

export async function currentDatabase(db) {
  const result = await db.query('SELECT current_database() AS name')
  const name = result.rows[0]?.name
  if (!name) throw new DatabaseSafetyError('Could not verify the current database.')
  return name
}

export async function assertTestDatabase(db) {
  const name = await currentDatabase(db)
  if (!name.endsWith('_test')) {
    throw new DatabaseSafetyError('Destructive test operations require a database whose name ends in _test.')
  }
  return name
}

export async function assertResetDatabase(db, nodeEnv) {
  if (nodeEnv === 'production') throw new DatabaseSafetyError('Database reset is disabled in production.')
  const name = await currentDatabase(db)
  if (!name.endsWith('_dev') && !name.endsWith('_test')) {
    throw new DatabaseSafetyError('Database reset requires a database whose name ends in _dev or _test.')
  }
  return name
}

// Every new physical connection proves where it landed before the pool hands it out. pg-pool awaits this
// as onConnect and discards the connection when it throws.
// - The server's database and session user must be the ones the pool's own URL names (an application_name
//   proves nothing: every tool sets the same one).
// - A deployment_environment marker, written only by the bootstrap, must match DEPLOY_ENV when present; staging and
//   production require one (they run as the restricted runtime role a bootstrap creates). A missing or empty marker
//   table means "no marker".
// - Bootstrap mode (code-only, bootstrap-environment.js) targets a staging or production database with no marker yet.
// Deployments that run as the bootstrapped runtime role (security sweep B3, WP1/WP4).
export const BOOTSTRAPPED = new Set(['staging', 'production'])
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

export async function verifyConnection(client, { databaseUrl, deployEnv, mode = 'ordinary' }) {
  const url = new URL(databaseUrl)
  const expected = { database: decodeURIComponent(url.pathname.slice(1)), login: decodeURIComponent(url.username) }
  if (!expected.database || !expected.login) throw new DatabaseSafetyError('The database URL must name its user and database.')
  // Staging and production reach a remote database only over TLS with a verified certificate (R19), checked on this
  // side of the connection: Neon's proxy terminates TLS, so the server's own pg_stat_ssl shows an unencrypted hop.
  const socket = client.connection?.stream
  if (BOOTSTRAPPED.has(deployEnv) && !LOOPBACK.has(url.hostname) && !(socket?.encrypted && socket.authorized)) {
    throw new DatabaseSafetyError('The database connection is not TLS with a verified certificate.')
  }

  // Table names resolve when a statement is parsed, so the marker is read in a second statement only
  // once it is known to exist; if it vanishes in between, that query's error rejects the connection.
  const identity = (await client.query(
    "SELECT current_database() AS database, session_user AS login, to_regclass('public.deployment_environment') IS NOT NULL AS has_marker_table",
  )).rows[0]
  if (identity?.database !== expected.database || identity?.login !== expected.login) {
    throw new DatabaseSafetyError('The connected database or user does not match the configured database URL.')
  }
  const marker = identity.has_marker_table
    ? (await client.query('SELECT environment FROM public.deployment_environment')).rows[0]?.environment ?? null
    : null

  if (mode === 'bootstrap') {
    if (!BOOTSTRAPPED.has(deployEnv)) throw new DatabaseSafetyError('Bootstrap runs only with DEPLOY_ENV=staging or production.')
    if (marker) throw new DatabaseSafetyError('This database is already marked; bootstrap runs only on an unmarked database.')
    return
  }
  if (BOOTSTRAPPED.has(deployEnv) && !marker) throw new DatabaseSafetyError(`${deployEnv === 'staging' ? 'Staging' : 'Production'} requires a database bootstrapped and marked as ${deployEnv}.`)
  if (marker && marker !== deployEnv) throw new DatabaseSafetyError(`This database is marked ${marker}; DEPLOY_ENV is ${deployEnv}.`)
}
