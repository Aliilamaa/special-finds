import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createLoginRateLimiter } from '../rate-limit/login.js'
import { hashPassword } from '../security/password.js'
import { hashSessionToken } from '../security/session.js'
import { saveAdmin } from '../scripts/create-admin.js'
import { resetTestDatabase } from './database.js'

const silent = { error() {} }
const invalidCredentials = {
  error: { code: 'invalid_credentials', message: 'Invalid username or password.' },
}
const unauthorized = {
  error: { code: 'unauthorized', message: 'Authentication required.' },
}

let config
let pool
let server
let baseUrl
let rateLimiter
let sentEmails
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, timeout = 5_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(25)) if (await check()) return true
  return false
}
// The forgot-password reply comes before the work; every request ends by recording password_reset_requested
// (an issued link also sends its email afterwards).
const resetRequests = async () => (await pool.query("SELECT count(*)::int AS n FROM security_events WHERE event = 'password_reset_requested'")).rows[0].n

async function createTestAdmin({
  username = 'khadija',
  email = 'khadija@example.com',
  password = 'test passphrase 123',
  enabled = true,
} = {}) {
  const passwordHash = await hashPassword(password)
  return (
    await pool.query(
      `INSERT INTO admins (username, email, name, password_hash, is_enabled)
       VALUES ($1, $2, 'Khadija Eldor', $3, $4)
       RETURNING id, username, email, name`,
      [username, email, passwordHash, enabled],
    )
  ).rows[0]
}

async function login({ username = 'khadija', password = 'test passphrase 123', cookie, origin = config.appOrigin } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (origin !== null) headers.Origin = origin
  if (cookie) headers.Cookie = cookie
  return fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ username, password }),
  })
}

function cookieFrom(response) {
  const header = response.headers.get('set-cookie') ?? ''
  const match = header.match(/^sf_admin=([^;]+)/)
  assert.ok(match, 'response should set the development/test Admin cookie')
  return { header: `sf_admin=${match[1]}`, token: match[1], setCookie: header }
}

async function getWithCookie(path, cookie) {
  const headers = cookie ? { Cookie: cookie } : {}
  return fetch(`${baseUrl}${path}`, { headers })
}

async function postLogout(cookie, origin = config.appOrigin) {
  const headers = { 'Content-Type': 'application/json' }
  if (cookie) headers.Cookie = cookie
  if (origin !== null) headers.Origin = origin
  return fetch(`${baseUrl}/api/v1/auth/logout`, { method: 'POST', headers, body: '{}' })
}

async function rawLogin(body, origin = config.appOrigin) {
  const headers = { 'Content-Type': 'application/json' }
  if (origin !== null) headers.Origin = origin
  return fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

async function assertAdminUnauthorized(cookie) {
  assert.equal((await getWithCookie('/api/v1/admin/not-yet-implemented', cookie)).status, 401)
}

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  rateLimiter = createLoginRateLimiter()
  sentEmails = []
  const app = createApp({
    db: pool,
    config,
    logger: silent,
    authRateLimiter: rateLimiter,
    emailTransport: { async send(message) { sentEmails.push(message); return { providerMessageId: 'test-reset' } } },
  })
  server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

beforeEach(async () => {
  rateLimiter.resetAll()
  sentEmails.length = 0
  await resetTestDatabase(pool)
})

async function post(path, body, { cookie, origin = config.appOrigin } = {}) {
  const headers = { 'Content-Type': 'application/json' }
  if (cookie) headers.Cookie = cookie
  if (origin !== null) headers.Origin = origin
  return fetch(`${baseUrl}/api/v1${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
}

async function put(path, body, cookie) {
  return fetch(`${baseUrl}/api/v1${path}`, {
    method: 'PUT',
    headers: { Origin: config.appOrigin, Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  if (pool) await pool.end()
})

test('valid login stores only a token hash, rotates an existing session, and updates last login', async () => {
  const admin = await createTestAdmin()
  const attackerToken = randomBytes(32).toString('base64url')
  await pool.query(
    `INSERT INTO admin_sessions (admin_id, token_hash, last_seen_at, expires_at)
     VALUES ($1, $2, now(), now() + interval '30 days')`,
    [admin.id, hashSessionToken(attackerToken)],
  )

  const response = await login({ username: ' KHADIJA ', cookie: `sf_admin=${attackerToken}` })
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    admin: { id: String(admin.id), username: 'khadija', name: 'Khadija Eldor', email: 'khadija@example.com' },
  })
  const cookie = cookieFrom(response)
  assert.notEqual(cookie.token, attackerToken)
  assert.match(cookie.setCookie, /HttpOnly/)
  assert.match(cookie.setCookie, /SameSite=Strict/)
  assert.doesNotMatch(cookie.setCookie, /Secure/)

  const rows = (await pool.query('SELECT token_hash FROM admin_sessions WHERE admin_id = $1', [admin.id])).rows
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].token_hash, hashSessionToken(cookie.token))
  assert.equal(rows[0].token_hash.includes(Buffer.from(cookie.token)), false)
  assert.ok((await pool.query('SELECT last_login_at FROM admins WHERE id = $1', [admin.id])).rows[0].last_login_at)
})

test('wrong password, unknown username, and disabled Admin share one credential response', async () => {
  await createTestAdmin()
  await createTestAdmin({ username: 'disabled', email: 'disabled@example.com', enabled: false })
  const responses = [
    await login({ password: 'incorrect passphrase' }),
    await login({ username: 'unknown', password: 'incorrect passphrase' }),
    await login({ username: 'disabled' }),
  ]
  for (const response of responses) {
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), invalidCredentials)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('x-frame-options'), 'DENY')
    assert.equal(response.headers.get('x-powered-by'), null)
  }
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM admin_sessions')).rows[0].count, 0)
})

test('username uniqueness is case-insensitive', async () => {
  await createTestAdmin()
  await assert.rejects(
    createTestAdmin({ username: 'KHADIJA', email: 'other@example.com' }),
    (error) => error?.code === '23505' && error?.constraint === 'admins_username_unique',
  )
})

test('an enabled Admin cannot exist without a valid username', async () => {
  const passwordHash = await hashPassword('test passphrase 123')
  await assert.rejects(
    pool.query(
      `INSERT INTO admins (email, name, password_hash, is_enabled)
       VALUES ('legacy@example.com', 'Legacy Admin', $1, true)`,
      [passwordHash],
    ),
    (error) => error?.code === '23514' && error?.constraint === 'admins_enabled_username_check',
  )
})

test('valid sessions reach /auth/me and the centrally protected Admin router', async () => {
  await createTestAdmin()
  const cookie = cookieFrom(await login()).header
  const me = await getWithCookie('/api/v1/auth/me', cookie)
  assert.equal(me.status, 200)
  assert.deepEqual(await me.json(), {
    admin: { id: '1', username: 'khadija', name: 'Khadija Eldor', email: 'khadija@example.com' },
  })
  assert.equal((await getWithCookie('/api/v1/admin/not-yet-implemented', cookie)).status, 404)
  assert.equal((await getWithCookie('/api/v1/admin/not-yet-implemented')).status, 401)
})

test('missing, random, malformed, revoked, hard-expired, idle-expired, and disabled sessions fail closed', async () => {
  const admin = await createTestAdmin()
  assert.deepEqual(await (await getWithCookie('/api/v1/auth/me')).json(), unauthorized)
  await assertAdminUnauthorized()
  const randomCookie = `sf_admin=${randomBytes(32).toString('base64url')}`
  assert.deepEqual(
    await (await getWithCookie('/api/v1/auth/me', randomCookie)).json(),
    unauthorized,
  )
  await assertAdminUnauthorized(randomCookie)
  assert.deepEqual(await (await getWithCookie('/api/v1/auth/me', 'sf_admin=%%%')).json(), unauthorized)
  await assertAdminUnauthorized('sf_admin=%%%')

  let cookie = cookieFrom(await login()).header
  await pool.query('DELETE FROM admin_sessions')
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401)
  await assertAdminUnauthorized(cookie)

  cookie = cookieFrom(await login()).header
  await pool.query(
    `UPDATE admin_sessions
     SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day'`,
  )
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401)
  await assertAdminUnauthorized(cookie)

  cookie = cookieFrom(await login()).header
  await pool.query("UPDATE admin_sessions SET last_seen_at = now() - interval '8 days'")
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401)
  await assertAdminUnauthorized(cookie)

  cookie = cookieFrom(await login()).header
  await pool.query('UPDATE admins SET is_enabled = false WHERE id = $1', [admin.id])
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401)
  await assertAdminUnauthorized(cookie)
})

test('near-boundary sessions remain valid but expired sessions cannot be refreshed', async () => {
  await createTestAdmin()
  let cookie = cookieFrom(await login()).header
  assert.ok((await pool.query("SELECT expires_at - created_at <= interval '6 hours 1 second' AS ok FROM admin_sessions")).rows[0].ok, 'stored expiry: 6 h')
  await pool.query("UPDATE admin_sessions SET last_seen_at = now() - interval '59 minutes'") // idle limit: 1 h (owner decision 2026-10-25)
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 200)
  await pool.query("UPDATE admin_sessions SET last_seen_at = now() - interval '61 minutes'")
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401, 'idle past 1 h')

  // Absolute limit: 6 h from sign-in however active the session is, read from created_at, so a session issued under
  // the old 7-day expiry (a future expires_at) ends at 6 h too.
  cookie = cookieFrom(await login()).header
  await pool.query("UPDATE admin_sessions SET created_at = now() - interval '5 hours 59 minutes', last_seen_at = now(), expires_at = now() + interval '6 days'")
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 200)
  await pool.query("UPDATE admin_sessions SET created_at = now() - interval '6 hours 1 minute', last_seen_at = now()")
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401, 'past 6 h, active and with a future stored expiry')
  await assertAdminUnauthorized(cookie)

  cookie = cookieFrom(await login()).header
  await pool.query(
    `UPDATE admin_sessions
     SET created_at = now() - interval '8 days',
         last_seen_at = now() - interval '10 minutes',
         expires_at = now() - interval '1 millisecond'`,
  )
  const before = (await pool.query('SELECT last_seen_at FROM admin_sessions ORDER BY id DESC LIMIT 1')).rows[0].last_seen_at
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401)
  const after = (await pool.query('SELECT last_seen_at FROM admin_sessions ORDER BY id DESC LIMIT 1')).rows[0].last_seen_at
  assert.equal(after.getTime(), before.getTime())
})

test('last-seen refresh is bounded', async () => {
  await createTestAdmin()
  const cookie = cookieFrom(await login()).header
  const initial = (await pool.query('SELECT last_seen_at FROM admin_sessions')).rows[0].last_seen_at
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 200)
  assert.equal((await pool.query('SELECT last_seen_at FROM admin_sessions')).rows[0].last_seen_at.getTime(), initial.getTime())
  await pool.query("UPDATE admin_sessions SET last_seen_at = now() - interval '6 minutes'")
  const stale = (await pool.query('SELECT last_seen_at FROM admin_sessions')).rows[0].last_seen_at
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 200)
  assert.ok((await pool.query('SELECT last_seen_at FROM admin_sessions')).rows[0].last_seen_at > stale)
})

test('logout revokes the session, clears the cookie, and is idempotent', async () => {
  await createTestAdmin()
  const cookie = cookieFrom(await login()).header
  const response = await postLogout(cookie)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { success: true })
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM admin_sessions')).rows[0].count, 0)
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 401)
  assert.equal((await postLogout()).status, 200)
})

test('explicit CLI-style Admin update revokes sessions and replaces the password', async () => {
  const admin = await createTestAdmin()
  const oldCookie = cookieFrom(await login()).header
  const newPassword = 'replacement passphrase 456'
  await saveAdmin(pool, {
    existing: admin,
    input: { username: 'new-khadija', email: admin.email, name: 'Khadija Eldor', password: newPassword },
    passwordHash: await hashPassword(newPassword),
  })
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM admin_sessions')).rows[0].count, 0)
  assert.equal((await getWithCookie('/api/v1/auth/me', oldCookie)).status, 401)
  assert.equal((await login()).status, 401)
  assert.equal((await login({ username: 'khadija', password: newPassword })).status, 401)
  assert.equal((await login({ username: 'NEW-KHADIJA', password: newPassword })).status, 200)
})

test('state changes reject a wrong Origin regardless of content type and allow test tooling without Origin', async () => {
  await createTestAdmin()
  const rejected = await login({ origin: 'https://evil.example' })
  assert.equal(rejected.status, 403)
  assert.deepEqual(await rejected.json(), {
    error: { code: 'invalid_origin', message: 'Request origin is not allowed.' },
  })
  assert.equal((await login({ origin: null })).status, 200)
  const cookie = cookieFrom(await login()).header
  assert.equal((await postLogout(cookie, 'https://evil.example')).status, 403)
  assert.equal((await fetch(`${baseUrl}/api/v1/auth/logout`, {
    method: 'POST',
    headers: { Origin: 'https://evil.example', 'Content-Type': 'text/plain' },
    body: '',
  })).status, 403)
  assert.equal((await getWithCookie('/api/v1/auth/me', cookie)).status, 200)
})

test('malformed requests consume rate-limit capacity and fail without internal leakage', async () => {
  for (let index = 0; index < 10; index += 1) {
    const response = await rawLogin({ username: index % 2 ? '!' : null, password: ['not', 'a', 'string'] })
    assert.equal(response.status, 422)
    const text = JSON.stringify(await response.json())
    assert.doesNotMatch(text, /SELECT|postgres|password_hash|DATABASE_URL|stack/i)
  }
  const limited = await login()
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
})

test('login rejects hostile usernames and email cannot be used as the login identifier', async () => {
  await createTestAdmin()
  for (const username of ["'or'1'='1", '<script>', 'non-ascii-ç']) {
    assert.equal((await login({ username, password: "' OR 1=1 --" })).status, 422)
  }
  assert.equal((await rawLogin({ email: 'khadija@example.com', password: 'test passphrase 123' })).status, 422)
  for (const body of [
    {},
    [],
    { username: {}, password: 'password' },
    { username: 'a'.repeat(33), password: 'password' },
    { username: 'valid-user', password: 'x'.repeat(1025) },
    { username: 'valid-user', password: {}, extra: '<script>' },
  ]) {
    assert.equal((await rawLogin(body)).status, 422)
  }
})

test('simultaneous logins and logout/session checks leave consistent server state', async () => {
  await createTestAdmin()
  const [first, second] = await Promise.all([login(), login()])
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  const firstCookie = cookieFrom(first)
  const secondCookie = cookieFrom(second)
  assert.notEqual(firstCookie.token, secondCookie.token)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM admin_sessions')).rows[0].count, 2)

  const [logoutResponse, concurrentMe] = await Promise.all([
    postLogout(firstCookie.header),
    getWithCookie('/api/v1/auth/me', firstCookie.header),
  ])
  assert.equal(logoutResponse.status, 200)
  assert.ok([200, 401].includes(concurrentMe.status))
  assert.equal((await getWithCookie('/api/v1/auth/me', firstCookie.header)).status, 401)
  assert.equal((await getWithCookie('/api/v1/auth/me', secondCookie.header)).status, 200)
})

test('login rate limiting treats known and unknown accounts alike and returns Retry-After', async () => {
  await createTestAdmin()
  for (let index = 0; index < 5; index += 1) {
    const response = await login({ username: 'unknown', password: 'incorrect passphrase' })
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), invalidCredentials)
  }
  for (let index = 0; index < 5; index += 1) {
    const response = await login({ password: 'incorrect passphrase' })
    assert.equal(response.status, 401)
    assert.deepEqual(await response.json(), invalidCredentials)
  }
  const limited = await login()
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  assert.deepEqual(await limited.json(), {
    error: { code: 'rate_limited', message: 'Too many login attempts. Try again later.' },
  })
})

test('current Admin can update username and email without changing identity, role data, password, or row count', async () => {
  const admin = await createTestAdmin()
  const cookie = cookieFrom(await login()).header
  assert.equal((await put('/admin/account', { username: 'owner_admin', email: 'owner@specialfinds.test' })).status, 401)
  const response = await put('/admin/account', { username: ' Owner_Admin ', email: 'OWNER@specialfinds.test', currentPassword: 'test passphrase 123' }, cookie)
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { admin: { id: String(admin.id), username: 'owner_admin', name: 'Khadija Eldor', email: 'owner@specialfinds.test' } })
  const stored = (await pool.query('SELECT id,username,email,name,password_hash,is_enabled FROM admins')).rows
  assert.equal(stored.length, 1)
  assert.equal(String(stored[0].id), String(admin.id))
  assert.equal(stored[0].name, 'Khadija Eldor')
  assert.equal(stored[0].is_enabled, true)
  assert.equal(await login({ username: 'owner_admin', password: 'test passphrase 123' }).then((item) => item.status), 200)
})

test('Account & Security validates exact fields and preserves case-insensitive uniqueness', async () => {
  await createTestAdmin()
  await createTestAdmin({ username: 'other', email: 'other@example.com' })
  const cookie = cookieFrom(await login()).header
  let response = await put('/admin/account', { username: 'other', email: 'khadija@example.com', currentPassword: 'test passphrase 123' }, cookie)
  assert.equal(response.status, 409)
  assert.deepEqual((await response.json()).error.fields, { username: 'Choose a different username.' })
  response = await put('/admin/account', { username: 'valid-owner', email: 'OTHER@example.com', currentPassword: 'test passphrase 123' }, cookie)
  assert.equal(response.status, 409)
  assert.deepEqual((await response.json()).error.fields, { email: 'Choose a different email address.' })
  assert.equal((await put('/admin/account', { username: 'valid-owner', email: 'valid@example.com', currentPassword: 'test passphrase 123', password: 'forbidden' }, cookie)).status, 422)
})

test('password reset request is enumeration-safe, stores only a hash, and sends the branded expiring link only for the Admin', async () => {
  await createTestAdmin()
  const unknown = await post('/auth/forgot-password', { email: 'unknown@example.com' })
  const known = await post('/auth/forgot-password', { email: 'KHADIJA@example.com' })
  assert.equal(unknown.status, 200)
  assert.equal(known.status, 200)
  assert.deepEqual(await unknown.json(), await known.json())
  assert.ok(await until(async () => await resetRequests() === 2 && sentEmails.length === 1))
  assert.equal(sentEmails[0].to, 'khadija@example.com')
  assert.match(sentEmails[0].subject, /Special Finds Admin password/i)
  assert.match(sentEmails[0].html, /expires in 30 minutes/i)
  const token = /token=([A-Za-z0-9_-]{43})/.exec(sentEmails[0].text)?.[1]
  assert.ok(token)
  const row = (await pool.query('SELECT token_hash,expires_at,created_at FROM admin_password_resets')).rows[0]
  assert.equal(row.token_hash.length, 32)
  assert.equal(row.token_hash.includes(Buffer.from(token)), false)
  assert.ok(row.expires_at > row.created_at)
  assert.equal((await post('/auth/forgot-password', { email: 'not-an-email' })).status, 422)
})

test('password reset tokens expire, are single-use, replace the password, and revoke every Admin session', async () => {
  await createTestAdmin()
  const firstCookie = cookieFrom(await login()).header
  const secondCookie = cookieFrom(await login()).header
  await post('/auth/forgot-password', { email: 'khadija@example.com' })
  assert.ok(await until(() => sentEmails.length === 1))
  let token = /token=([A-Za-z0-9_-]{43})/.exec(sentEmails.at(-1).text)?.[1]
  await pool.query("UPDATE admin_password_resets SET created_at=clock_timestamp()-interval '31 minutes',expires_at=clock_timestamp()-interval '1 minute'")
  assert.equal((await post('/auth/reset-password', { token, password: 'replacement passphrase 456' })).status, 400)

  await post('/auth/forgot-password', { email: 'khadija@example.com' })
  assert.ok(await until(() => sentEmails.length === 2))
  token = /token=([A-Za-z0-9_-]{43})/.exec(sentEmails.at(-1).text)?.[1]
  const response = await post('/auth/reset-password', { token, password: 'replacement passphrase 456' })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/)
  assert.equal((await post('/auth/reset-password', { token, password: 'another passphrase 789' })).status, 400)
  assert.equal((await getWithCookie('/api/v1/auth/me', firstCookie)).status, 401)
  assert.equal((await getWithCookie('/api/v1/auth/me', secondCookie)).status, 401)
  assert.equal((await login()).status, 401)
  assert.equal((await login({ password: 'replacement passphrase 456' })).status, 200)
})
