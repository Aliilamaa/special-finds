import assert from 'node:assert/strict'
import test from 'node:test'
import { assertResetDatabase, assertTestDatabase, DatabaseSafetyError } from '../db/safety.js'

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
