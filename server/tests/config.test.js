import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { ConfigError, loadConfig } from '../config.js'

const SAFE_ENV = {
  NODE_ENV: 'test',
  APP_ORIGIN: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://sf_dev:local-only@localhost:5432/special_finds_dev',
  TEST_DATABASE_URL: 'postgresql://sf_test:local-only@localhost:5432/special_finds_test',
  PORT: '3000',
  PG_POOL_MAX: '4',
}

test('test configuration uses only TEST_DATABASE_URL', () => {
  const config = loadConfig(SAFE_ENV)
  assert.equal(config.databaseUrl, new URL(SAFE_ENV.TEST_DATABASE_URL).href)
  assert.equal(config.pgPoolMax, 4)
  assert.equal(config.mediaDir, path.resolve('server/uploads'))
  assert.equal(config.mediaBaseUrl, '/media')
})

test('media configuration accepts a local directory and only a safe URL path', () => {
  const config = loadConfig({ ...SAFE_ENV, MEDIA_DIR: 'tmp/media-test', MEDIA_BASE_URL: '/assets/media/' })
  assert.equal(config.mediaDir, path.resolve('tmp/media-test'))
  assert.equal(config.mediaBaseUrl, '/assets/media')
  for (const mediaBaseUrl of ['https://cdn.example.com/media', '../media', '/media/../private', '//server/share']) {
    assert.throws(() => loadConfig({ ...SAFE_ENV, MEDIA_BASE_URL: mediaBaseUrl }), /MEDIA_BASE_URL/)
  }
})

test('test configuration requires TEST_DATABASE_URL', () => {
  assert.throws(() => loadConfig({ ...SAFE_ENV, TEST_DATABASE_URL: '' }), ConfigError)
})

test('test configuration rejects the development database', () => {
  assert.throws(
    () => loadConfig({ ...SAFE_ENV, TEST_DATABASE_URL: SAFE_ENV.DATABASE_URL }),
    /different database/,
  )
})

test('test configuration requires a database name ending in _test', () => {
  assert.throws(
    () => loadConfig({ ...SAFE_ENV, TEST_DATABASE_URL: 'postgresql://sf_test:local-only@localhost:5432/special_finds_staging' }),
    /ends in _test/,
  )
})

test('production requires an HTTPS application origin', () => {
  assert.throws(
    () => loadConfig({ ...SAFE_ENV, NODE_ENV: 'production', APP_ORIGIN: 'http://admin.example.com' }),
    /must use https in production/,
  )
  assert.equal(
    loadConfig({ ...PRODUCTION_ENV, APP_ORIGIN: 'https://admin.example.com' }).appOrigin,
    'https://admin.example.com',
  )
})

// --- Step 8: production configuration contract ---
const PRODUCTION_ENV = {
  NODE_ENV: 'production',
  APP_ORIGIN: 'https://shop.example',
  DATABASE_URL: 'postgresql://sf_app:prod-db-password-xyz@db.example:5432/special_finds?sslmode=verify-full',
  TRUST_PROXY: '1',
  MEDIA_STORAGE: 'local',
  MEDIA_DIR: path.resolve('/srv/special-finds/media'),
  EMAIL_DELIVERY: 'resend',
  RESEND_API_KEY: 're_SECRETKEYabc123',
  RESEND_FROM_EMAIL: 'orders@shop.example',
}

test('a complete production configuration loads with explicit email, storage and proxy settings', () => {
  const config = loadConfig(PRODUCTION_ENV)
  assert.equal(config.nodeEnv, 'production')
  assert.equal(config.trustProxy, 1)
  assert.equal(config.mediaStorage, 'local')
  assert.deepEqual({ ...config.email }, { delivery: 'resend', fromEmail: 'orders@shop.example', fromName: 'Special Finds', from: 'Special Finds <orders@shop.example>' })
  assert.equal(config.email.resendApiKey, 're_SECRETKEYabc123')
  assert.equal(loadConfig({ ...PRODUCTION_ENV, RESEND_FROM_NAME: "Special Finds & Co." }).email.from, 'Special Finds & Co. <orders@shop.example>')
  assert.equal(loadConfig({ ...PRODUCTION_ENV, EMAIL_DELIVERY: 'disabled', RESEND_API_KEY: '' }).email.delivery, 'disabled')
  assert.equal(loadConfig({ ...PRODUCTION_ENV, DATABASE_URL: 'postgresql://sf_app:pw@localhost:5432/special_finds' }).nodeEnv, 'production', 'a local database may skip TLS')
})

test('production refuses to start when a required setting is missing or unsafe', () => {
  const cases = [
    [{ APP_ORIGIN: 'http://shop.example' }, /APP_ORIGIN must use https/],
    [{ APP_ORIGIN: 'https://shop.example/admin' }, /APP_ORIGIN must contain only the origin/],
    [{ APP_ORIGIN: 'not a url' }, /APP_ORIGIN must be a valid URL/],
    [{ DATABASE_URL: '' }, /DATABASE_URL is required/],
    [{ DATABASE_URL: 'mysql://x@db.example/special_finds' }, /DATABASE_URL must use postgres/],
    [{ DATABASE_URL: 'postgresql://u:p@db.example:5432/special_finds_test?sslmode=verify-full' }, /development or test database/],
    [{ DATABASE_URL: 'postgresql://u:p@db.example:5432/special_finds_dev?sslmode=verify-full' }, /development or test database/],
    [{ DATABASE_URL: 'postgresql://u:p@db.example:5432/special_finds' }, /sslmode=verify-full/],
    [{ DATABASE_URL: 'postgresql://u:p@db.example:5432/special_finds?sslmode=disable' }, /sslmode=verify-full/],
    [{ DATABASE_URL: 'postgresql://u:p@db.example:5432/special_finds?sslmode=no-verify' }, /sslmode=verify-full/],
    [{ TRUST_PROXY: '' }, /TRUST_PROXY must be set explicitly/],
    [{ TRUST_PROXY: 'true' }, /TRUST_PROXY must be a whole number/],
    [{ TRUST_PROXY: '9' }, /TRUST_PROXY must be a whole number/],
    [{ MEDIA_STORAGE: '' }, /MEDIA_STORAGE must be set explicitly/],
    [{ MEDIA_STORAGE: 's3' }, /MEDIA_STORAGE must be one of: local/],
    [{ MEDIA_DIR: '' }, /MEDIA_DIR must be an absolute path/],
    [{ MEDIA_DIR: 'server/uploads' }, /MEDIA_DIR must be an absolute path/],
    [{ EMAIL_DELIVERY: '' }, /EMAIL_DELIVERY must be set explicitly/],
    [{ EMAIL_DELIVERY: 'smtp' }, /EMAIL_DELIVERY must be one of: disabled, resend/],
    [{ RESEND_API_KEY: '' }, /RESEND_API_KEY must be a Resend API key/],
    [{ RESEND_API_KEY: 'sk_live_abcdefgh' }, /RESEND_API_KEY must be a Resend API key/],
    [{ RESEND_API_KEY: 're_short' }, /RESEND_API_KEY must be a Resend API key/],
    [{ RESEND_FROM_EMAIL: '' }, /RESEND_FROM_EMAIL must be a valid sender/],
    [{ RESEND_FROM_EMAIL: 'orders@localhost' }, /RESEND_FROM_EMAIL must be a valid sender/],
    [{ RESEND_FROM_EMAIL: 'a@b.example\r\nBcc: x@y.example' }, /RESEND_FROM_EMAIL must be a valid sender/],
    [{ RESEND_FROM_NAME: 'Evil <x@y.example>' }, /RESEND_FROM_NAME must be/],
    [{ RESEND_FROM_NAME: 'Special\r\nFinds' }, /RESEND_FROM_NAME must be/],
    [{ RESEND_FROM_NAME: '"Quoted"' }, /RESEND_FROM_NAME must be/],
    [{ RESEND_FROM_NAME: 'x'.repeat(65) }, /RESEND_FROM_NAME must be/],
  ]
  for (const [change, message] of cases) {
    assert.throws(() => loadConfig({ ...PRODUCTION_ENV, ...change }), (error) => error instanceof ConfigError && message.test(error.message), JSON.stringify(change))
  }
})

test('configuration errors and serialisation never reveal secrets', async () => {
  const { inspect } = await import('node:util')
  const config = loadConfig(PRODUCTION_ENV)
  assert.doesNotMatch(JSON.stringify(config), /re_SECRETKEYabc123/)
  assert.doesNotMatch(inspect(config, { depth: 5 }), /re_SECRETKEYabc123/)
  for (const change of [{ RESEND_FROM_EMAIL: 'bad' }, { DATABASE_URL: 'postgresql://u:prod-db-password-xyz@db.example:5432/special_finds_test' }, { RESEND_API_KEY: 'not-a-key-prod-db-password-xyz' }, { TRUST_PROXY: '' }]) {
    try { loadConfig({ ...PRODUCTION_ENV, ...change }); assert.fail('expected a ConfigError') } catch (error) {
      assert.ok(error instanceof ConfigError)
      assert.doesNotMatch(error.message, /SECRETKEY|prod-db-password|not-a-key/)
    }
  }
})

test('development and test need no Resend, proxy or storage settings and default to safe values', () => {
  for (const env of [SAFE_ENV, { ...SAFE_ENV, NODE_ENV: 'development' }]) {
    const config = loadConfig(env)
    assert.deepEqual({ ...config.email }, { delivery: 'disabled' })
    assert.equal(config.email.resendApiKey, undefined)
    assert.equal(config.trustProxy, 0)
    assert.equal(config.mediaStorage, 'local')
  }
  assert.throws(() => loadConfig({ ...SAFE_ENV, EMAIL_DELIVERY: 'resend' }), /RESEND_API_KEY/, 'enabling Resend outside production still needs a key')
})
