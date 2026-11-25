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
  assert.equal(config.mediaStagingDir, path.resolve('server/staged-media'))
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
    () => loadConfig({ ...SAFE_ENV, NODE_ENV: 'production', DEPLOY_ENV: 'production', APP_ORIGIN: 'http://admin.example.com' }),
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
  DEPLOY_ENV: 'production',
  APP_ORIGIN: 'https://shop.example',
  DATABASE_URL: 'postgresql://sf_app:prod-db-password-xyz@db.example:5432/special_finds?sslmode=verify-full',
  TRUST_PROXY: '1',
  MEDIA_STORAGE: 'local',
  MEDIA_DIR: path.resolve('/srv/special-finds/media'),
  EMAIL_DELIVERY: 'resend',
  RESEND_API_KEY: 're_SECRETKEYabc123',
  RESEND_FROM_EMAIL: 'orders@shop.example',
}
const R2_ENV = {
  ...PRODUCTION_ENV,
  MEDIA_STORAGE: 'r2',
  MEDIA_DIR: '',
  R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  R2_ACCESS_KEY_ID: 'TESTONLYACCESSKEY1234567890',
  R2_SECRET_ACCESS_KEY: 'test-only-secret-value-1234567890',
  R2_BUCKET_NAME: 'special-finds-media',
  R2_PUBLIC_BASE_URL: 'https://media.specialfindslb.com/',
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

test('R2 configuration is validated, server-only, and does not require a local directory', async () => {
  const { inspect } = await import('node:util')
  const config = loadConfig(R2_ENV)
  assert.equal(config.mediaStorage, 'r2')
  assert.deepEqual({ ...config.r2 }, {
    accountId: R2_ENV.R2_ACCOUNT_ID,
    bucketName: 'special-finds-media',
    publicBaseUrl: 'https://media.specialfindslb.com',
  })
  assert.equal(config.r2.accessKeyId, R2_ENV.R2_ACCESS_KEY_ID)
  assert.equal(config.r2.secretAccessKey, R2_ENV.R2_SECRET_ACCESS_KEY)
  assert.doesNotMatch(JSON.stringify(config), /TESTONLYACCESSKEY|test-only-secret/)
  assert.doesNotMatch(inspect(config, { depth: 5 }), /TESTONLYACCESSKEY|test-only-secret/)
})

test('R2 mode fails closed when any required setting is missing or malformed', () => {
  const cases = [
    [{ R2_ACCOUNT_ID: '' }, /R2_ACCOUNT_ID is required/],
    [{ R2_ACCOUNT_ID: 'not-an-account' }, /R2_ACCOUNT_ID must be/],
    [{ R2_ACCESS_KEY_ID: '' }, /R2_ACCESS_KEY_ID is required/],
    [{ R2_SECRET_ACCESS_KEY: '' }, /R2_SECRET_ACCESS_KEY is required/],
    [{ R2_BUCKET_NAME: '' }, /R2_BUCKET_NAME is required/],
    [{ R2_BUCKET_NAME: '../bucket' }, /R2_BUCKET_NAME must be/],
    [{ R2_PUBLIC_BASE_URL: '' }, /R2_PUBLIC_BASE_URL is required/],
    [{ R2_PUBLIC_BASE_URL: 'http://media.specialfindslb.com' }, /R2_PUBLIC_BASE_URL must use https/],
    [{ R2_PUBLIC_BASE_URL: 'https://user:password@media.specialfindslb.com' }, /R2_PUBLIC_BASE_URL must not contain credentials/],
    [{ R2_PUBLIC_BASE_URL: 'https://media.specialfindslb.com/?token=secret' }, /R2_PUBLIC_BASE_URL must not contain credentials/],
  ]
  for (const [change, expected] of cases) {
    assert.throws(() => loadConfig({ ...R2_ENV, ...change }), (error) => error instanceof ConfigError && expected.test(error.message), JSON.stringify(change))
  }
})

test('private R2 staging config is optional, complete as a set, server-only, and separate from permanent media', async () => {
  const { inspect } = await import('node:util')
  const staging = {
    R2_STAGING_BUCKET_NAME: 'special-finds-quarantine-dev',
    R2_STAGING_ACCESS_KEY_ID: 'STAGINGACCESSKEY1234567890',
    R2_STAGING_SECRET_ACCESS_KEY: 'private-staging-secret-1234567890',
  }
  const config = loadConfig({ ...R2_ENV, ...staging })
  assert.equal(config.r2Staging.bucketName, staging.R2_STAGING_BUCKET_NAME)
  assert.equal(config.r2Staging.accessKeyId, staging.R2_STAGING_ACCESS_KEY_ID)
  assert.equal(config.r2Staging.secretAccessKey, staging.R2_STAGING_SECRET_ACCESS_KEY)
  assert.doesNotMatch(JSON.stringify(config), /STAGINGACCESSKEY|private-staging-secret/)
  assert.doesNotMatch(inspect(config, { depth: 5 }), /STAGINGACCESSKEY|private-staging-secret/)
  assert.throws(() => loadConfig({ ...R2_ENV, R2_STAGING_BUCKET_NAME: staging.R2_STAGING_BUCKET_NAME }), /requires its bucket, access key ID, and secret access key together/)
  assert.throws(() => loadConfig({ ...R2_ENV, ...staging, R2_STAGING_BUCKET_NAME: R2_ENV.R2_BUCKET_NAME }), /separate valid bucket/)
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
    [{ MEDIA_STORAGE: 's3' }, /MEDIA_STORAGE must be one of: local, r2/],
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

test('a pasted DATABASE_URL with a NAME= prefix, quotes or a command around it says so, without echoing the value', () => {
  const url = 'postgresql://sf_backup:pasted-password-xyz@db.example:5432/special_finds?sslmode=verify-full'
  for (const [value, hint] of [
    [`DATABASE_URL=${url}`, /without "DATABASE_URL="/],
    [`"${url}"`, /surrounding quotes/],
    [`'${url}'`, /surrounding quotes/],
    [`psql '${url}`, /contains spaces/],
    ['not a url', /contains spaces/],
  ]) {
    assert.throws(() => loadConfig({ ...PRODUCTION_ENV, DATABASE_URL: value }), (error) => error instanceof ConfigError
      && /^DATABASE_URL must be a valid URL\./.test(error.message) && hint.test(error.message) && !/pasted-password|sf_backup|db\.example/.test(error.message), value.slice(0, 14))
  }
  assert.doesNotThrow(() => loadConfig({ ...PRODUCTION_ENV, DATABASE_URL: `${url}\n` }), 'surrounding whitespace is still trimmed')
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

// --- WP1: explicit deployment identity (CONFIG) ---
const STAGING_ENV = {
  NODE_ENV: 'production',
  DEPLOY_ENV: 'staging',
  APP_ORIGIN: 'https://staging.special-finds.invalid',
  DATABASE_URL: 'postgresql://sf_runtime:staging-db-password-xyz@ep-staging-1.eu-central-1.aws.neon.tech/neondb?sslmode=verify-full',
  DATABASE_ALLOWED_HOSTS: 'ep-staging-1.eu-central-1.aws.neon.tech',
  TRUST_PROXY: '1',
  ...Object.fromEntries(Object.entries(R2_ENV).filter(([name]) => name.startsWith('R2_'))),
  MEDIA_STORAGE: 'r2',
  R2_BUCKET_NAME: 'special-finds-media-staging',
  R2_PUBLIC_BASE_URL: 'https://media.staging.special-finds.invalid',
  EMAIL_DELIVERY: 'sink',
}

test('a complete staging configuration loads with the sink and no Resend key; production is unchanged', () => {
  const staging = loadConfig(STAGING_ENV)
  assert.deepEqual([staging.nodeEnv, staging.deployEnv, staging.email.delivery, staging.email.resendApiKey], ['production', 'staging', 'sink', undefined])
  assert.equal(loadConfig({ ...STAGING_ENV, EMAIL_DELIVERY: 'disabled' }).email.delivery, 'disabled')
  assert.equal(loadConfig({ ...STAGING_ENV, DATABASE_ALLOWED_HOSTS: ' Other.example , EP-STAGING-1.eu-central-1.aws.neon.tech ' }).deployEnv, 'staging')
  assert.equal(loadConfig(PRODUCTION_ENV).deployEnv, 'production')
  assert.deepEqual({ ...loadConfig(PRODUCTION_ENV).email }, { delivery: 'resend', fromEmail: 'orders@shop.example', fromName: 'Special Finds', from: 'Special Finds <orders@shop.example>' })
  assert.equal(loadConfig(SAFE_ENV).deployEnv, 'test', 'development and test default to their NODE_ENV')
  assert.equal(loadConfig({ ...SAFE_ENV, NODE_ENV: 'development' }).deployEnv, 'development')
})

test('outside production, Resend delivers only to an exact allowlist from a non-production sender', () => {
  const resend = { EMAIL_DELIVERY: 'resend', RESEND_API_KEY: 're_STAGINGkey123456', RESEND_FROM_EMAIL: 'qa@staging-mail.example', EMAIL_RECIPIENT_ALLOWLIST: ' Owner@Example.com, qa@example.com ' }
  for (const env of [{ ...STAGING_ENV, ...resend }, { ...SAFE_ENV, ...resend }]) {
    assert.deepEqual(loadConfig(env).email.recipientAllowlist, ['owner@example.com', 'qa@example.com'])
  }
  assert.equal(loadConfig({ ...STAGING_ENV, ...resend, RESEND_FROM_EMAIL: 'qa@staging.specialfindslb.com' }).email.fromEmail, 'qa@staging.specialfindslb.com', 'a staging sending subdomain is not production')
})

test('every unsafe deployment combination refuses to start, naming no secret', () => {
  const cases = [
    [PRODUCTION_ENV, { DEPLOY_ENV: '' }, /DEPLOY_ENV must be set explicitly in production/],
    [PRODUCTION_ENV, { DEPLOY_ENV: 'prod' }, /DEPLOY_ENV must be one of/],
    [PRODUCTION_ENV, { DEPLOY_ENV: 'development' }, /DEPLOY_ENV=development requires NODE_ENV=development/],
    [SAFE_ENV, { DEPLOY_ENV: 'staging' }, /DEPLOY_ENV=staging requires NODE_ENV=production/],
    [SAFE_ENV, { DEPLOY_ENV: 'production' }, /DEPLOY_ENV=production requires NODE_ENV=production/],
    [{ ...SAFE_ENV, NODE_ENV: 'development' }, { DEPLOY_ENV: 'test' }, /DEPLOY_ENV=test requires NODE_ENV=test/],
    // Production resources outside production.
    [STAGING_ENV, { APP_ORIGIN: 'https://specialfindslb.com' }, /APP_ORIGIN must not be a production host/],
    [STAGING_ENV, { APP_ORIGIN: 'https://www.specialfindslb.com' }, /APP_ORIGIN must not be a production host/],
    [{ ...SAFE_ENV, NODE_ENV: 'development' }, { APP_ORIGIN: 'https://specialfindslb.com' }, /APP_ORIGIN must not be a production host/],
    [STAGING_ENV, { R2_BUCKET_NAME: 'special-finds-media' }, /must not be production resources/],
    [STAGING_ENV, { R2_BUCKET_NAME: 'special-finds-media-production' }, /must not be production resources/],
    [STAGING_ENV, { R2_PUBLIC_BASE_URL: 'https://media.specialfindslb.com' }, /must not be production resources/],
    [SAFE_ENV, { ...R2_ENV, NODE_ENV: 'test', DEPLOY_ENV: '', DATABASE_URL: SAFE_ENV.DATABASE_URL }, /must not be production resources/],
    // Email.
    [STAGING_ENV, { EMAIL_DELIVERY: 'resend', RESEND_API_KEY: 're_STAGINGkey123456', RESEND_FROM_EMAIL: 'qa@staging-mail.example' }, /EMAIL_RECIPIENT_ALLOWLIST must list/],
    [SAFE_ENV, { EMAIL_DELIVERY: 'resend', RESEND_API_KEY: 're_STAGINGkey123456', RESEND_FROM_EMAIL: 'qa@staging-mail.example' }, /EMAIL_RECIPIENT_ALLOWLIST must list/],
    [STAGING_ENV, { EMAIL_DELIVERY: 'resend', RESEND_API_KEY: 're_STAGINGkey123456', RESEND_FROM_EMAIL: 'qa@staging-mail.example', EMAIL_RECIPIENT_ALLOWLIST: 'owner@example.com, not-an-address' }, /EMAIL_RECIPIENT_ALLOWLIST must list/],
    [STAGING_ENV, { EMAIL_DELIVERY: 'resend', RESEND_API_KEY: 're_STAGINGkey123456', RESEND_FROM_EMAIL: 'orders@specialfindslb.com', EMAIL_RECIPIENT_ALLOWLIST: 'owner@example.com' }, /non-production sender domain/],
    [STAGING_ENV, { RESEND_API_KEY: 're_STAGINGkey123456' }, /RESEND_API_KEY must not be set when EMAIL_DELIVERY=sink/],
    [PRODUCTION_ENV, { EMAIL_DELIVERY: 'sink', RESEND_API_KEY: '' }, /EMAIL_DELIVERY must be one of: disabled, resend/],
    [PRODUCTION_ENV, { EMAIL_RECIPIENT_ALLOWLIST: 'owner@example.com' }, /EMAIL_RECIPIENT_ALLOWLIST must not be set in production/],
    // Database host.
    [STAGING_ENV, { DATABASE_ALLOWED_HOSTS: '' }, /DATABASE_ALLOWED_HOSTS/],
    [STAGING_ENV, { DATABASE_ALLOWED_HOSTS: 'ep-other.eu-central-1.aws.neon.tech' }, /DATABASE_ALLOWED_HOSTS/],
    [STAGING_ENV, { DATABASE_URL: 'postgresql://sf_runtime:staging-db-password-xyz@localhost:5432/neondb', DATABASE_ALLOWED_HOSTS: 'localhost' }, /never loopback/],
    [STAGING_ENV, { DATABASE_URL: 'postgresql://sf_runtime:staging-db-password-xyz@ep-staging-1.eu-central-1.aws.neon.tech/neondb' }, /sslmode/],
    [SAFE_ENV, { TEST_DATABASE_URL: 'postgresql://sf_test:local-only@db.example:5432/special_finds_test' }, /TEST_DATABASE_URL must be on this machine/],
    [{ ...SAFE_ENV, NODE_ENV: 'development' }, { DATABASE_URL: 'postgresql://sf_dev:local-only@ep-staging-1.eu-central-1.aws.neon.tech/special_finds_dev?sslmode=require' }, /DATABASE_URL must be on this machine/],
    // Inherited libpq-style variables would fill in whatever the URL leaves out.
    [STAGING_ENV, { PGPASSWORD: 'staging-db-password-xyz' }, /PGPASSWORD/],
    [PRODUCTION_ENV, { PGHOST: 'db.example', PGSSLMODE: 'disable' }, /PGHOST, PGSSLMODE/],
  ]
  for (const [base, change, expected] of cases) {
    assert.throws(() => loadConfig({ ...base, ...change }), (error) => error instanceof ConfigError && expected.test(error.message) && !/password-xyz|STAGINGkey|local-only/.test(error.message), JSON.stringify(change))
  }
  for (const env of [{ ...SAFE_ENV, PGPASSWORD: 'x' }, { ...SAFE_ENV, NODE_ENV: 'development', DATABASE_URL: 'postgresql://sf_dev:local-only@host.docker.internal:5432/special_finds_dev' }]) {
    assert.doesNotThrow(() => loadConfig(env), 'development and test may inherit PG* variables and reach the host from wrangler dev')
  }
})

test('the shipped example environments load under the deployment rules they document', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parseEnv } = await import('node:util')
  for (const file of ['.env.example', '.dev.vars.example']) {
    const env = parseEnv(await readFile(new URL(`../../${file}`, import.meta.url), 'utf8'))
    const config = loadConfig(env)
    assert.equal(config.deployEnv, 'development', file)
    assert.equal(config.mediaStorage, 'local', file)
  }
})
