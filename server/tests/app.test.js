import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'

const silent = { error() {} }
let pool
let server
let baseUrl

before(async () => {
  const config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  const app = createApp({ db: pool, config, logger: silent })
  server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  if (pool) await pool.end()
})

test('GET /api/v1/health verifies PostgreSQL', async () => {
  const response = await fetch(`${baseUrl}/api/v1/health`)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { status: 'ok', database: 'ok' })
  assert.equal(response.headers.get('x-powered-by'), null)
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
})

test('unknown API route returns the standard error shape', async () => {
  const response = await fetch(`${baseUrl}/api/v1/unknown`)
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), {
    error: {
      code: 'not_found',
      message: 'No route exists for GET /api/v1/unknown.',
    },
  })
})
