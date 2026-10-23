import assert from 'node:assert/strict'
import test from 'node:test'
import { assertResetDatabase, assertTestDatabase, DatabaseSafetyError, verifyConnection } from '../db/safety.js'

const database = (name) => ({
  async query(sql) {
    assert.equal(sql, 'SELECT current_database() AS name')
    return { rows: [{ name }] }
  },
})

test('destructive test guard accepts only a _test database', async () => {
  assert.equal(await assertTestDatabase(database('special_finds_test')), 'special_finds_test')
  await assert.rejects(() => assertTestDatabase(database('special_finds_dev')), DatabaseSafetyError)
})

test('reset guard accepts only dev/test names and always refuses production', async () => {
  assert.equal(await assertResetDatabase(database('special_finds_dev'), 'development'), 'special_finds_dev')
  await assert.rejects(() => assertResetDatabase(database('postgres'), 'development'), /_dev or _test/)
  await assert.rejects(() => assertResetDatabase(database('special_finds_test'), 'production'), /disabled in production/)
})

// --- WP1: the per-connection guard (GUARD); the disposable-instance tests repeat the marker cases for real ---
const URL_ = 'postgresql://sf_runtime:secret-pw@db.example:5432/neondb'
function connection({ database = 'neondb', login = 'sf_runtime', markerTable = true, marker = null } = {}) {
  const queries = []
  return {
    queries,
    async query(sql) {
      queries.push(sql)
      if (sql.startsWith('SELECT current_database()')) return { rows: [{ database, login, has_marker_table: markerTable }] }
      if (sql === 'SELECT environment FROM public.deployment_environment') return { rows: marker ? [{ environment: marker }] : [] }
      throw new Error(`unexpected query ${sql}`)
    },
  }
}
const guard = (client, deployEnv, mode) => verifyConnection(client, { databaseUrl: URL_, deployEnv, mode })

test('the guard accepts only the database and session user its own URL names', async () => {
  await guard(connection({ marker: 'production' }), 'production')
  for (const wrong of [{ database: 'neondb_other' }, { login: 'neondb_owner' }]) {
    await assert.rejects(guard(connection({ ...wrong, marker: 'production' }), 'production'), (error) => error instanceof DatabaseSafetyError && /does not match/.test(error.message) && !/secret-pw/.test(error.message))
  }
  await assert.rejects(verifyConnection(connection(), { databaseUrl: 'postgresql://db.example/neondb', deployEnv: 'production' }), /must name its user and database/)
})

test('a missing or empty marker table means no marker; the marker must match DEPLOY_ENV; staging and production require one', async () => {
  const missing = connection({ markerTable: false })
  await guard(missing, 'test')
  assert.equal(missing.queries.length, 1, 'a missing table is never referenced')
  for (const unmarked of [connection({ markerTable: false }), connection()]) {
    for (const env of ['development', 'test']) await guard(unmarked, env)
    await assert.rejects(guard(unmarked, 'staging'), /Staging requires a database bootstrapped/)
    await assert.rejects(guard(unmarked, 'production'), /Production requires a database bootstrapped and marked as production/)
  }
  await guard(connection({ marker: 'staging' }), 'staging')
  for (const env of ['production', 'test', 'development']) await assert.rejects(guard(connection({ marker: 'staging' }), env), new RegExp(`marked staging; DEPLOY_ENV is ${env}`))
  await assert.rejects(guard(connection({ marker: 'test' }), 'production'), /marked test/)
  await assert.rejects(guard(connection({ marker: 'production' }), 'staging'), /marked production/)
})

test('bootstrap mode needs DEPLOY_ENV=staging or production and an unmarked database', async () => {
  await guard(connection({ markerTable: false }), 'staging', 'bootstrap')
  await guard(connection(), 'staging', 'bootstrap')
  await assert.rejects(guard(connection({ marker: 'staging' }), 'staging', 'bootstrap'), /already marked/)
  await guard(connection(), 'production', 'bootstrap')
  for (const env of ['development', 'test']) await assert.rejects(guard(connection(), env, 'bootstrap'), /only with DEPLOY_ENV=staging or production/)
  await assert.rejects(guard(connection({ login: 'neondb_owner' }), 'staging', 'bootstrap'), /does not match/)
})
