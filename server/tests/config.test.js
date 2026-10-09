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
    loadConfig({ ...SAFE_ENV, NODE_ENV: 'production', APP_ORIGIN: 'https://admin.example.com' }).appOrigin,
    'https://admin.example.com',
  )
})
