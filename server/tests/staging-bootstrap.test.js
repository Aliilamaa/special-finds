import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import pg from 'pg'
import { assertDirectHost, MigrationError, migrateDeployment, runMigrations } from '../db/migrate.js'
import { createPool, withTransaction } from '../db/pool.js'
import { reconcileRuntimePrivileges, RUNTIME_PRIVILEGES, verifyRuntimePrivileges } from '../db/runtimePrivileges.js'
import { DatabaseSafetyError } from '../db/safety.js'
import { baselineProblems, BootstrapError, bootstrapEnvironment, confirmTarget } from '../scripts/bootstrap-environment.js'
import { OPERATOR, startDisposablePostgres } from './disposable-postgres.js'

// WP1 (BOOTSTRAP, PRIVILEGES): the complete staging bootstrap, CREATE ROLE and its rollback included, against a
// disposable PostgreSQL instance. Everything runs as the Neon-like operator (LOGIN CREATEROLE CREATEDB, no
// superuser); the local service and its sf_dev/sf_test roles are never used.
const silent = { info() {}, warn() {}, error() {} }
const MIGRATIONS = new URL('../db/migrations/', import.meta.url)
const MIGRATION_COUNT = (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).length
let instance, operator, count = 0
const created = []

const operatorUrl = (database) => instance.url(OPERATOR, database)
async function freshDatabase() {
  const name = `sf_staging_${++count}`
  await operator.query(`CREATE DATABASE ${name}`)
  created.push(name)
  return name
}
async function using(pool, callback) {
  try { return await callback(pool) } finally { await pool.end() }
}
// No guard: the operator's own view of a database, for setting up and inspecting state.
const raw = (database, callback) => using(new pg.Pool({ connectionString: operatorUrl(database), max: 1 }), callback)
const guarded = (database, deployEnv = 'staging', options) => createPool({ databaseUrl: operatorUrl(database), deployEnv, pgPoolMax: 1 }, silent, options)
const bootstrap = (database, options = {}) => using(guarded(database, 'staging', { mode: 'bootstrap' }), (pool) => bootstrapEnvironment({ pool, database, logger: silent, ...options }))
const reachable = (database, deployEnv) => using(guarded(database, deployEnv), (pool) => pool.query('SELECT 1'))

async function state(database) {
  return raw(database, async (db) => {
    const value = async (sql, values) => (await db.query(sql, values)).rows[0].value
    const rows = async (table) => (await value('SELECT to_regclass($1) IS NOT NULL AS value', [table])) ? value(`SELECT count(*)::int AS value FROM ${table}`) : 0
    return {
      relations: await value("SELECT count(*)::int AS value FROM pg_class WHERE relnamespace = 'public'::regnamespace"),
      migrations: await rows('schema_migrations'),
      markers: await rows('deployment_environment'),
      runtime_role: await value("SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sf_runtime') AS value"),
    }
  })
}
const unmarked = async (database) => {
  const { migrations, markers, runtime_role } = await state(database)
  return { migrations, markers, runtime_role }
}
async function migrationsWith(extra) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sf-staging-migrations-'))
  for (const name of await readdir(MIGRATIONS)) await copyFile(new URL(name, MIGRATIONS), path.join(directory, name))
  for (const [name, sql] of Object.entries(extra)) await writeFile(path.join(directory, name), sql)
  return directory
}

before(async () => {
  instance = await startDisposablePostgres()
  operator = new pg.Pool({ connectionString: operatorUrl('postgres'), max: 1 })
})
beforeEach(async () => {
  for (const name of created.splice(0)) await operator.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
  await operator.query('DROP ROLE IF EXISTS sf_runtime')
  await operator.query('DROP ROLE IF EXISTS sf_drift_group')
})
after(async () => {
  await operator?.end()
  await instance?.stop()
})

test('bootstrap builds staging on a fresh database: every migration, an exact LOGIN runtime role, the staging marker', async () => {
  const database = await freshDatabase()
  // Unmarked and empty: other environments may connect, staging may not; --check finds nothing and changes nothing.
  await reachable(database, 'test')
  await assert.rejects(reachable(database, 'staging'), /Staging requires a database bootstrapped/)
  assert.deepEqual(await using(guarded(database, 'staging', { mode: 'bootstrap' }), (pool) => baselineProblems(pool, { database })), [])
  assert.deepEqual(await state(database), { relations: 0, migrations: 0, markers: 0, runtime_role: false })

  const { bootstrapId, migrations } = await bootstrap(database)
  assert.equal(migrations, MIGRATION_COUNT)
  await using(guarded(database), async (pool) => {
    assert.deepEqual((await pool.query('SELECT environment, bootstrap_id FROM deployment_environment')).rows, [{ environment: 'staging', bootstrap_id: bootstrapId }])
    assert.deepEqual(await verifyRuntimePrivileges(pool), [])
    assert.deepEqual((await pool.query("SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'sf_runtime'")).rows,
      [{ rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false }])
    assert.equal((await pool.query('SELECT checkout_paused FROM store_settings')).rows[0].checkout_paused, false, 'staging keeps the default')
  })
  for (const deployEnv of ['test', 'development', 'production']) await assert.rejects(reachable(database, deployEnv), new RegExp(`marked staging; DEPLOY_ENV is ${deployEnv}`))
  await assert.rejects(bootstrap(database), (error) => error instanceof DatabaseSafetyError && /already marked/.test(error.message), 'a second bootstrap')
  await assert.rejects(using(guarded(database, 'development', { mode: 'bootstrap' }), (pool) => pool.query('SELECT 1')), /only with DEPLOY_ENV=staging or production/)
  await assert.rejects(using(guarded(database, 'production', { mode: 'bootstrap' }), (pool) => pool.query('SELECT 1')), /already marked/)
})

test('production bootstraps the same way (WP4): its own marker, the same runtime role, matrix and timeouts', async () => {
  const database = await freshDatabase()
  await assert.rejects(reachable(database, 'production'), /Production requires a database bootstrapped and marked as production/)
  await using(guarded(database, 'production', { mode: 'bootstrap' }), (pool) => bootstrapEnvironment({ pool, database, environment: 'production', logger: silent }))
  await reachable(database, 'production')
  await assert.rejects(reachable(database, 'staging'), /marked production; DEPLOY_ENV is staging/)
  assert.deepEqual(await raw(database, (db) => verifyRuntimePrivileges(db)), [])
  const settings = await raw(database, async (db) => (await db.query("SELECT setconfig FROM pg_db_role_setting WHERE setrole = 'sf_runtime'::regrole AND setdatabase = 0")).rows[0].setconfig.sort())
  assert.deepEqual(settings, ['idle_in_transaction_session_timeout=60s', 'lock_timeout=5s', 'statement_timeout=15s'])
  assert.equal(await raw(database, async (db) => (await db.query('SELECT checkout_paused FROM store_settings')).rows[0].checkout_paused), true, 'a new production store opens with checkout paused')
  await assert.rejects(using(guarded(database, 'production', { mode: 'bootstrap' }), (pool) => pool.query('SELECT 1')), /already marked/)
  await assert.rejects(bootstrapEnvironment({ pool: null, database, environment: 'development', logger: silent }), /Bootstrap builds only a staging or production database/)
})

test('bootstrap refuses anything but a fresh, empty database or a clean runtime role, and changes nothing', async () => {
  const cases = [
    ['CREATE TABLE leftover (id integer)', /unexpected relation leftover/],
    ['CREATE SCHEMA extra', /unexpected schema extra/],
    ['CREATE EXTENSION pgcrypto', /unexpected extension pgcrypto/],
    ["CREATE FUNCTION helper() RETURNS integer LANGUAGE sql AS 'SELECT 1'", /unexpected function helper/],
    ["CREATE TYPE mood AS ENUM ('calm')", /unexpected type mood/],
    ['ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO PUBLIC', /1 default privilege\(s\) grant to sf_runtime or PUBLIC/],
    ['CREATE ROLE sf_runtime LOGIN CREATEDB', /role sf_runtime has CREATEDB/],
    ['CREATE ROLE sf_runtime NOLOGIN', /role sf_runtime cannot log in/],
    ['CREATE ROLE sf_drift_group; CREATE ROLE sf_runtime LOGIN IN ROLE sf_drift_group', /role sf_runtime is a member of sf_drift_group/],
  ]
  for (const [setup, expected] of cases) {
    const database = await freshDatabase()
    await raw(database, (db) => db.query(setup))
    const before = await state(database)
    await assert.rejects(bootstrap(database), (error) => error instanceof BootstrapError && expected.test(error.message), setup)
    assert.deepEqual(await state(database), before, setup)
    for (const name of created.splice(0)) await operator.query(`DROP DATABASE ${name}`)
    await operator.query('DROP ROLE IF EXISTS sf_runtime; DROP ROLE IF EXISTS sf_drift_group')
  }

  // Ownership anywhere in the cluster counts, not only in the target.
  const elsewhere = await freshDatabase()
  await operator.query('CREATE ROLE sf_runtime LOGIN; GRANT sf_runtime TO sf_operator WITH INHERIT TRUE, SET TRUE')
  // A new owner needs CREATE on the schema.
  await raw(elsewhere, (db) => db.query('GRANT CREATE ON SCHEMA public TO sf_runtime; CREATE TABLE stray (id integer); ALTER TABLE stray OWNER TO sf_runtime'))
  await assert.rejects(bootstrap(await freshDatabase()), /role sf_runtime owns 1 object\(s\)/)
})

test('the operator must retype the endpoint and database, and use the direct host', () => {
  const url = 'postgresql://neondb_owner:pw@ep-calm-sun-123456.eu-central-1.aws.neon.tech/neondb?sslmode=verify-full'
  confirmTarget(url, { endpoint: ' ep-calm-sun-123456 ', database: 'neondb' })
  for (const typed of [{ endpoint: 'ep-calm-sun-654321', database: 'neondb' }, { endpoint: 'ep-calm-sun-123456', database: 'neondb2' }, { endpoint: '', database: '' }]) {
    assert.throws(() => confirmTarget(url, typed), BootstrapError)
  }
  assertDirectHost(url)
  assert.throws(() => assertDirectHost(url.replace('ep-calm-sun-123456.', 'ep-calm-sun-123456-pooler.')), /direct \(non-pooler\)/)
})

test('a failed migration leaves the database unmarked: staging refuses it and a re-run is refused', async () => {
  const database = await freshDatabase()
  const directory = await migrationsWith({ '999_broken.sql': 'SELECT 1 / 0;\n' })
  try {
    await assert.rejects(bootstrap(database, { directory }), (error) => error.code === '22012')
  } finally { await rm(directory, { recursive: true, force: true }) }
  assert.deepEqual(await unmarked(database), { migrations: MIGRATION_COUNT, markers: 0, runtime_role: false })
  await assert.rejects(reachable(database, 'staging'), /Staging requires a database bootstrapped/)
  await assert.rejects(bootstrap(database), (error) => error instanceof BootstrapError && /not a fresh, empty database/.test(error.message))
})

test('a failure inside the final transaction rolls back the role, every grant and the marker', async () => {
  const { brands, ...withoutBrands } = RUNTIME_PRIVILEGES.tables
  assert.ok(brands)
  const failures = [
    [{ ...RUNTIME_PRIVILEGES, tables: { ...RUNTIME_PRIVILEGES.tables, ghost_table: ['SELECT'] } }, (error) => error.code === '42P01'],
    [{ ...RUNTIME_PRIVILEGES, tables: withoutBrands }, (error) => error instanceof BootstrapError && /relation brands is not in the runtime privilege matrix/.test(error.message)],
  ]
  for (const [privileges, expected] of failures) {
    const database = await freshDatabase()
    await assert.rejects(bootstrap(database, { privileges }), expected)
    assert.deepEqual(await unmarked(database), { migrations: MIGRATION_COUNT, markers: 0, runtime_role: false })
    // REVOKE ... FROM PUBLIC rolled back too: PUBLIC keeps CREATE-free defaults only, and nothing was granted.
    await raw(database, async (db) => assert.equal((await db.query("SELECT count(*)::int AS n FROM information_schema.role_table_grants WHERE grantee IN ('sf_runtime', 'PUBLIC')")).rows[0].n, 0))
  }
})

test('verify catches every privilege drift; reconcile repairs grants; ownership, membership and default privileges stay refused', async () => {
  const database = await freshDatabase()
  await bootstrap(database)
  const verify = () => raw(database, (db) => verifyRuntimePrivileges(db))
  const reconcile = () => using(new pg.Pool({ connectionString: operatorUrl(database), max: 1 }), (db) => withTransaction(db, (client) => reconcileRuntimePrivileges(client)))

  const repairable = [
    ['GRANT DELETE ON payment_transactions TO sf_runtime', 'sf_runtime has DELETE on payment_transactions'],
    ['GRANT TRUNCATE ON payment_transactions TO sf_runtime', 'sf_runtime has TRUNCATE on payment_transactions'],
    ['GRANT UPDATE ON order_items TO PUBLIC', 'sf_runtime has UPDATE on order_items'],
    ['GRANT UPDATE (amount_cents) ON payment_transactions TO sf_runtime', 'sf_runtime has UPDATE on payment_transactions (column grant)'],
    ['GRANT SELECT ON schema_migrations TO sf_runtime', 'sf_runtime has SELECT on schema_migrations'],
    ['GRANT UPDATE ON SEQUENCE order_number_seq TO sf_runtime', 'sf_runtime has UPDATE on order_number_seq'],
    ['GRANT USAGE ON SEQUENCE orders_id_seq TO sf_runtime', 'sf_runtime has USAGE on orders_id_seq'],
    ['GRANT CREATE ON SCHEMA public TO sf_runtime', 'sf_runtime has CREATE on schema public'],
    [`GRANT CREATE ON DATABASE ${database} TO PUBLIC`, 'sf_runtime has CREATE on the database'],
    ['REVOKE SELECT ON brands FROM sf_runtime', 'sf_runtime lacks SELECT on brands'],
    ['REVOKE USAGE ON SEQUENCE order_number_seq FROM sf_runtime', 'sf_runtime lacks USAGE on order_number_seq'],
    // Grant options: the role may hold exactly its rights, never the power to hand them on.
    ['GRANT SELECT ON brands TO sf_runtime WITH GRANT OPTION', 'sf_runtime can grant SELECT on brands'],
    ['GRANT UPDATE (amount_cents) ON payment_transactions TO sf_runtime WITH GRANT OPTION', 'sf_runtime can grant UPDATE on payment_transactions (column grant)'],
    ['GRANT SELECT (status) ON orders TO sf_runtime WITH GRANT OPTION', 'sf_runtime can grant SELECT on orders (column grant)'],
    ['GRANT USAGE ON SEQUENCE order_number_seq TO sf_runtime WITH GRANT OPTION', 'sf_runtime can grant USAGE on order_number_seq'],
    ['GRANT USAGE ON SCHEMA public TO sf_runtime WITH GRANT OPTION', 'sf_runtime can grant USAGE on schema public'],
    [`GRANT CONNECT ON DATABASE ${database} TO sf_runtime WITH GRANT OPTION`, 'sf_runtime can grant CONNECT or TEMPORARY on the database'],
    ['GRANT EXECUTE ON FUNCTION set_updated_at() TO sf_runtime WITH GRANT OPTION', 'sf_runtime can grant EXECUTE on function set_updated_at'],
    // The 022 helper: the role must be able to call it, whatever happens to PUBLIC's default.
    ['REVOKE EXECUTE ON FUNCTION order_contact_email(text) FROM PUBLIC, sf_runtime', 'sf_runtime lacks EXECUTE on function order_contact_email'],
    // Role settings (WP4): the timeouts exactly, nothing else, no override for this database.
    ["ALTER ROLE sf_runtime SET statement_timeout = '0'", 'role sf_runtime statement_timeout is 0, not 15s'],
    ['ALTER ROLE sf_runtime RESET lock_timeout', 'role sf_runtime lock_timeout is unset, not 5s'],
    ["ALTER ROLE sf_runtime SET search_path = 'evil, public'", 'role sf_runtime has an unexpected setting search_path'],
    [`ALTER ROLE sf_runtime IN DATABASE ${database} SET statement_timeout = '0'`, 'role sf_runtime has a per-database setting override'],
  ]
  for (const [drift, expected] of repairable) {
    await raw(database, (db) => db.query(drift))
    assert.ok((await verify()).includes(expected), `${drift} -> ${JSON.stringify(await verify())}`)
    await reconcile()
    assert.deepEqual(await verify(), [], `reconcile repairs: ${drift}`)
  }

  // A grant option the role actually used: reconcile removes the role's right and, by CASCADE, what it handed on.
  await raw(database, (db) => db.query(`GRANT SELECT ON brands TO sf_runtime WITH GRANT OPTION; CREATE ROLE sf_drift_group;
    GRANT sf_runtime TO sf_operator WITH INHERIT FALSE, SET TRUE; SET ROLE sf_runtime; GRANT SELECT ON brands TO sf_drift_group; RESET ROLE;
    REVOKE sf_runtime FROM sf_operator`))
  const delegated = () => raw(database, async (db) => (await db.query("SELECT has_table_privilege('sf_drift_group', 'brands', 'SELECT') AS value")).rows[0].value)
  assert.equal(await delegated(), true)
  assert.ok((await verify()).includes('sf_runtime can grant SELECT on brands'))
  await reconcile()
  assert.deepEqual(await verify(), [])
  assert.equal(await delegated(), false, 'the onward grant went with it')
  await operator.query('DROP ROLE sf_drift_group')

  const refused = [
    ['GRANT sf_runtime TO sf_operator WITH INHERIT TRUE, SET TRUE; GRANT CREATE ON SCHEMA public TO sf_runtime; ALTER TABLE brands OWNER TO sf_runtime', 'role sf_runtime owns 2 object(s)', // the table and its identity sequence
      'ALTER TABLE brands OWNER TO sf_operator; REVOKE sf_runtime FROM sf_operator'],
    ['CREATE ROLE sf_drift_group; GRANT sf_drift_group TO sf_runtime', 'role sf_runtime is a member of sf_drift_group', 'DROP ROLE sf_drift_group'],
    ['ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO sf_runtime', '1 default privilege(s) grant to sf_runtime or PUBLIC',
      'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM sf_runtime'],
    // Functions callable outside a trigger are refused unless listed; a listed helper must stay IMMUTABLE.
    ["CREATE FUNCTION stray() RETURNS integer LANGUAGE sql AS 'SELECT 1'", 'function stray is not a trigger function or a listed helper', 'DROP FUNCTION stray()'],
    ['ALTER FUNCTION order_contact_email(text) VOLATILE', 'helper function order_contact_email is not IMMUTABLE', 'ALTER FUNCTION order_contact_email(text) IMMUTABLE'],
  ]
  for (const [drift, expected, undo] of refused) {
    await raw(database, (db) => db.query(drift))
    await reconcile()
    const remaining = await verify()
    assert.ok(remaining.includes(expected), `${drift} survives reconcile: ${JSON.stringify(remaining)}`)
    await assert.rejects(using(guarded(database), (pool) => migrateDeployment({ pool, logger: silent })), (error) => error instanceof MigrationError && error.message.includes(expected))
    await raw(database, (db) => db.query(undo))
    await reconcile()
    assert.deepEqual(await verify(), [], `clean after undoing: ${drift}`)
  }
})

test('staging migrate: refuses without the runtime role, keeps applied migrations, and rolls back grants on a difference', async () => {
  const extra = await migrationsWith({ '999_extra_notes.sql': 'CREATE TABLE extra_notes (id integer PRIMARY KEY);\n' })
  try {
    // A staging-marked database whose runtime role is missing: nothing runs.
    const roleless = await freshDatabase()
    await raw(roleless, async (db) => {
      await runMigrations({ pool: db, logger: silent })
      await db.query("INSERT INTO deployment_environment (environment, bootstrap_id) VALUES ('staging', gen_random_uuid())")
    })
    await assert.rejects(using(guarded(roleless), (pool) => migrateDeployment({ pool, directory: extra, logger: silent })), /Role sf_runtime does not exist/)
    assert.equal((await state(roleless)).migrations, MIGRATION_COUNT)

    const database = await freshDatabase()
    await bootstrap(database)
    await raw(database, (db) => db.query('GRANT DELETE ON payment_transactions TO sf_runtime'))
    await assert.rejects(using(guarded(database), (pool) => migrateDeployment({ pool, directory: extra, logger: silent })),
      (error) => error instanceof MigrationError && /relation extra_notes is not in the runtime privilege matrix/.test(error.message))
    assert.equal((await state(database)).migrations, MIGRATION_COUNT + 1, 'the migration itself stays applied')
    assert.ok((await raw(database, (db) => verifyRuntimePrivileges(db))).includes('sf_runtime has DELETE on payment_transactions'), 'the grant transaction rolled back')

    const privileges = { ...RUNTIME_PRIVILEGES, tables: { ...RUNTIME_PRIVILEGES.tables, extra_notes: ['SELECT'] } }
    assert.equal(await using(guarded(database), (pool) => migrateDeployment({ pool, directory: extra, logger: silent, privileges })), 0)
    assert.deepEqual(await raw(database, (db) => verifyRuntimePrivileges(db, { privileges })), [])
  } finally { await rm(extra, { recursive: true, force: true }) }
})

test('only the bootstrap script writes the marker', async () => {
  const root = new URL('../', import.meta.url)
  const writers = []
  for (const file of (await readdir(root, { recursive: true })).filter((name) => /\.(js|sql)$/.test(name) && !name.startsWith(`tests${path.sep}`))) {
    for (const line of (await readFile(new URL(file.replaceAll(path.sep, '/'), root), 'utf8')).split('\n')) {
      if (/INSERT\s+INTO\s+(public\.)?deployment_environment/i.test(line)) writers.push([file, line.trim()])
    }
  }
  assert.deepEqual(writers.map(([file]) => file).sort(), [path.join('scripts', 'bootstrap-environment.js'), path.join('scripts', 'verify-runtime-role.js')])
  assert.match(writers.find(([file]) => file.endsWith('verify-runtime-role.js'))[1], /WHERE false/, 'the acceptance check only proves the insert is refused')
})
