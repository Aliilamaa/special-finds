import assert from 'node:assert/strict'
import test from 'node:test'
import { assertResetDatabase, assertTestDatabase, DatabaseSafetyError, verifyConnection } from '../db/safety.js'
import { refusedProbe } from '../scripts/verify-runtime-role.js'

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
function connection({ database = 'neondb', login = 'sf_runtime', markerTable = true, marker = null, tls = { encrypted: true, authorized: true } } = {}) {
  const queries = []
  return {
    queries,
    connection: { stream: tls },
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

// R19 as found on Neon (2026-10-23): the client socket was TLS 1.3 with a verified certificate while the server's
// pg_stat_ssl said false (its proxy terminates TLS), so the check reads this side of the connection.
test('staging and production need verified TLS to a remote database, checked before any query; loopback and other environments are exempt', async () => {
  const plain = { encrypted: false, authorized: false }
  for (const env of ['staging', 'production']) {
    for (const mode of ['ordinary', 'bootstrap']) {
      for (const tls of [plain, { encrypted: true, authorized: false }, null]) {
        const client = connection({ marker: mode === 'bootstrap' ? null : env, tls })
        await assert.rejects(guard(client, env, mode), (error) => error instanceof DatabaseSafetyError && /not TLS with a verified certificate/.test(error.message) && !/secret-pw/.test(error.message))
        assert.equal(client.queries.length, 0, 'refused before any statement')
      }
    }
  }
  const local = (env) => verifyConnection(connection({ marker: env, tls: plain }), { databaseUrl: 'postgresql://sf_runtime:pw@127.0.0.1:5432/neondb', deployEnv: env })
  await local('staging')
  await local('production')
  for (const env of ['development', 'test']) await guard(connection({ tls: plain }), env)
})

test('runtime acceptance counts a probe as refused only for insufficient privilege or Neon\'s exact neon_superuser refusal', () => {
  assert.equal(refusedProbe({ code: '42501', message: 'permission denied to set role "neondb_owner"' }), true)
  assert.equal(refusedProbe({ code: 'XX000', message: 'It is not allowed to change role to neon_superuser' }), true)
  for (const other of [{ code: 'allowed' }, { code: 'XX000', message: 'some other internal error' }, { code: '0A000', message: 'It is not allowed to change role to neon_superuser' }, { code: '42P01', message: 'relation does not exist' }]) {
    assert.equal(refusedProbe(other), false, JSON.stringify(other))
  }
})

test('bootstrap mode needs DEPLOY_ENV=staging or production and an unmarked database', async () => {
  await guard(connection({ markerTable: false }), 'staging', 'bootstrap')
  await guard(connection(), 'staging', 'bootstrap')
  await assert.rejects(guard(connection({ marker: 'staging' }), 'staging', 'bootstrap'), /already marked/)
  await guard(connection(), 'production', 'bootstrap')
  for (const env of ['development', 'test']) await assert.rejects(guard(connection(), env, 'bootstrap'), /only with DEPLOY_ENV=staging or production/)
  await assert.rejects(guard(connection({ login: 'neondb_owner' }), 'staging', 'bootstrap'), /does not match/)
})
