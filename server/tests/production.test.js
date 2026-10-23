import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createEmailDispatcher } from '../email/dispatcher.js'
import { RESEND_EMAILS_URL, createResendTransport } from '../email/resendTransport.js'
import { EmailTransportError } from '../email/transport.js'
import { createLoginRateLimiter } from '../rate-limit/login.js'
import { configuredTransport, startServer } from '../runtime.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { resetTestDatabase } from './database.js'
import { WITHOUT_ORDER_LIMITS } from './test-limits.js'

const silent = { error() {}, warn() {}, info() {} }
const KEY = 're_TESTONLYkey000000'
let config, pool, sequence = 0
const one = async (sql, values) => (await pool.query(sql, values)).rows[0]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, timeout = 4_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(25)) if (await check()) return true
  return false
}

// A fake fetch that records requests and answers with scripted Resend responses; no network.
function fakeResend(...answers) {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init, body: JSON.parse(init.body) })
    const answer = answers.length > 1 ? answers.shift() : answers[0]
    if (answer instanceof Error) throw answer
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } })
  }
  return { calls, fetchImpl }
}
const message = { idempotencyKey: 'order:7:customer-order-ack:v1', to: 'maya@gmail.com', subject: 'Special Finds order #007 received', text: 'Hi Maya', html: '<p>Hi Maya</p>' }

async function product() {
  sequence += 1
  const created = await one("INSERT INTO products(status,name,slug,sku,base_price_cents,base_sale_price_cents) VALUES('active',$1,$2,$3,5000,4000) RETURNING id", [`Prod Bag ${sequence}`, `prod-bag-${sequence}`, `PB-${sequence}`])
  const variant = await one("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',3,true) RETURNING id", [created.id])
  return { productId: String(created.id), variantId: String(variant.id) }
}
const checkoutBody = (item) => ({
  checkoutKey: crypto.randomUUID(),
  customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456' },
  delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: '', notes: '' },
  lines: [{ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: 5000, expectedUnitCents: 4000 }],
  expected: { subtotalCents: 4000, deliveryFeeCents: 500, totalCents: 4500 },
})
const post = (base, path, body, headers = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { Origin: config.appOrigin, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
})
beforeEach(async () => {
  await resetTestDatabase(pool); sequence = 0
  await pool.query("UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900,order_notification_email=NULL")
})
after(async () => { await pool.end() })

test('Resend transport sends one recipient with the configured sender, the stable key, and returns the message id', async () => {
  const { calls, fetchImpl } = fakeResend({ body: { id: 'resend-msg-1' } })
  const transport = createResendTransport({ apiKey: KEY, from: 'Special Finds <orders@shop.example>', fetchImpl })
  const signal = AbortSignal.timeout(30_000)
  assert.deepEqual(await transport.send({ ...message, signal }), { providerMessageId: 'resend-msg-1' })
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.equal(call.url, RESEND_EMAILS_URL)
  assert.equal(call.method, 'POST')
  assert.equal(call.signal, signal, 'the dispatcher timeout aborts the HTTP request')
  assert.equal(call.redirect, 'error', 'the key never follows a redirect')
  assert.deepEqual(call.headers, { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'Idempotency-Key': message.idempotencyKey })
  assert.deepEqual(call.body, { from: 'Special Finds <orders@shop.example>', to: 'maya@gmail.com', subject: message.subject, text: message.text, html: message.html })
  assert.equal(typeof call.body.to, 'string', 'exactly one recipient, never cc/bcc')
  for (const odd of [{}, { id: 12345 }, { id: null }, { id: { nested: true } }, []]) {
    assert.deepEqual(await createResendTransport({ apiKey: KEY, from: 'x <a@b.example>', fetchImpl: fakeResend({ body: odd }).fetchImpl }).send(message), { providerMessageId: null }, JSON.stringify(odd))
  }
})

test('Resend failures map to safe retryable or permanent codes and never carry provider text or the key', async () => {
  const cases = [
    [{ status: 429, body: { name: 'rate_limit_exceeded', message: 'Too many' } }, 'resend_rate_limited', true],
    [{ status: 429, body: { name: 'daily_quota_exceeded' } }, 'resend_quota_exceeded', true],
    [{ status: 500, body: { name: 'application_error' } }, 'resend_unavailable', true],
    [{ status: 503, body: { name: 'service_unavailable' } }, 'resend_unavailable', true],
    [{ status: 409, body: { name: 'concurrent_idempotent_requests' } }, 'resend_busy', true],
    [{ status: 409, body: { name: 'invalid_idempotent_request' } }, 'resend_idempotency_conflict', false],
    [{ status: 422, body: { name: 'missing_required_field', message: 'maya@gmail.com bad' } }, 'resend_invalid_request', false],
    [{ status: 400, body: { name: 'validation_error' } }, 'resend_invalid_request', false],
    [{ status: 401, body: { name: 'missing_api_key' } }, 'resend_unauthorized', false],
    [{ status: 403, body: { name: 'validation_error', message: 'domain not verified' } }, 'resend_sender_rejected', false],
    [{ status: 403, body: { name: 'restricted_api_key' } }, 'resend_unauthorized', false],
    [{ status: 418, body: 'not json' }, 'resend_error', true],
    [{ status: 502, body: { name: 'gateway', message: `secret-ish ${'x'.repeat(1_000_000)}` } }, 'resend_unavailable', true],
    [{ status: 422, body: { name: { nested: 'object' }, message: ['array'] } }, 'resend_invalid_request', false],
    [new TypeError('fetch failed: getaddrinfo ENOTFOUND api.resend.com'), 'resend_unreachable', true],
    [Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'transport_timeout', true],
    [Object.assign(new Error('aborted'), { name: 'AbortError' }), 'transport_timeout', true],
  ]
  for (const [answer, code, retryable] of cases) {
    const transport = createResendTransport({ apiKey: KEY, from: 'x <a@b.example>', fetchImpl: fakeResend(answer).fetchImpl })
    const error = await transport.send(message).then(() => null, (failure) => failure)
    assert.ok(error instanceof EmailTransportError, code)
    assert.deepEqual([error.code, error.retryable], [code, retryable], code)
    assert.doesNotMatch(`${error.message} ${JSON.stringify(error)} ${error.stack}`, /TESTONLY|Too many|maya@example|domain not verified|ENOTFOUND|secret-ish|nested|array/, code)
  }
  assert.throws(() => createResendTransport({ apiKey: '', from: 'x <a@b.example>' }), TypeError)
})

test('through the real dispatcher: retries keep the same Idempotency-Key, success stores the Resend id, and nothing leaks', async () => {
  const service = (await import('../services/orderService.js')).createOrderService({ db: pool, ...WITHOUT_ORDER_LIMITS })
  const { validateCheckout } = await import('../validation/orders.js')
  await service.checkout(validateCheckout(checkoutBody(await product())))
  const { calls, fetchImpl } = fakeResend({ status: 503, body: { name: 'service_unavailable' } }, { body: { id: 'resend-msg-42' } })
  const logs = []
  const logger = { warn: (...args) => logs.push(args), error: (...args) => logs.push(args) }
  const dispatcher = createEmailDispatcher({ db: pool, transport: createResendTransport({ apiKey: KEY, from: 'Special Finds <orders@shop.example>', fetchImpl }), appOrigin: 'https://shop.example', logger })
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 1, sent: 0, retrying: 1, failed: 0 })
  let row = await one('SELECT * FROM email_outbox')
  assert.deepEqual([row.status, row.last_error_code, row.last_error_retryable], ['pending', 'resend_unavailable', true])
  await pool.query('UPDATE email_outbox SET next_attempt_at=clock_timestamp()')
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 1, sent: 1, retrying: 0, failed: 0 })
  row = await one('SELECT * FROM email_outbox')
  assert.deepEqual([row.status, row.provider_message_id], ['sent', 'resend-msg-42'])
  assert.equal(calls.length, 2)
  assert.deepEqual(calls.map((call) => call.headers['Idempotency-Key']), [row.idempotency_key, row.idempotency_key])
  assert.deepEqual(calls[0].body, calls[1].body, 'identical body, so Resend can deduplicate within its 24-hour window')
  assert.doesNotMatch(JSON.stringify(logs), /TESTONLY|maya@example|Main Street|Hamra/)
})

test('configuredTransport is Resend only when enabled; disabled delivery never marks anything sent', async () => {
  assert.equal(configuredTransport({ email: { delivery: 'disabled' } }), null)
  const resendConfig = loadConfig({ ...process.env, EMAIL_DELIVERY: 'resend', RESEND_API_KEY: KEY, RESEND_FROM_EMAIL: 'orders@shop.example', EMAIL_RECIPIENT_ALLOWLIST: 'maya@gmail.com' })
  assert.equal(typeof configuredTransport(resendConfig).send, 'function')

  const runtime = await startServer({ config, logger: silent, port: 0, host: '127.0.0.1', appOptions: WITHOUT_ORDER_LIMITS })
  try {
    assert.equal(runtime.emailDispatcher, null)
    const base = `http://127.0.0.1:${runtime.server.address().port}/api/v1`
    assert.equal((await post(base, '/storefront/orders', checkoutBody(await product()))).status, 201)
    await sleep(300)
    const row = await one('SELECT status,attempt_count,sent_at FROM email_outbox')
    assert.deepEqual(row, { status: 'pending', attempt_count: 0, sent_at: null })
  } finally { await runtime.close() }
})

test('the restore fence: MAINTENANCE_MODE=on starts with no database, email or realtime, and answers only the liveness probe', async () => {
  assert.equal(loadConfig({ ...process.env, MAINTENANCE_MODE: 'on' }).maintenance, true)
  assert.equal(loadConfig({ ...process.env, MAINTENANCE_MODE: '' }).maintenance, false)
  assert.throws(() => loadConfig({ ...process.env, MAINTENANCE_MODE: 'yes' }), /MAINTENANCE_MODE/)
  // An unreachable database proves the fenced process never connects: an ordinary start would fail.
  const unreachable = { ...config, databaseUrl: 'postgresql://nobody:x@127.0.0.1:1/special_finds_test', maintenance: true }
  const sent = []
  const runtime = await startServer({ config: unreachable, logger: silent, transport: { async send(email) { sent.push(email); return {} } }, port: 0, host: '127.0.0.1' })
  try {
    assert.equal(runtime.emailDispatcher, null)
    const base = `http://127.0.0.1:${runtime.server.address().port}`
    const live = await fetch(`${base}/api/v1/health/live`)
    assert.deepEqual([live.status, await live.json()], [200, { status: 'ok', maintenance: true }])
    for (const [method, route] of [['GET', '/api/v1/health'], ['GET', '/api/v1/storefront'], ['POST', '/api/v1/storefront/orders'], ['GET', '/api/v1/admin/account'], ['POST', '/api/v1/auth/login'], ['GET', '/media/x.png']]) {
      const response = await fetch(`${base}${route}`, { method, headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined })
      assert.equal(response.status, 503, route)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal((await response.json()).error.code, 'maintenance')
    }
    const upgrade = await new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${runtime.server.address().port}/api/v1/admin/realtime`, { headers: { Origin: config.appOrigin } })
      ws.once('unexpected-response', (_request, response) => { resolve(response.statusCode); ws.terminate() })
      ws.once('open', () => { resolve('open'); ws.close() })
      ws.once('error', () => resolve('error'))
    })
    assert.equal(upgrade, 503, 'realtime refused')
    assert.deepEqual(sent, [])
  } finally { await runtime.close() }
})

test('runtime with a transport: one dispatcher, woken by Checkout, and a clean ordered shutdown with a live socket', async () => {
  const sent = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const transport = { async send(email) { sent.push(email.idempotencyKey); if (sent.length === 2) await gate; return { providerMessageId: `fake-${sent.length}` } } }
  const runtime = await startServer({ config, logger: silent, transport, port: 0, host: '127.0.0.1', appOptions: WITHOUT_ORDER_LIMITS })
  const port = runtime.server.address().port
  const base = `http://127.0.0.1:${port}/api/v1`
  runtime.emailDispatcher.start()                         // a second start is a no-op
  assert.equal((await post(base, '/storefront/orders', checkoutBody(await product()))).status, 201)
  assert.ok(await until(async () => (await one("SELECT count(*)::int AS n FROM email_outbox WHERE status='sent'")).n === 1))
  assert.equal(sent.length, 1, 'exactly one dispatcher loop delivered it once')

  const admin = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('prod_admin','prod@example.com','Prod','unused') RETURNING id")).id
  const token = createSessionToken()
  await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [admin, hashSessionToken(token)])
  const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/admin/realtime`, { headers: { Origin: config.appOrigin, Cookie: `sf_admin=${token}` } })
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
  const socketClosed = new Promise((resolve) => socket.once('close', resolve))

  assert.equal((await post(base, '/storefront/orders', checkoutBody(await product()))).status, 201)
  assert.ok(await until(() => sent.length === 2), 'second send in flight')
  let closed = false
  const closing = runtime.close().then(() => { closed = true })
  assert.equal(await socketClosed, 1001)
  await sleep(100)
  assert.equal(closed, false, 'shutdown waits for the in-flight email send')
  release()
  await closing
  assert.equal(await runtime.close(), undefined, 'a second close is harmless')
  assert.equal((await one("SELECT count(*)::int AS n FROM email_outbox WHERE status='sent'")).n, 2)
  await assert.rejects(fetch(`${base}/health`), 'the HTTP server is closed')
})

// Staging's Container sleeps after 15 idle minutes (cloudflare/worker.js): a stop and a later start of the runtime.
test('sleep cycle: a retry that falls due while stopped is sent at the next start without a request; the alert window, sessions and realtime carry over', async () => {
  await pool.query("INSERT INTO admins(username,email,name,password_hash) VALUES('sleep_admin','owner@shop.example','Owner','unused')")
  const sent = []
  let failOrderEmail = true
  const transport = {
    async send(email) {
      if (failOrderEmail && email.idempotencyKey.startsWith('outbox:')) { failOrderEmail = false; throw new EmailTransportError('test_unavailable') }
      sent.push({ key: email.idempotencyKey, subject: email.subject })
      return { providerMessageId: `fake-${sent.length}` }
    },
  }
  const start = async () => {
    const runtime = await startServer({ config, logger: silent, transport, port: 0, host: '127.0.0.1', appOptions: WITHOUT_ORDER_LIMITS })
    return { runtime, port: runtime.server.address().port, base: `http://127.0.0.1:${runtime.server.address().port}/api/v1` }
  }
  const alerts = () => sent.filter((email) => email.subject === 'Special Finds: Repeated failed Admin sign-ins').length
  const alertEvents = async () => (await one("SELECT count(*)::int AS n FROM security_events WHERE event='security_alert_failed_sign_ins'")).n
  const token = createSessionToken()
  const admin = (await one("SELECT id FROM admins WHERE username='sleep_admin'")).id
  await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [admin, hashSessionToken(token)])
  const openSocket = async (port) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/v1/admin/realtime`, { headers: { Origin: config.appOrigin, Cookie: `sf_admin=${token}` } })
    await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject) })
    return socket
  }

  const awake = await start()
  assert.equal((await post(awake.base, '/storefront/orders', checkoutBody(await product()))).status, 201)
  assert.ok(await until(async () => {
    const row = await one('SELECT status,attempt_count FROM email_outbox')
    return row.status === 'pending' && row.attempt_count === 1
  }), 'the first delivery failed and a retry is scheduled')
  const failures = await Promise.all(Array.from({ length: 12 }, (_, index) => post(awake.base, '/auth/login', { username: `guess${index}`, password: 'wrong password 1' })))
  assert.equal(failures.filter((response) => response.status === 401).length, 10)
  assert.ok(await until(() => alerts() === 1), 'one failed sign-in alert')
  const socket = await openSocket(awake.port)
  const socketClosed = new Promise((resolve) => socket.once('close', resolve))

  await awake.runtime.close()                                            // the Container is stopped after the idle timeout
  assert.equal(await socketClosed, 1001)
  await pool.query("UPDATE email_outbox SET next_attempt_at = now() - interval '1 second'")   // the retry falls due while asleep

  const woken = await start()                                            // the next request starts the Container again
  try {
    assert.ok(await until(async () => (await one('SELECT status FROM email_outbox')).status === 'sent'), 'sent at start, with no request')
    const row = await one('SELECT attempt_count,idempotency_key FROM email_outbox')
    assert.equal(row.attempt_count, 2)
    assert.deepEqual(sent.filter((email) => email.key.startsWith('outbox:')).map((email) => email.key), [row.idempotency_key], 'one send, same key')
    assert.equal((await post(woken.base, '/auth/login', { username: 'guess12', password: 'wrong password 1' })).status, 401)
    await sleep(100)
    assert.deepEqual([alerts(), await alertEvents()], [1, 1], 'still inside the alert window: no second alert after the restart')
    const again = await openSocket(woken.port)                           // the Admin session survives the sleep
    again.close()
  } finally { await woken.runtime.close() }
})

test('a failed listen releases everything and rethrows', async () => {
  const occupied = createServer()
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve))
  try {
    await assert.rejects(startServer({ config, logger: silent, transport: { async send() { return {} } }, port: occupied.address().port, host: '127.0.0.1' }), /EADDRINUSE/)
  } finally { await new Promise((resolve) => occupied.close(resolve)) }
})

test('the real entry point refuses unsafe production configuration without printing secrets', () => {
  const unsafe = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    NODE_ENV: 'production', DEPLOY_ENV: 'production', APP_ORIGIN: 'https://shop.example', PORT: '3999',
    DATABASE_URL: 'postgresql://sf_app:Sup3rS3cretPass@db.example:5432/special_finds?sslmode=verify-full',
    TRUST_PROXY: '1', MEDIA_STORAGE: 'local', MEDIA_DIR: '/srv/media',
    EMAIL_DELIVERY: 'resend', RESEND_API_KEY: 're_LIVElookingKEY123', RESEND_FROM_EMAIL: 'not-an-address',
  }
  for (const [env, expected] of [[unsafe, /RESEND_FROM_EMAIL/], [{ ...unsafe, RESEND_FROM_EMAIL: 'orders@shop.example', TRUST_PROXY: '' }, /TRUST_PROXY/], [{ ...unsafe, RESEND_FROM_EMAIL: 'orders@shop.example', DATABASE_URL: 'postgresql://sf_app:Sup3rS3cretPass@db.example:5432/special_finds_test?sslmode=verify-full' }, /development or test database/]]) {
    for (const script of ['server/server.js', 'server/db/migrate.js']) {
      const result = spawnSync(process.execPath, [script], { env, encoding: 'utf8', timeout: 15_000 })
      assert.equal(result.status, 1, `${script} exits non-zero`)
      assert.match(result.stderr, expected, script)
      assert.doesNotMatch(`${result.stdout}${result.stderr}`, /Sup3rS3cretPass|re_LIVElookingKEY123|listening/, script)
    }
  }
})

test('API responses are no-store, liveness needs no database, readiness does, media stays cacheable', async () => {
  const down = { query: async () => { throw new Error('connection refused postgresql://u:pw@db') } }
  const app = createApp({ db: down, config, logger: silent })
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const live = await fetch(`${base}/api/v1/health/live`)
    assert.deepEqual([live.status, await live.json(), live.headers.get('cache-control')], [200, { status: 'ok' }, 'no-store'])
    const ready = await fetch(`${base}/api/v1/health`)
    const readyBody = await ready.text()
    assert.equal(ready.status, 503)
    assert.doesNotMatch(readyBody, /postgresql|refused|pw/)
    for (const [method, path] of [['GET', '/api/v1/admin/orders'], ['POST', '/api/v1/admin/orders/1/confirm'], ['GET', '/api/v1/nope']]) {
      const response = await fetch(`${base}${path}`, { method, headers: method === 'POST' ? { Origin: 'https://evil.example' } : {} })
      assert.equal(response.headers.get('cache-control'), 'no-store', `${method} ${path} ${response.status}`)
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
      assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    }
    assert.notEqual((await fetch(`${base}/media/missing.jpg`)).headers.get('cache-control'), 'no-store', 'public media keeps its own caching')
  } finally { await new Promise((resolve) => server.close(resolve)) }
})

test('TRUST_PROXY: 0 ignores forwarded addresses; a hop count lets distinct clients have distinct limits', async () => {
  async function attempts(trustProxy, forwarded) {
    const app = createApp({ db: pool, config: { ...config, trustProxy }, logger: silent, ...WITHOUT_ORDER_LIMITS, trackRateLimiter: createLoginRateLimiter({ limit: 1 }) })
    const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
    try {
      const statuses = []
      for (const ip of forwarded) statuses.push((await post(`http://127.0.0.1:${server.address().port}/api/v1`, '/storefront/track-order', { trackingId: 'SF-AAAAAA', phone: '70 123 456' }, { 'X-Forwarded-For': ip })).status)
      return statuses
    } finally { await new Promise((resolve) => server.close(resolve)) }
  }
  assert.deepEqual(await attempts(0, ['203.0.113.1', '203.0.113.2']), [404, 429], 'spoofed X-Forwarded-For cannot dodge the limit')
  assert.deepEqual(await attempts(1, ['203.0.113.1', '203.0.113.2', '203.0.113.1']), [404, 404, 429], 'behind one proxy, each client has its own bucket')
  assert.deepEqual(await attempts(1, ['198.51.100.9, 203.0.113.1', '198.51.100.8, 203.0.113.1']), [404, 429], 'only the hop the proxy appended is trusted')
})

test('COD only (D24): Whish recording is refused for the Admin too; COD revenue and stock still move only on dispatch', async () => {
  const runtime = await startServer({ config, logger: silent, port: 0, host: '127.0.0.1', appOptions: WITHOUT_ORDER_LIMITS })
  const base = `http://127.0.0.1:${runtime.server.address().port}/api/v1`
  try {
    const item = await product()
    const order = (await (await post(base, '/storefront/orders', checkoutBody(item))).json()).order
    const id = String((await one('SELECT id FROM orders WHERE tracking_id=$1', [order.reference])).id)
    const admin = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('whish_admin','whish@example.com','Whish','unused') RETURNING id")).id
    const token = createSessionToken()
    await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [admin, hashSessionToken(token)])
    const asAdmin = (path, body) => post(base, `/admin/orders/${id}/${path}`, body, { Cookie: `sf_admin=${token}` })
    const stock = async () => one('SELECT stock,reserved::int AS reserved FROM product_variants JOIN variant_stock ON variant_stock.variant_id=product_variants.id WHERE product_variants.id=$1', [item.variantId])

    assert.equal((await post(base, `/admin/orders/${id}/mark-whish-paid`, { publicId: 'WH-1' })).status, 401, 'no customer or anonymous path')
    assert.equal((await asAdmin('mark-whish-paid', { publicId: 'WH-1' })).status, 409, 'refused before Confirm')
    assert.equal((await asAdmin('confirm', {})).status, 200)
    assert.equal((await asAdmin('mark-whish-paid', { publicId: 'WH-PROD-1' })).status, 409, 'refused after Confirm')
    assert.deepEqual(await stock(), { stock: 3, reserved: 1 })
    assert.equal((await one('SELECT count(*)::int AS n FROM payment_transactions')).n, 0)
    assert.equal((await asAdmin('out-for-delivery', {})).status, 200)
    assert.deepEqual(await stock(), { stock: 2, reserved: 0 }, 'dispatch moves the stock')
    assert.equal((await asAdmin('delivery-failed', {})).status, 200)
    assert.deepEqual(await stock(), { stock: 3, reserved: 0 }, 'delivery failure restores it')
    assert.deepEqual((await pool.query('SELECT kind,method,amount_cents,whish_public_id FROM payment_transactions ORDER BY id')).rows, [
      { kind: 'payment', method: 'cod', amount_cents: 4500, whish_public_id: null }, { kind: 'reversal', method: 'cod', amount_cents: -4500, whish_public_id: null },
    ], 'COD paid at dispatch, reversed on failure')
    const tracked = await (await post(base, '/storefront/track-order', { trackingId: order.reference, phone: '70 123 456' })).text()
    assert.doesNotMatch(tracked, /WH-PROD|whish/i, 'the Public ID is never public')
  } finally { await runtime.close() }
})

// --- Step 8 Gates 2-4: the production configuration path, end to end (test database, no network) ---

const MEDIA_ROOT = path.join(os.tmpdir(), `sf-prod-media-${process.pid}`)
const PRODUCTION = {
  NODE_ENV: 'production', DEPLOY_ENV: 'production', APP_ORIGIN: 'https://shop.example', PORT: '3999',
  DATABASE_URL: 'postgresql://sf_app:Sup3rS3cretPass@db.example:5432/special_finds?sslmode=verify-full',
  TRUST_PROXY: '1', MEDIA_STORAGE: 'local', MEDIA_DIR: MEDIA_ROOT,
  EMAIL_DELIVERY: 'resend', RESEND_API_KEY: KEY, RESEND_FROM_EMAIL: 'orders@shop.example',
}
// The real production config object (NODE_ENV=production behaviour: cookies, links, email, storage), pointed at the
// isolated test database, which it names as such: production proper runs only on a bootstrapped database as the
// restricted runtime role, which the Docker suites test (staging-runtime-role.test.js).
const productionConfig = (overrides = {}) => ({ ...loadConfig({ ...PRODUCTION, ...overrides }), databaseUrl: config.databaseUrl, deployEnv: 'test' })
const SITE = { Origin: 'https://shop.example' }
async function startProduction({ overrides, answers = [{ body: { id: 'resend-ok' } }], ...options } = {}) {
  const prodConfig = productionConfig(overrides)
  const resend = fakeResend(...answers)
  const runtime = await startServer({ config: prodConfig, logger: silent, transport: configuredTransport(prodConfig, { fetchImpl: resend.fetchImpl }), port: 0, host: '127.0.0.1', appOptions: WITHOUT_ORDER_LIMITS, ...options })
  return { runtime, resend, base: `http://127.0.0.1:${runtime.server.address().port}`, config: prodConfig }
}
const prodPost = (base, path, body, headers = {}) => fetch(`${base}/api/v1${path}`, { method: 'POST', headers: { ...SITE, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })
async function adminSession(name = 'prod_admin') {
  const admin = (await one('INSERT INTO admins(username,email,name,password_hash) VALUES($1,$2,$3,$4) RETURNING id', [name, `${name}@example.com`, name, 'unused'])).id
  const token = createSessionToken()
  await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [admin, hashSessionToken(token)])
  return `__Host-sf_admin=${token}`
}
const business = async (orderId, variantId) => ({
  order: await one('SELECT * FROM orders WHERE id=$1', [orderId]),
  stock: await one('SELECT stock,reserved FROM product_variants JOIN variant_stock ON variant_stock.variant_id=product_variants.id WHERE product_variants.id=$1', [variantId]),
  history: (await one('SELECT count(*)::int AS n FROM order_status_history WHERE order_id=$1', [orderId])).n,
  bell: (await one('SELECT count(*)::int AS n FROM admin_notifications')).n,
  payments: (await one('SELECT count(*)::int AS n FROM payment_transactions')).n,
})

test('production config path: Resend transport, one dispatcher, HTTPS links, sent with the provider id', async () => {
  await pool.query("UPDATE store_settings SET order_notification_email='owner@shop.example'")
  const { runtime, resend, base } = await startProduction({ answers: [{ body: { id: 'resend-1' } }, { body: { id: 'resend-2' } }] })
  try {
    assert.ok(runtime.emailDispatcher)
    assert.equal((await prodPost(base, '/storefront/orders', checkoutBody(await product()))).status, 201)
    assert.ok(await until(async () => (await one("SELECT count(*)::int AS n FROM email_outbox WHERE status='sent'")).n === 2))
    assert.equal(resend.calls.length, 2, 'one send per logical email: a single dispatcher loop')
    for (const call of resend.calls) {
      assert.equal(call.url, RESEND_EMAILS_URL)
      assert.equal(call.headers.Authorization, `Bearer ${KEY}`)
      assert.equal(call.body.from, 'Special Finds <orders@shop.example>')
      assert.doesNotMatch(`${call.body.text}${call.body.html}`, /http:\/\/|ws:\/\//, 'no mixed-content links')
    }
    const customer = resend.calls.find((call) => call.body.to === 'maya@gmail.com')
    assert.match(customer.body.text, /https:\/\/shop\.example\/track-order/)
    assert.deepEqual((await pool.query('SELECT provider_message_id FROM email_outbox ORDER BY id')).rows.map((row) => row.provider_message_id).sort(), ['resend-1', 'resend-2'])
  } finally { await runtime.close() }
})

test('production with EMAIL_DELIVERY=disabled: no dispatcher, a startup warning, rows stay pending', async () => {
  const { runtime, base } = await startProduction({ overrides: { EMAIL_DELIVERY: 'disabled', RESEND_API_KEY: '' } })
  try {
    assert.equal(runtime.emailDispatcher, null)
    assert.equal((await prodPost(base, '/storefront/orders', checkoutBody(await product()))).status, 201)
    await sleep(300)
    assert.deepEqual(await one('SELECT status,attempt_count,sent_at FROM email_outbox'), { status: 'pending', attempt_count: 0, sent_at: null })
  } finally { await runtime.close() }
  // The real entry point: production starts only once its database role is verified, so an unreachable database
  // means no listening port (the Docker suite shows it starting on a bootstrapped one, with this warning).
  const { spawnSync } = await import('node:child_process')
  const result = spawnSync(process.execPath, ['server/server.js'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...PRODUCTION, PORT: '3998', DATABASE_URL: 'postgresql://nobody:Sup3rS3cretPass@localhost:5432/special_finds_absent', EMAIL_DELIVERY: 'disabled', RESEND_API_KEY: '' }, encoding: 'utf8', timeout: 30_000 })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Server failed to start\./)
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /Sup3rS3cretPass|special_finds_absent|re_|listening/)
})

test('Resend failures through the production runtime keep Step 6 semantics and never touch the Order', async () => {
  const cases = [
    [{ status: 429, body: { name: 'rate_limit_exceeded' } }, 'pending', 'resend_rate_limited'],
    [{ status: 500, body: { name: 'application_error' } }, 'pending', 'resend_unavailable'],
    [Object.assign(new Error('timeout'), { name: 'TimeoutError' }), 'pending', 'transport_timeout'],
    [new TypeError('fetch failed'), 'pending', 'resend_unreachable'],
    [{ status: 400, body: { name: 'validation_error' } }, 'failed', 'resend_invalid_request'],
    [{ status: 401, body: { name: 'missing_api_key' } }, 'failed', 'resend_unauthorized'],
    [{ status: 403, body: { name: 'validation_error' } }, 'failed', 'resend_sender_rejected'],
    [{ status: 409, body: { name: 'invalid_idempotent_request' } }, 'failed', 'resend_idempotency_conflict'],
    [{ status: 200, body: 'not json at all' }, 'sent', null],
  ]
  for (const [answer, status, code] of cases) {
    await resetTestDatabase(pool)
    await pool.query('UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900')
    const item = await product()
    const { runtime, base } = await startProduction({ answers: [answer] })
    try {
      const placed = (await (await prodPost(base, '/storefront/orders', checkoutBody(item))).json()).order
      const orderId = (await one('SELECT id FROM orders WHERE tracking_id=$1', [placed.reference])).id
      assert.ok(await until(async () => (await one('SELECT attempt_count FROM email_outbox')).attempt_count === 1 && (await one('SELECT status FROM email_outbox')).status !== 'processing'), code)
      const before = await business(orderId, item.variantId)
      const row = await one('SELECT status,last_error_code,provider_message_id FROM email_outbox')
      assert.deepEqual([row.status, row.last_error_code], [status, code], JSON.stringify(answer))
      assert.equal(row.provider_message_id, null)
      await sleep(100)
      assert.deepEqual(await business(orderId, item.variantId), before)
      assert.deepEqual([before.order.status, before.order.payment_status, before.stock.reserved, before.history, before.bell, before.payments], ['pending_confirmation', 'unpaid', '1', 1, 1, 0])
    } finally { await runtime.close() }
  }
})

test('production login sets a __Host- cookie: Secure, HttpOnly, SameSite=Strict, Path=/, no Domain', async () => {
  const { hashPassword } = await import('../security/password.js')
  await pool.query('INSERT INTO admins(username,email,name,password_hash) VALUES($1,$2,$3,$4)', ['owner', 'owner@shop.example', 'Owner', await hashPassword('correct horse battery staple')])
  const { runtime, base } = await startProduction()
  try {
    const response = await prodPost(base, '/auth/login', { username: 'owner', password: 'correct horse battery staple' })
    assert.equal(response.status, 200)
    const cookie = response.headers.get('set-cookie')
    assert.match(cookie, /^__Host-sf_admin=[A-Za-z0-9_-]{43}; /)
    for (const part of ['Path=/', 'HttpOnly', 'SameSite=Strict', 'Secure']) assert.ok(cookie.split('; ').includes(part), part)
    assert.doesNotMatch(cookie, /Domain=/i)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const session = cookie.split(';')[0]
    assert.equal((await fetch(`${base}/api/v1/admin/orders`, { headers: { Cookie: session } })).status, 200)
    assert.equal((await fetch(`${base}/api/v1/admin/orders`, { headers: { Cookie: session.replace('__Host-sf_admin', 'sf_admin') } })).status, 401, 'the dev cookie name means nothing in production')
    assert.equal((await prodPost(base, '/auth/login', { username: 'owner', password: 'correct horse battery staple' }, { Origin: 'https://evil.example' })).status, 403)
  } finally { await runtime.close() }
})

test('proxy topologies: direct, one hop and two hops never let a client pick its rate-limit identity', async () => {
  async function trackStatuses(trustProxy, requests) {
    const app = createApp({ db: pool, config: { ...config, trustProxy }, logger: silent, ...WITHOUT_ORDER_LIMITS, trackRateLimiter: createLoginRateLimiter({ limit: 1 }) })
    const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
    try {
      const out = []
      for (const headers of requests) out.push((await post(`http://127.0.0.1:${server.address().port}/api/v1`, '/storefront/track-order', { trackingId: 'SF-AAAAAA', phone: '70 123 456' }, headers)).status)
      return out
    } finally { await new Promise((resolve) => server.close(resolve)) }
  }
  assert.deepEqual(await trackStatuses(0, [{ Forwarded: 'for=203.0.113.1' }, { Forwarded: 'for=203.0.113.2' }]), [404, 429], 'Forwarded is never trusted')
  assert.deepEqual(await trackStatuses(1, [{ Forwarded: 'for=203.0.113.1', 'X-Forwarded-For': '198.51.100.1' }, { Forwarded: 'for=203.0.113.2', 'X-Forwarded-For': '198.51.100.1' }]), [404, 429])
  // Two hops: client, proxy A appended by proxy B. Only the entry two hops in is the client.
  assert.deepEqual(await trackStatuses(2, [
    { 'X-Forwarded-For': 'spoof-1, 198.51.100.7, 10.0.0.2' }, { 'X-Forwarded-For': 'spoof-2, 198.51.100.7, 10.0.0.2' }, { 'X-Forwarded-For': '198.51.100.8, 10.0.0.2' },
  ]), [404, 429, 404])

  // Login behind one proxy: a hostile address exhausting its bucket does not lock out another visitor.
  const app = createApp({ db: pool, config: { ...config, trustProxy: 1 }, logger: silent, ...WITHOUT_ORDER_LIMITS, authRateLimiter: createLoginRateLimiter({ limit: 2 }) })
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
  try {
    const login = (ip, username) => post(`http://127.0.0.1:${server.address().port}/api/v1`, '/auth/login', { username, password: 'wrong-password-123' }, { 'X-Forwarded-For': ip })
    const hostile = []
    for (let i = 0; i < 4; i += 1) hostile.push((await login('203.0.113.66', `attacker${i}`)).status)
    assert.deepEqual(hostile, [401, 401, 429, 429])
    assert.equal((await login('198.51.100.20', 'owner')).status, 401, 'an unrelated visitor is not throttled')
  } finally { await new Promise((resolve) => server.close(resolve)) }
})

test('no-store on every API outcome (200/401/403/404/409/422/500), with no internals in 5xx bodies', async () => {
  const failing = { query: async () => { throw new Error('relation "orders" does not exist at C:\\srv\\app\\server.js SELECT * FROM orders password=hunter2') }, connect: async () => { throw new Error('connect ECONNREFUSED db.internal:5432') } }
  const app = createApp({ db: failing, config, logger: silent })
  const server = await new Promise((resolve) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)) })
  const base = `http://127.0.0.1:${server.address().port}/api/v1`
  try {
    const checks = [
      ['POST', '/storefront/orders', { lines: [] }, 422], ['POST', '/storefront/orders', checkoutBody({ productId: '1', variantId: '1' }), 500],
      ['GET', '/storefront/products', undefined, 500], ['GET', '/health', undefined, 503], ['GET', '/admin/orders', undefined, 401], ['GET', '/nowhere', undefined, 404],
    ]
    for (const [method, path, body, expected] of checks) {
      const response = await fetch(`${base}${path}`, { method, headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
      const text = await response.text()
      assert.equal(response.status, expected, `${method} ${path}`)
      assert.equal(response.headers.get('cache-control'), 'no-store', `${method} ${path}`)
      assert.doesNotMatch(text, /relation|SELECT|hunter2|ECONNREFUSED|db\.internal|C:\\\\|server\.js|stack/i, `${method} ${path}`)
    }
  } finally { await new Promise((resolve) => server.close(resolve)) }
  const { runtime, base: prodBase } = await startProduction()
  try {
    const cookie = await adminSession()
    const order = (await (await prodPost(prodBase, '/storefront/orders', checkoutBody(await product()))).json()).order
    const id = (await one('SELECT id FROM orders WHERE tracking_id=$1', [order.reference])).id
    const conflict = await prodPost(prodBase, `/admin/orders/${id}/out-for-delivery`, {}, { Cookie: cookie })
    assert.deepEqual([conflict.status, conflict.headers.get('cache-control')], [409, 'no-store'])
    const ok = await fetch(`${prodBase}/api/v1/admin/orders/${id}`, { headers: { Cookie: cookie } })
    assert.deepEqual([ok.status, ok.headers.get('cache-control')], [200, 'no-store'])
    assert.equal((await prodPost(prodBase, `/admin/orders/${id}/confirm`, {}, { Cookie: cookie, Origin: 'https://shop.example.evil.example' })).headers.get('cache-control'), 'no-store')
  } finally { await runtime.close() }
})

test('production media: absolute persistent directory, same-origin /media URLs, no disk paths, no traversal', async () => {
  const sharp = (await import('sharp')).default
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#c08080' } }).png().toBuffer()
  const { runtime, base, config: prodConfig } = await startProduction()
  try {
    assert.equal(prodConfig.mediaDir, MEDIA_ROOT)
    const cookie = await adminSession()
    const upload = await fetch(`${base}/api/v1/admin/media`, { method: 'POST', headers: { ...SITE, Cookie: cookie, 'Content-Type': 'image/png', 'X-File-Name': '../../etc/passwd.png' }, body: png })
    const text = await upload.text()
    assert.equal(upload.status, 201, text)
    assert.ok(!text.includes(MEDIA_ROOT) && !text.includes(MEDIA_ROOT.replaceAll('\\', '\\\\')) && !/\.\.[\\/]|[\\/]etc[\\/]/.test(text), 'no disk path or client path leaks into the DTO')
    assert.equal(JSON.parse(text).media.fileName, 'passwd.png', 'the client name is reduced to its basename')
    const url = JSON.parse(text).media.url
    assert.match(url, /^\/media\/[0-9a-f-]{36}\.png$/)
    const served = await fetch(`${base}${url}`)
    assert.deepEqual([served.status, served.headers.get('content-type'), served.headers.get('cache-control')], [200, 'image/png', 'public, max-age=31536000, immutable'])
    const { readdir } = await import('node:fs/promises')
    assert.deepEqual(await readdir(MEDIA_ROOT), [url.slice('/media/'.length)], 'the file lives in MEDIA_DIR under its opaque key')
    for (const probe of ['/media/..%2f..%2fpackage.json', '/media/%2e%2e/%2e%2e/package.json', '/media/..\\..\\package.json', '/media/package.json', `/media/${url.slice(7).replace('.png', '.jpg')}`]) {
      const response = await fetch(`${base}${probe}`)
      assert.equal(response.status, 404, probe)
      assert.doesNotMatch(await response.text(), /"name": "special-finds"|dependencies/, probe)
    }
  } finally {
    await runtime.close()
    await (await import('node:fs/promises')).rm(MEDIA_ROOT, { recursive: true, force: true })
  }
})

test('the startup matrix: every unsafe production config exits before listening, without secrets', () => {
  const base = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...PRODUCTION, RESEND_API_KEY: 're_LIVElookingKEY123' }
  const cases = [
    [{ DATABASE_URL: '' }, /DATABASE_URL is required/],
    [{ DATABASE_URL: 'postgresql://sf_app:Sup3rS3cretPass@db.example:5432/special_finds' }, /sslmode/],
    [{ DATABASE_URL: 'postgresql://sf_app:Sup3rS3cretPass@db.example:99999/special_finds?sslmode=verify-full' }, /DATABASE_URL must be a valid URL/],
    [{ DATABASE_URL: 'postgresql://sf_app:Sup3r@S3cret@Pass@db.example/special_finds_dev?sslmode=verify-full' }, /development or test database|valid URL/],
    [{ APP_ORIGIN: 'https://user:Sup3rS3cretPass@shop.example' }, /APP_ORIGIN/],
    [{ APP_ORIGIN: 'ftp://shop.example' }, /APP_ORIGIN must use/],
    [{ APP_ORIGIN: '' }, /APP_ORIGIN is required/],
    [{ PORT: '80a' }, /PORT/], [{ PORT: '70000' }, /PORT/],
    [{ TRUST_PROXY: '-1' }, /TRUST_PROXY/], [{ TRUST_PROXY: '1.5' }, /TRUST_PROXY/],
    [{ MEDIA_STORAGE: 'r2' }, /R2_ACCOUNT_ID/], [{ MEDIA_DIR: './media' }, /MEDIA_DIR/],
    [{ EMAIL_DELIVERY: 'Resend' }, /EMAIL_DELIVERY/],
    [{ RESEND_FROM_EMAIL: 'Special Finds <orders@shop.example>' }, /RESEND_FROM_EMAIL/],
    [{ RESEND_API_KEY: '' }, /RESEND_API_KEY/],
    [{ NODE_ENV: 'prod' }, /NODE_ENV/],
  ]
  for (const [change, expected] of cases) {
    const result = spawnSync(process.execPath, ['server/server.js'], { env: { ...base, ...change }, encoding: 'utf8', timeout: 15_000 })
    const output = `${result.stdout}${result.stderr}`
    assert.equal(result.status, 1, JSON.stringify(change))
    assert.match(output, expected, JSON.stringify(change))
    assert.doesNotMatch(output, /Sup3rS3cretPass|S3cret|re_LIVElookingKEY123|listening/, JSON.stringify(change))
  }
  const unreachable = spawnSync(process.execPath, ['server/db/migrate.js'], { env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:5173', DATABASE_URL: 'postgresql://nobody:Sup3rS3cretPass@127.0.0.1:1/special_finds_dev' }, encoding: 'utf8', timeout: 30_000 })
  assert.equal(unreachable.status, 1, 'a migration that cannot run exits non-zero')
  assert.doesNotMatch(`${unreachable.stdout}${unreachable.stderr}`, /Sup3rS3cretPass/)
})

test('database TLS settings pass through to pg verbatim; production never weakens them', async () => {
  const { parse } = await import('pg-connection-string')
  const prodConfig = loadConfig(PRODUCTION)
  assert.equal(new URL(prodConfig.databaseUrl).searchParams.get('sslmode'), 'verify-full')
  const parsed = parse(prodConfig.databaseUrl)
  assert.ok(parsed.ssl && parsed.ssl.rejectUnauthorized !== false, 'certificates are verified')
  assert.equal(prodConfig.pgPoolMax, 10)
})

test('shutdown under load: a stalled request, a live socket and an in-flight send all settle, bounded', async () => {
  const net = await import('node:net')
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const transport = { async send() { await gate; return { providerMessageId: 'late' } } }
  const runtime = await startServer({ config, logger: silent, transport, port: 0, host: '127.0.0.1', appOptions: WITHOUT_ORDER_LIMITS, shutdownGraceMs: 300 })
  const port = runtime.server.address().port
  assert.equal((await post(`http://127.0.0.1:${port}/api/v1`, '/storefront/orders', checkoutBody(await product()))).status, 201)
  assert.ok(await until(async () => (await one("SELECT count(*)::int AS n FROM email_outbox WHERE status='processing'")).n === 1))
  const stalled = net.connect(port, '127.0.0.1')
  await new Promise((resolve) => stalled.once('connect', resolve))
  stalled.write(`POST /api/v1/storefront/orders HTTP/1.1\r\nHost: x\r\nOrigin: ${config.appOrigin}\r\nContent-Type: application/json\r\nContent-Length: 500\r\n\r\n{"checkoutKey":`)
  stalled.on('error', () => {})
  const stalledClosed = new Promise((resolve) => stalled.once('close', resolve))
  const started = Date.now()
  const closing = runtime.close()
  await sleep(150)
  release()
  await closing
  await stalledClosed
  assert.ok(Date.now() - started < 3_000, `shutdown took ${Date.now() - started}ms`)
  assert.equal((await one('SELECT status FROM email_outbox')).status, 'sent', 'the in-flight send finished first')
  assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n, 1, 'the stalled request created nothing')
})

test('COD only (D24) under attack: anonymous, cross-site, tampered and concurrent Whish requests all fail and record nothing', async () => {
  const { runtime, base } = await startProduction()
  try {
    const cookie = await adminSession()
    const item = await product()
    const order = (await (await prodPost(base, '/storefront/orders', checkoutBody(item))).json()).order
    const id = (await one('SELECT id FROM orders WHERE tracking_id=$1', [order.reference])).id
    const pay = (body, headers = {}) => prodPost(base, `/admin/orders/${id}/mark-whish-paid`, body, { Cookie: cookie, ...headers })
    assert.equal((await prodPost(base, `/admin/orders/${id}/mark-whish-paid`, { publicId: 'WH-A' })).status, 401)
    assert.equal((await pay({ publicId: 'WH-A' }, { Origin: 'https://evil.example' })).status, 403)
    assert.equal((await prodPost(base, `/admin/orders/${id}/confirm`, {}, { Cookie: cookie })).status, 200)
    for (const body of [{ publicId: 'WH-A', amountCents: 1 }, { publicId: 'WH-A', status: 'paid' }, { publicId: ['WH-A'] }, { publicId: 'x'.repeat(65) }, {}]) assert.equal((await pay(body)).status, 409, JSON.stringify(body))
    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => pay({ publicId: `WH-RACE-${index}` })))
    assert.deepEqual(results.map((response) => response.status), Array(6).fill(409))
    assert.equal((await one('SELECT count(*)::int AS n FROM payment_transactions')).n, 0)
    assert.equal((await one('SELECT count(*)::int AS n FROM stock_movements')).n, 0)
    const publicText = `${await (await prodPost(base, '/storefront/track-order', { trackingId: order.reference, phone: '70 123 456' })).text()}${await (await fetch(`${base}/api/v1/storefront/products`)).text()}`
    assert.doesNotMatch(publicText, /WH-RACE|whish|payment_transactions|admin/i)
  } finally { await runtime.close() }
})
