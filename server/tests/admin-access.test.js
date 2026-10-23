import assert from 'node:assert/strict'
import { request as httpRequest } from 'node:http'
import { promisify } from 'node:util'
import { brotliCompress, gzip } from 'node:zlib'
import express from 'express'
import { after, before, beforeEach, test } from 'node:test'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { createAdminRealtime } from '../realtime/adminRealtime.js'
import { hashPassword } from '../security/password.js'
import { createLoginRateLimiter } from '../rate-limit/login.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createAuthService } from '../services/authService.js'
import { saveAdmin } from '../scripts/create-admin.js'
import { resetTestDatabase } from './database.js'

// WP2 (security sweep R01, R05, R29, R32; T-A01–A03, A13–A15, T-B01, T-B02, T-B08, T-F07): Admin access hardening
// on the test database, with a fake email transport (no network).

// Record every route and mount as the app is built: Express 5 router layers keep no path, and enumerating the live
// tree means a route added later is covered without editing this list.
// express.Router() returns a function whose prototype is a Router instance; the methods live one level further up.
const RouterPrototype = Object.getPrototypeOf(Object.getPrototypeOf(express.Router()))
const routesOf = new WeakMap(), mountsOf = new WeakMap()
const add = (map, key, value) => { if (!map.has(key)) map.set(key, []); map.get(key).push(value) }
const { route: originalRoute, use: originalUse } = RouterPrototype
RouterPrototype.route = function (path) { const route = originalRoute.call(this, path); add(routesOf, this, route); return route }
RouterPrototype.use = function (...args) {
  const path = typeof args[0] === 'string' ? args[0] : '/'
  for (const handler of args.flat()) if (typeof handler === 'function' && Array.isArray(handler.stack)) add(mountsOf, this, [path, handler])
  return originalUse.apply(this, args)
}
function allRoutes(router, prefix = '') {
  const join = (a, b) => `${a}${b === '/' ? '' : b}`.replace(/\/+$/, '') || '/'
  return [
    ...(routesOf.get(router) ?? []).flatMap((route) => Object.keys(route.methods).map((method) => [method.toUpperCase(), join(prefix, route.path)])),
    ...(mountsOf.get(router) ?? []).flatMap(([path, child]) => allRoutes(child, join(prefix, path))),
  ]
}
const PARAMS = { id: '1', variantId: '1', action: 'confirm', section: 'announcement_bar', slug: 'sample', key: 'sample' }
const concrete = (path) => path.replace(/:(\w+)/g, (_, name) => PARAMS[name] ?? '1')

const silent = { info() {}, warn() {}, error() {} }
const PASSWORD = 'current passphrase 123'
let config, pool, server, base, app, sent = [], adminId
const limiters = { authRateLimiter: createLoginRateLimiter(), resetRateLimiter: createLoginRateLimiter({ limit: 10 }), resetGlobalRateLimiter: createLoginRateLimiter({ limit: 60 }), stepUpRateLimiter: createLoginRateLimiter() }

const one = async (sql, values) => (await pool.query(sql, values)).rows[0]
const events = async (event) => (await pool.query('SELECT event, outcome, admin_id, ip_prefix, request_id FROM security_events WHERE ($1::text IS NULL OR event = $1) ORDER BY id', [event ?? null])).rows
async function session(id = adminId) {
  const token = createSessionToken()
  await pool.query("INSERT INTO admin_sessions(admin_id, token_hash, last_seen_at, expires_at) VALUES ($1, $2, now(), now() + interval '1 day')", [id, hashSessionToken(token)])
  return `sf_admin=${token}`
}
function call(method, path, { body, cookie, origin = config.appOrigin, headers = {}, raw } = {}) {
  return fetch(`${base}${path}`, {
    method,
    headers: { ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
}
async function issueReset() {
  sent = []
  assert.equal((await call('POST', '/api/v1/auth/forgot-password', { body: { email: 'owner@shop.example' } })).status, 200)
  return /token=([A-Za-z0-9_-]{43})/.exec(sent.at(-1).text)[1]
}

// The exact bytes of a path: fetch() would resolve ./ and %2e%2e segments before sending them.
function rawPost(path, body) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: server.address().port, method: 'POST', path, headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' } }, (response) => {
      response.resume()
      response.on('end', () => resolve(response))
    })
    request.once('error', reject)
    request.end(JSON.stringify(body))
  })
}

// The full content of every table, to prove a refused request changed nothing at all (T-B01, T-B02).
async function snapshot() {
  const tables = (await pool.query("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1")).rows.map((row) => row.relname)
  const state = {}
  for (const table of tables) state[table] = (await one(`SELECT md5(coalesce(string_agg(row_text, '|' ORDER BY row_text), '')) AS digest FROM (SELECT t::text AS row_text FROM ${table} t) rows`)).digest
  return state
}

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  app = createApp({ db: pool, config, logger: silent, ...limiters, emailTransport: { async send(message) { sent.push(message); return { providerMessageId: 'fake' } } } })
  server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
  base = `http://127.0.0.1:${server.address().port}`
})
beforeEach(async () => {
  await resetTestDatabase(pool)
  for (const limiter of Object.values(limiters)) limiter.resetAll()
  adminId = (await one("INSERT INTO admins(username, email, name, password_hash) VALUES ('owner', 'owner@shop.example', 'Owner', $1) RETURNING id", [await hashPassword(PASSWORD)])).id
  await pool.query("UPDATE store_settings SET support_email = 'help@shop.example', business_phone = '+9613123456', order_notification_email = 'orders@shop.example'")
  sent = []
})
after(async () => {
  await new Promise((resolve) => server.close(resolve))
  await pool.end()
  Object.assign(RouterPrototype, { route: originalRoute, use: originalUse })
})

test('T-A01: guessed reset tokens are refused without hashing, then limited per client network', async () => {
  const started = Date.now()
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await call('POST', '/api/v1/auth/reset-password', { body: { token: createSessionToken(), password: 'new passphrase 4567' } })
    assert.equal(response.status, 400)
  }
  // scrypt here costs hundreds of ms per hash: ten rejections well under a second prove none was computed.
  assert.ok(Date.now() - started < 1_500, `${Date.now() - started} ms`)
  const limited = await call('POST', '/api/v1/auth/reset-password', { body: { token: createSessionToken(), password: 'new passphrase 4567' } })
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  assert.equal((await one('SELECT count(*)::int AS n FROM admin_sessions')).n, 0)
  assert.equal((await events('password_reset_rejected')).length, 10)
  assert.deepEqual((await events('password_reset_rate_limited')).map((row) => row.outcome), ['refused'], 'one event per limit window')
  const [row] = await events('password_reset_rejected')
  assert.match(row.ip_prefix, /^127\.0\.0\.0\/24$/)
  assert.match(row.request_id, /^[0-9a-f-]{36}$/)
})

test('T-A02/T-A03: a reset link works once, also under parallel use; expired and superseded links are refused', async () => {
  let token = await issueReset()
  await pool.query("UPDATE admin_password_resets SET created_at = clock_timestamp() - interval '31 minutes', expires_at = clock_timestamp() - interval '1 minute'")
  assert.equal((await call('POST', '/api/v1/auth/reset-password', { body: { token, password: 'new passphrase 4567' } })).status, 400, 'expired')
  const superseded = await issueReset()
  token = await issueReset()
  assert.equal((await call('POST', '/api/v1/auth/reset-password', { body: { token: superseded, password: 'new passphrase 4567' } })).status, 400, 'superseded')

  const other = await session()
  const statuses = (await Promise.all([1, 2].map(() => call('POST', '/api/v1/auth/reset-password', { body: { token, password: 'new passphrase 4567' } })))).map((response) => response.status).sort()
  assert.deepEqual(statuses, [200, 400])
  assert.equal((await call('GET', '/api/v1/admin/account', { cookie: other })).status, 401, 'every session ended')
  assert.equal((await one('SELECT count(*)::int AS n FROM admin_password_resets')).n, 0)
  assert.equal((await call('POST', '/api/v1/auth/reset-password', { body: { token, password: 'other passphrase 890' } })).status, 400, 'replay')
  assert.equal((await events('password_reset_completed')).length, 1)
  const notice = sent.find((message) => message.subject === 'Special Finds: Admin password changed')
  assert.equal(notice?.to, 'owner@shop.example')
  assert.doesNotMatch(`${notice.text}${notice.html}`, /token|reset-password\?/)
})

test('T-A14: an account change needs the current password, then revokes other sessions, cancels reset links and notifies the old address', async () => {
  const cookie = await session(), other = await session()
  await issueReset()
  const before = await snapshot()
  const change = { username: 'owner', email: 'new-owner@shop.example' }
  const missing = await call('PUT', '/api/v1/admin/account', { cookie, body: change })
  assert.equal(missing.status, 422)
  assert.equal((await missing.json()).error.fields.currentPassword, 'Enter your current password.')
  const wrong = await call('PUT', '/api/v1/admin/account', { cookie, body: { ...change, currentPassword: 'not the password' } })
  assert.equal(wrong.status, 403)
  assert.equal((await wrong.json()).error.code, 'current_password_invalid')
  const { security_events: _events, ...unchanged } = await snapshot()
  const { security_events: _before, ...expected } = before
  assert.deepEqual(unchanged, expected, 'no change on refusal (only the step_up_failed event)')
  assert.equal((await events('step_up_failed')).length, 1)

  sent = []
  const ok = await call('PUT', '/api/v1/admin/account', { cookie, body: { ...change, currentPassword: PASSWORD } })
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).admin.email, 'new-owner@shop.example')
  assert.equal((await call('GET', '/api/v1/admin/account', { cookie })).status, 200, 'this session keeps working')
  assert.equal((await call('GET', '/api/v1/admin/account', { cookie: other })).status, 401, 'other sessions ended')
  assert.equal((await one('SELECT count(*)::int AS n FROM admin_password_resets')).n, 0, 'unused reset links cancelled')
  assert.deepEqual(sent.map((message) => [message.to, message.subject]), [['owner@shop.example', 'Special Finds: Admin account details changed']])
  assert.equal((await events('admin_account_changed')).length, 1)
})

// Reset issuance vs an account email change (review fix 1): whichever commits first, no usable link reaches the old address.
const resetEmails = () => sent.filter((message) => /token=/.test(message.text ?? ''))
const usableResets = async () => (await one('SELECT count(*)::int AS n FROM admin_password_resets WHERE used_at IS NULL AND expires_at > clock_timestamp()')).n

test('a reset request that looked up the old email before an email change commits issues nothing to the old address', async () => {
  const cookie = await session()
  let reached, release
  const atLookup = new Promise((resolve) => { reached = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  // The service's own database, paused right after its first email lookup returns.
  let paused = false
  const gated = {
    connect: () => pool.connect(),
    async query(sql, values) {
      const result = await pool.query(sql, values)
      if (!paused && /WHERE lower\(email\) = \$1/.test(sql)) { paused = true; reached(); await gate }
      return result
    },
  }
  const service = createAuthService(gated, { emailTransport: { async send(message) { sent.push(message); return { providerMessageId: 'fake' } } }, appOrigin: config.appOrigin, logger: silent, stepUpRateLimiter: createLoginRateLimiter() })
  sent = []
  const pending = service.requestPasswordReset('owner@shop.example')
  await atLookup
  const changed = await call('PUT', '/api/v1/admin/account', { cookie, body: { username: 'owner', email: 'new-owner@shop.example', currentPassword: PASSWORD } })
  assert.equal(changed.status, 200)
  release()
  await pending
  assert.equal(await usableResets(), 0)
  assert.deepEqual(resetEmails(), [], 'no reset email to the old address')
})

test('a reset request that arrives while an email change holds the Admin lock waits for it, then issues nothing', async () => {
  const change = await pool.connect()
  let settled = false
  try {
    await change.query('BEGIN')
    await change.query('SELECT id FROM admins WHERE id = $1 FOR UPDATE', [adminId])
    await change.query("UPDATE admins SET email = 'new-owner@shop.example' WHERE id = $1", [adminId])
    await change.query('DELETE FROM admin_password_resets WHERE admin_id = $1', [adminId])
    sent = []
    const pending = call('POST', '/api/v1/auth/forgot-password', { body: { email: 'owner@shop.example' } }).then((response) => { settled = true; return response })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(settled, false, 'issuance waits on the account change')
    await change.query('COMMIT')
    assert.equal((await pending).status, 200, 'the same neutral answer')
  } finally {
    await change.query('ROLLBACK').catch(() => {})
    change.release()
  }
  assert.equal(await usableResets(), 0)
  assert.deepEqual(resetEmails(), [])
  // The new address gets a working link; the old one still gets nothing.
  sent = []
  assert.equal((await call('POST', '/api/v1/auth/forgot-password', { body: { email: 'owner@shop.example' } })).status, 200)
  assert.deepEqual(resetEmails(), [])
  assert.equal((await call('POST', '/api/v1/auth/forgot-password', { body: { email: 'new-owner@shop.example' } })).status, 200)
  assert.deepEqual(resetEmails().map((message) => message.to), ['new-owner@shop.example'])
  assert.equal(await usableResets(), 1)
})

test('admin:create changing an existing Admin cancels their reset links too', async () => {
  await issueReset()
  assert.equal(await usableResets(), 1)
  await saveAdmin(pool, { existing: { id: adminId }, input: { username: 'owner', email: 'moved@shop.example', name: 'Owner' }, passwordHash: await hashPassword('another passphrase 456') })
  assert.equal(await usableResets(), 0)
})

test('T-A15: changing the new-order email needs the current password; other Store Details changes do not', async () => {
  const cookie = await session(), other = await session()
  const details = { supportEmail: 'help@shop.example', businessPhone: '+9613123456', instagramUrl: null, orderNotificationEmail: 'orders@shop.example', freeDelivery: false, deliveryFeeInsideCents: 500, deliveryFeeOutsideCents: 900 }
  assert.equal((await call('PUT', '/api/v1/admin/store-details', { cookie, body: { ...details, deliveryFeeInsideCents: 600 } })).status, 200, 'no step-up without an email change')
  const moved = { ...details, orderNotificationEmail: 'attacker@evil.example' }
  assert.equal((await call('PUT', '/api/v1/admin/store-details', { cookie, body: moved })).status, 403)
  assert.equal((await call('PUT', '/api/v1/admin/store-details', { cookie, body: { ...moved, currentPassword: 'wrong' } })).status, 403)
  assert.equal((await one('SELECT order_notification_email AS email FROM store_settings')).email, 'orders@shop.example')

  sent = []
  assert.equal((await call('PUT', '/api/v1/admin/store-details', { cookie, body: { ...moved, orderNotificationEmail: 'new-orders@shop.example', currentPassword: PASSWORD } })).status, 200)
  assert.equal((await call('GET', '/api/v1/admin/store-details', { cookie: other })).status, 401)
  assert.deepEqual(sent.map((message) => [message.to, message.subject]), [['orders@shop.example', 'Special Finds: New-order email changed']])
  assert.deepEqual((await events()).filter((row) => row.event !== 'step_up_failed').map((row) => row.event), ['store_details_changed', 'store_details_changed', 'notification_email_changed'])
})

test('step-up attempts are limited per Admin; a failed notice is recorded, never fatal', async () => {
  const cookie = await session()
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await call('PUT', '/api/v1/admin/account', { cookie, body: { username: 'owner', email: 'x@shop.example', currentPassword: 'guess' } })).status, 403)
  }
  const limited = await call('PUT', '/api/v1/admin/account', { cookie, body: { username: 'owner', email: 'x@shop.example', currentPassword: PASSWORD } })
  assert.equal(limited.status, 429, 'even the right password waits out the window')
  assert.ok(Number(limited.headers.get('retry-after')) > 0)
  assert.equal((await events('step_up_rate_limited')).length, 1)

  const failing = createAuthService(pool, { emailTransport: { async send() { throw new Error('provider down') } }, logger: silent })
  await failing.notify('owner@shop.example', 'password_changed')
  assert.deepEqual((await events('security_notice_failed')).map((row) => row.outcome), ['failure'])
})

test('logout-all ends every session, this one included, and closes open realtime sockets (T-A13)', async () => {
  const cookie = await session(), other = await session()
  const realtime = createAdminRealtime({ authService: createAuthService(pool), config, logger: silent, heartbeatMs: 50 })
  realtime.attach(server)
  try {
    const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}/api/v1/admin/realtime`, { headers: { Cookie: other, Origin: config.appOrigin } })
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    const closed = new Promise((resolve) => socket.once('close', (code) => resolve(code)))
    const response = await call('POST', '/api/v1/auth/logout-all', { cookie, body: {} })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('set-cookie'), /Max-Age=0/)
    assert.equal(await closed, 4401)
    for (const used of [cookie, other]) assert.equal((await call('GET', '/api/v1/auth/me', { cookie: used })).status, 401)
    assert.equal((await call('POST', '/api/v1/auth/logout-all', { cookie, body: {} })).status, 401)
    assert.equal((await events('admin_logout_all')).length, 1)
  } finally { await realtime.close() }
})

test('T-B01: every Admin route refuses a missing, malformed, duplicated, expired, revoked or disabled session and changes nothing', async () => {
  const routes = allRoutes(app.router).filter(([, path]) => path.startsWith('/api/v1/admin'))
  assert.ok(routes.length >= 40, `found ${routes.length} Admin routes`)
  const valid = await session()
  const expired = await session()
  await pool.query("UPDATE admin_sessions SET created_at = now() - interval '8 days', last_seen_at = now() - interval '2 hours', expires_at = now() - interval '1 second' WHERE token_hash = $1", [hashSessionToken(expired.slice(9))])
  const revoked = await session()
  await pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [hashSessionToken(revoked.slice(9))])
  const disabledId = (await one("INSERT INTO admins(username, email, name, password_hash, is_enabled) VALUES ('off', 'off@shop.example', 'Off', 'x', false) RETURNING id")).id
  const disabled = await session(disabledId)
  const cookies = { none: '', malformed: 'sf_admin=not-a-token', duplicate: `${valid}; ${valid}`, expired, revoked, disabled }
  const before = await snapshot()
  for (const [method, path] of routes) {
    for (const [name, cookie] of Object.entries(cookies)) {
      const response = await call(method, concrete(path), { cookie, body: method === 'GET' ? undefined : {} })
      assert.equal(response.status, 401, `${method} ${path} with ${name} session`)
    }
  }
  assert.deepEqual(await snapshot(), before)
})

test('T-B02: in production mode every mutating route refuses a missing, null, foreign or trailing-dot Origin and changes nothing', async () => {
  const productionConfig = { ...loadConfig({ NODE_ENV: 'production', DEPLOY_ENV: 'production', APP_ORIGIN: 'https://shop.example', DATABASE_URL: 'postgresql://u:p@db.example/special_finds?sslmode=verify-full', TRUST_PROXY: '0', MEDIA_STORAGE: 'local', MEDIA_DIR: process.cwd(), EMAIL_DELIVERY: 'disabled' }), databaseUrl: config.databaseUrl }
  const productionApp = createApp({ db: pool, config: productionConfig, logger: silent })
  const productionServer = await new Promise((resolve) => { const listening = productionApp.listen(0, '127.0.0.1', () => resolve(listening)) })
  try {
    const token = createSessionToken()
    await pool.query("INSERT INTO admin_sessions(admin_id, token_hash, last_seen_at, expires_at) VALUES ($1, $2, now(), now() + interval '1 day')", [adminId, hashSessionToken(token)])
    const routes = allRoutes(productionApp.router).filter(([method, path]) => method !== 'GET' && path.startsWith('/api/v1'))
    assert.ok(routes.length >= 30, `found ${routes.length} mutating routes`)
    const before = await snapshot()
    for (const [method, path] of routes) {
      for (const origin of [undefined, 'null', 'https://evil.example', 'https://shop.example.']) {
        const response = await fetch(`http://127.0.0.1:${productionServer.address().port}${concrete(path)}`, {
          method,
          headers: { ...(origin ? { Origin: origin } : {}), Cookie: `__Host-sf_admin=${token}`, 'Content-Type': 'application/json' },
          body: '{}',
        })
        assert.equal(response.status, 403, `${method} ${path} with Origin ${origin}`)
      }
    }
    assert.deepEqual(await snapshot(), before)
  } finally { await new Promise((resolve) => productionServer.close(resolve)) }
})

test('T-B08 at the app: non-canonical API paths are a no-store 404 before any routing or hashing', async () => {
  await pool.query('UPDATE store_settings SET support_email = support_email')
  const variants = ['/api/v1/AUTH/login', '/api/v1/auth/login/', '/api/v1/Auth/Login', '/api/v1/admin//orders', '/api/v1/admin/./orders',
    '/api/v1/admin/%2e%2e/auth/login', '/api/v1/auth/%6cogin', '/api/V1/auth/login', '/API/v1/auth/login', '/api', '/api/', '/api/v2/auth/login']
  const before = await snapshot()
  for (const path of variants) {
    const response = await rawPost(path, { username: 'owner', password: PASSWORD })
    assert.equal(response.statusCode, 404, path)
    assert.equal(response.headers['cache-control'], 'no-store', path)
  }
  assert.deepEqual(await snapshot(), before, 'no login, session or event')
  assert.equal((await call('POST', '/api/v1/auth/login', { body: { username: 'owner', password: PASSWORD } })).status, 200, 'the canonical path still works')
})

test('T-F07: unsupported charsets and encodings are 415, malformed compression 400, oversized expansion 413; none is a logged 5xx', async () => {
  const logs = []
  const logged = createApp({ db: pool, config, logger: { ...silent, error: (...args) => logs.push(args) } })
  const loggedServer = await new Promise((resolve) => { const listening = logged.listen(0, '127.0.0.1', () => resolve(listening)) })
  const post = (headers, raw) => fetch(`http://127.0.0.1:${loggedServer.address().port}/api/v1/auth/forgot-password`, { method: 'POST', headers: { Origin: config.appOrigin, ...headers }, body: raw })
  try {
    const json = JSON.stringify({ email: 'nobody@shop.example' })
    assert.equal((await post({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, await promisify(gzip)(json))).status, 200)
    assert.equal((await post({ 'Content-Type': 'application/json', 'Content-Encoding': 'br' }, await promisify(brotliCompress)(json))).status, 200)
    for (const [headers, status] of [
      [{ 'Content-Type': 'application/json; charset=latin1' }, 415],
      [{ 'Content-Type': 'application/json', 'Content-Encoding': 'zstd' }, 415],
      [{ 'Content-Type': 'application/json', 'Content-Encoding': 'compress' }, 415],
      [{ 'Content-Type': 'application/json', 'Content-Encoding': 'x-unknown' }, 415],
      [{ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, 400],
    ]) {
      const response = await post(headers, json)
      assert.equal(response.status, status, JSON.stringify(headers))
      assert.notEqual((await response.json()).error.code, 'internal_error')
    }
    const bomb = await promisify(gzip)(JSON.stringify({ email: `${'a'.repeat(150_000)}@shop.example` }))
    assert.equal((await post({ 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }, bomb)).status, 413, 'the limit applies to the expanded body')
    assert.deepEqual(logs, [], 'no error-level log for a client error')
  } finally { await new Promise((resolve) => loggedServer.close(resolve)) }
})

test('T-O02: failed sign-ins past the threshold raise exactly one alert email and event per window, shown on the security card', async () => {
  const attempts = await Promise.all(Array.from({ length: 12 }, (_, index) => call('POST', '/api/v1/auth/login', { body: { username: `guess${index}`, password: 'wrong password 1' } })))
  assert.deepEqual(attempts.map((response) => response.status).sort(), [...Array(10).fill(401), 429, 429])
  const alerts = sent.filter((message) => message.subject === 'Special Finds: Repeated failed Admin sign-ins')
  assert.deepEqual(alerts.map((message) => message.to), ['owner@shop.example'], 'one alert, concurrent threshold checks included')
  assert.doesNotMatch(`${alerts[0].text}${alerts[0].html}`, /guess|wrong password/)
  assert.equal((await events('security_alert_failed_sign_ins')).length, 1)

  // More failures in the same window: counted, no second alert.
  assert.equal((await call('POST', '/api/v1/auth/reset-password', { body: { token: createSessionToken(), password: 'new passphrase 4567' } })).status, 400)
  assert.equal((await events('security_alert_failed_sign_ins')).length, 1)

  const cookie = await session()
  const card = await (await call('GET', '/api/v1/admin/security', { cookie })).json()
  assert.deepEqual(card.signals.map(({ key, count, threshold }) => [key, count, threshold]), [['failed_sign_ins', 12, 10], ['checkout_limits', 0, 20], ['email_delivery', 0, 1]], '10 failures, 1 limit event for both refusals, 1 rejected reset')
  assert.match(card.signals[0].alertedAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.ok(card.recent.length <= 20 && card.recent.some((event) => event.event === 'security_alert_failed_sign_ins'))
  for (const event of card.recent) assert.deepEqual(Object.keys(event).sort(), ['event', 'id', 'ipPrefix', 'occurredAt', 'outcome'])
  assert.equal((await call('GET', '/api/v1/admin/security')).status, 401)
})
