import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import WebSocket from 'ws'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { ADMIN_REALTIME_PATH, NEW_ORDER_EVENT, createAdminRealtime } from '../realtime/adminRealtime.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createAuthService } from '../services/authService.js'
import { resetTestDatabase } from './database.js'
import { WITHOUT_ORDER_LIMITS } from './test-limits.js'

const silent = { error() {}, warn() {}, info() {} }
let config, pool, stack, adminId, cookie, sequence = 0
const one = async (sql, values) => (await pool.query(sql, values)).rows[0]
const count = async (table) => (await one(`SELECT count(*)::int AS count FROM ${table}`)).count
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// A regression must fail its own test, not hang the file waiting for a close that never comes.
const closeCode = (client, ms = 3_000) => Promise.race([client.closed, sleep(ms).then(() => 'still open')])
async function until(check, timeout = 3_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(20)) if (await check()) return true
  return false
}

async function startStack({ nodeEnv = config.nodeEnv, heartbeatMs = 60_000, authService = createAuthService(pool), maxBufferedBytes } = {}) {
  const stackConfig = { ...config, nodeEnv }
  const realtime = createAdminRealtime({ authService, config: stackConfig, logger: silent, heartbeatMs, maxBufferedBytes })
  const server = createServer(createApp({ db: pool, config: stackConfig, logger: silent, realtime, ...WITHOUT_ORDER_LIMITS }))
  realtime.attach(server)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    realtime,
    http: `http://127.0.0.1:${port}/api/v1`,
    ws: `ws://127.0.0.1:${port}${ADMIN_REALTIME_PATH}`,
    async close() {
      const closed = new Promise((resolve) => server.close(resolve))
      await realtime.close()
      await closed
    },
  }
}

async function session(admin = adminId, { expired = false } = {}) {
  const token = createSessionToken()
  await pool.query(expired
    ? "INSERT INTO admin_sessions(admin_id,token_hash,created_at,last_seen_at,expires_at) VALUES($1,$2,now()-interval '2 days',now()-interval '2 days',now()-interval '1 day')"
    : "INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [admin, hashSessionToken(token)])
  return { token, cookie: `sf_admin=${token}` }
}

// Resolves with { status: 101, socket, events, raw, closed } or { status } for a refused upgrade.
function connect({ url = stack.ws, headers = { Origin: config.appOrigin, Cookie: cookie }, ...options } = {}) {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, { headers, ...options })
    const events = []; const raw = []
    const closed = new Promise((done) => socket.once('close', (code) => done(code)))
    socket.on('message', (data) => { raw.push(String(data)); events.push(JSON.parse(String(data))) })
    socket.once('open', () => resolve({ status: 101, socket, events, raw, closed }))
    socket.once('unexpected-response', (req, res) => { resolve({ status: res.statusCode }); req.destroy() })
    socket.on('error', () => resolve({ status: 'error' }))
  })
}

async function product() {
  sequence += 1
  const created = await one("INSERT INTO products(status,name,slug,sku,base_price_cents,base_sale_price_cents) VALUES('active',$1,$2,$3,5000,4000) RETURNING id", [`Live Bag ${sequence}`, `live-bag-${sequence}`, `RT-${sequence}`])
  const variant = await one("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',5,true) RETURNING id", [created.id])
  return { productId: String(created.id), variantId: String(variant.id) }
}
const checkoutBody = (item) => ({
  checkoutKey: crypto.randomUUID(),
  customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456' },
  delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: '', notes: '' },
  lines: [{ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: 5000, expectedUnitCents: 4000 }],
  expected: { subtotalCents: 4000, deliveryFeeCents: 500, totalCents: 4500 },
})
const api = (method, path, { body, session: sessionCookie = cookie, base = stack.http } = {}) => fetch(`${base}${path}`, {
  method,
  headers: { Origin: config.appOrigin, Cookie: sessionCookie, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body),
})
async function placeOrder(body) {
  const response = await api('POST', '/storefront/orders', { body: body ?? checkoutBody(await product()), session: '' })
  assert.equal(response.status, body ? response.status : 201)
  return (await response.json()).order
}
const orderId = async (order) => String((await one('SELECT id FROM orders WHERE tracking_id=$1', [order.reference])).id)

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  stack = await startStack()
})

beforeEach(async () => {
  await resetTestDatabase(pool); sequence = 0
  await pool.query('UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900')
  adminId = String((await one("INSERT INTO admins(username,email,name,password_hash) VALUES('rt_admin','rt@example.com','Realtime Admin','unused') RETURNING id")).id)
  cookie = (await session()).cookie
  // A socket closed at the end of the previous test may still be deregistering.
  assert.ok(await until(() => stack.realtime.connections().length === 0), 'registry starts empty')
})

after(async () => {
  await stack.close()
  await pool.end()
})

test('a valid Admin session from the app origin connects and is registered under its server-side identity', async () => {
  const client = await connect()
  assert.equal(client.status, 101)
  assert.deepEqual(stack.realtime.connections().map(({ adminId: id }) => id), [adminId])
  client.socket.close()
  assert.ok(await until(() => stack.realtime.connections().length === 0))
})

test('missing, malformed, invalid, expired, revoked and disabled sessions are refused with 401', async () => {
  const expired = await session(adminId, { expired: true })
  const revoked = await session()
  await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hashSessionToken(revoked.token)])
  const other = String((await one("INSERT INTO admins(username,email,name,password_hash,is_enabled) VALUES('rt_off','off@example.com','Off','unused',true) RETURNING id")).id)
  const disabled = await session(other)
  await pool.query('UPDATE admins SET is_enabled=false WHERE id=$1', [other])
  for (const bad of [undefined, 'sf_admin=', 'sf_admin=invalid', `sf_admin=${'a'.repeat(43)}`, expired.cookie, revoked.cookie, disabled.cookie, `${cookie}; ${cookie}`, cookie.replace('sf_admin', '__Host-sf_admin')]) {
    const headers = { Origin: config.appOrigin }
    if (bad !== undefined) headers.Cookie = bad
    assert.equal((await connect({ headers })).status, 401, String(bad))
  }
  assert.equal(stack.realtime.connections().length, 0)
})

test('Origin must match exactly: cross-site hijacking with a valid cookie is refused', async () => {
  const origin = new URL(config.appOrigin)
  const attacks = [
    'https://evil.example', `${config.appOrigin}.evil.example`, `${origin.protocol}//evil.${origin.host}`, `${config.appOrigin}/`,
    `${config.appOrigin}0`, config.appOrigin.toUpperCase(), 'null', 'not a url', `${config.appOrigin} x`,
    `${origin.protocol === 'https:' ? 'http:' : 'https:'}//${origin.host}`,
  ]
  for (const attack of attacks) assert.equal((await connect({ headers: { Origin: attack, Cookie: cookie } })).status, 403, attack)
  // Two Origin headers are never one exact match.
  const status = await new Promise((resolve) => {
    const req = httpRequest(stack.ws.replace('ws:', 'http:'), { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Cookie: cookie } })
    req.setHeader('Origin', [config.appOrigin, config.appOrigin])
    req.on('response', (res) => { resolve(res.statusCode); res.resume() })
    req.on('upgrade', (_res, socket) => { resolve(101); socket.destroy() })
    req.end()
  })
  assert.equal(status, 403)
  assert.equal(stack.realtime.connections().length, 0)
  // Development convention matches HTTP: a missing Origin (non-browser tool) is allowed outside production.
  const tool = await connect({ headers: { Cookie: cookie } })
  assert.equal(tool.status, 101)
  tool.socket.close()

  const production = await startStack({ nodeEnv: 'production' })
  try {
    const productionCookie = cookie.replace('sf_admin', '__Host-sf_admin')
    for (const headers of [{ Cookie: productionCookie }, { Origin: 'null', Cookie: productionCookie }, { Origin: 'https://evil.example', Cookie: productionCookie }]) {
      assert.equal((await connect({ url: production.ws, headers })).status, 403, JSON.stringify(headers))
    }
    assert.equal((await connect({ url: production.ws, headers: { Origin: config.appOrigin, Cookie: cookie } })).status, 401, 'production reads only the __Host- cookie')
    const valid = await connect({ url: production.ws, headers: { Origin: config.appOrigin, Cookie: productionCookie } })
    assert.equal(valid.status, 101)
    valid.socket.close()
  } finally { await production.close() }
})

test('only the one Admin realtime path upgrades', async () => {
  const base = stack.ws.replace(ADMIN_REALTIME_PATH, '')
  for (const path of ['/ws', '/api/v1/storefront/realtime', `${ADMIN_REALTIME_PATH}/x`, `${ADMIN_REALTIME_PATH}2`, '/api/v1/admin/Realtime']) {
    assert.equal((await connect({ url: `${base}${path}` })).status, 404, path)
  }
})

test('a committed new Order sends exactly the minimal invalidation, and HTTP holds the durable notification', async () => {
  const client = await connect()
  const order = await placeOrder()
  assert.ok(await until(() => client.events.length === 1))
  assert.deepEqual(client.raw, [JSON.stringify(NEW_ORDER_EVENT)])
  assert.deepEqual(client.events[0], { type: 'notification.new_order', version: 1 })
  assert.doesNotMatch(client.raw[0], /Maya|maya@|70 ?123|Main Street|Hamra|Bag|RT-|4500|45\.00|cod|whish|SF-|\d{2,}/i)
  const notifications = await (await api('GET', '/admin/notifications')).json()
  assert.equal(notifications.items.length, 1)
  assert.equal(notifications.items[0].orderId, await orderId(order))
  client.socket.close()
})

test('a rolled-back Checkout sends nothing and leaves no notification', async () => {
  const client = await connect()
  await pool.query('CREATE TRIGGER realtime_forced_failure BEFORE INSERT ON order_items FOR EACH ROW EXECUTE FUNCTION reject_row_changes()')
  try {
    const response = await api('POST', '/storefront/orders', { body: checkoutBody(await product()), session: '' })
    assert.ok(response.status >= 400)
  } finally { await pool.query('DROP TRIGGER realtime_forced_failure ON order_items') }
  await sleep(300)
  assert.equal(client.events.length, 0)
  assert.equal(await count('admin_notifications'), 0)
  client.socket.close()
})

test('Order transitions, read state and idempotent replays never send another new-order event', async () => {
  const client = await connect()
  const body = checkoutBody(await product())
  const first = await placeOrder(body)
  assert.ok(await until(() => client.events.length === 1))
  const replay = await api('POST', '/storefront/orders', { body, session: '' })
  assert.equal((await replay.json()).order.reference, first.reference)
  const id = await orderId(first)
  for (const [path, payload] of [['confirm', {}], ['out-for-delivery', {}], ['delivery-failed', {}]]) {
    assert.equal((await api('POST', `/admin/orders/${id}/${path}`, { body: payload })).status, 200, path)
  }
  const second = await placeOrder()
  assert.ok(await until(() => client.events.length === 2))
  assert.equal((await api('POST', `/admin/orders/${await orderId(second)}/cancel`, { body: {} })).status, 200)
  const notification = (await (await api('GET', '/admin/notifications')).json()).items[0]
  assert.equal((await api('PATCH', `/admin/notifications/${notification.id}`, { body: { read: true } })).status, 204)
  await sleep(300)
  assert.equal(client.events.length, 2)
  assert.equal(await count('orders'), 2)
  assert.equal(await count('admin_notifications'), 2)
  client.socket.close()
})

test('the socket is server-push only: any client frame closes it without broadcasting or writing', async () => {
  const witness = await connect()
  const frames = [
    JSON.stringify({ type: 'notification.new_order', version: 1 }), JSON.stringify({ type: 'subscribe', room: 'orders', adminId: '1' }),
    JSON.stringify({ join: 'admin', orderId: '1', recipientId: '1', channel: 'x' }), '{not json', Buffer.from([0, 1, 2, 3]),
  ]
  for (const frame of frames) {
    const client = await connect()
    client.socket.send(frame)
    assert.equal(await closeCode(client), 1008)
  }
  const huge = await connect()
  huge.socket.send('x'.repeat(4_096))
  assert.equal(await closeCode(huge), 1009)
  await sleep(200)
  assert.equal(witness.events.length, 0)
  for (const table of ['orders', 'admin_notifications', 'email_outbox']) assert.equal(await count(table), 0, table)
  assert.equal(stack.realtime.connections().length, 1)
  await placeOrder()
  assert.ok(await until(() => witness.events.length === 1), 'the server stays healthy')
  witness.socket.close()
})

test('revoked, disabled and expired sessions receive nothing after connecting and are closed', async () => {
  const control = await connect()
  const changes = {
    revoked: (token) => pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hashSessionToken(token)]),
    disabled: async (_token, admin) => pool.query('UPDATE admins SET is_enabled=false WHERE id=$1', [admin]),
    expired: (token) => pool.query("UPDATE admin_sessions SET created_at=now()-interval '2 days',last_seen_at=now()-interval '2 days',expires_at=now()-interval '1 second' WHERE token_hash=$1", [hashSessionToken(token)]),
    idle: (token) => pool.query("UPDATE admin_sessions SET last_seen_at=now()-interval '8 days' WHERE token_hash=$1", [hashSessionToken(token)]),
  }
  let expected = 0
  for (const [name, change] of Object.entries(changes)) {
    const admin = String((await one('INSERT INTO admins(username,email,name,password_hash) VALUES($1,$2,$3,$4) RETURNING id', [`rt_${name}`, `${name}@example.com`, name, 'unused'])).id)
    const victim = await session(admin)
    const client = await connect({ headers: { Origin: config.appOrigin, Cookie: victim.cookie } })
    assert.equal(client.status, 101, name)
    await change(victim.token, admin)
    await placeOrder()
    expected += 1
    assert.ok(await until(() => control.events.length === expected), name)
    assert.equal(await closeCode(client), 4401, name)
    assert.equal(client.events.length, 0, name)
  }
  assert.deepEqual(stack.realtime.connections().map(({ adminId: id }) => id), [adminId])
  control.socket.close()
})

test('an authorization check that errors fails closed: no delivery, socket closed', async () => {
  const real = createAuthService(pool)
  let failing = false
  const flaky = await startStack({ authService: { findSessionAdmin: async (hash) => { if (failing) throw new Error('db down'); return real.findSessionAdmin(hash) } } })
  try {
    const client = await connect({ url: flaky.ws })
    assert.equal(client.status, 101)
    failing = true
    const response = await api('POST', '/storefront/orders', { body: checkoutBody(await product()), session: '', base: flaky.http })
    assert.equal(response.status, 201, 'the Order commits regardless')
    assert.equal(await closeCode(client), 1011)
    assert.equal(client.events.length, 0)
    assert.equal((await connect({ url: flaky.ws })).status, 503, 'upgrades fail closed too')
    assert.equal(await count('admin_notifications'), 1)
  } finally { await flaky.close() }
})

test('heartbeat keeps responsive clients, terminates dead ones and closes sessions revoked meanwhile', async () => {
  const beat = await startStack({ heartbeatMs: 100 })
  try {
    const healthy = await connect({ url: beat.ws })
    const dead = await connect({ url: beat.ws, autoPong: false })
    const victim = await session()
    const revoked = await connect({ url: beat.ws, headers: { Origin: config.appOrigin, Cookie: victim.cookie } })
    await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hashSessionToken(victim.token)])
    assert.equal(await closeCode(revoked), 4401, 'revalidated on the heartbeat, without any event')
    assert.equal(await closeCode(dead), 1006, 'terminated after a missed pong')
    await sleep(400)
    assert.equal(healthy.socket.readyState, WebSocket.OPEN)
    assert.equal(beat.realtime.connections().length, 1)
    healthy.socket.close()
  } finally { await beat.close() }
})

test('several connections each get one invalidation; one leaving does not affect the other; reconnect works', async () => {
  const first = await connect()
  const second = await connect()
  await placeOrder()
  assert.ok(await until(() => first.events.length === 1 && second.events.length === 1))
  first.socket.terminate()
  await placeOrder()
  assert.ok(await until(() => second.events.length === 2))
  second.socket.close()
  await closeCode(second)
  const again = await connect()
  assert.equal(again.status, 101)
  await placeOrder()
  assert.ok(await until(() => again.events.length === 1), 'no replay, only new events')
  await sleep(200)
  assert.equal(again.events.length, 1)
  again.socket.close()
})

test('bursts coalesce per connection and a backed-up client is dropped instead of buffered', async () => {
  const client = await connect()
  for (let burst = 0; burst < 50; burst += 1) stack.realtime.publishNewOrderNotification()
  await sleep(300)
  assert.ok(client.events.length >= 1 && client.events.length <= 2, String(client.events.length))
  const [{ socket }] = stack.realtime.connections()
  Object.defineProperty(socket, 'bufferedAmount', { get: () => 10 ** 9 })
  stack.realtime.publishNewOrderNotification()
  assert.equal(await closeCode(client), 1006)
  assert.equal(stack.realtime.connections().length, 0)
})

test('HTTP routes behave the same with realtime attached', async () => {
  assert.equal((await fetch(`${stack.http}/health`)).status, 200)
  assert.equal((await api('GET', '/admin/notifications')).status, 200)
  assert.equal((await api('GET', '/admin/orders')).status, 200)
  assert.equal((await api('GET', '/admin/orders', { session: '' })).status, 401)
  assert.equal((await api('GET', '/storefront/products', { session: '' })).status, 200)
  assert.equal((await api('POST', '/auth/login', { body: { username: 'rt_admin', password: 'wrong-password' }, session: '' })).status, 401)
  assert.equal((await api('GET', '/admin/realtime')).status, 404, 'a plain GET is ordinary HTTP')
  assert.equal((await api('GET', '/admin/realtime', { session: '' })).status, 401)
})

test('shutdown settles pending authorization, closes sockets and stops accepting upgrades', async () => {
  const real = createAuthService(pool)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  let slow = false
  const closing = await startStack({ heartbeatMs: 50, authService: { findSessionAdmin: async (hash) => { if (slow) await gate; return real.findSessionAdmin(hash) } } })
  const client = await connect({ url: closing.ws })
  assert.equal(client.status, 101)
  slow = true
  const pending = connect({ url: closing.ws })
  await sleep(100)
  let closed = false
  const shutdown = closing.close().then(() => { closed = true })
  await sleep(100)
  assert.equal(closed, false, 'waits for the in-flight authorization')
  release()
  await shutdown
  assert.equal((await pending).status, 503)
  assert.equal(await closeCode(client), 1001)
  assert.equal(closing.realtime.connections().length, 0)
})

// --- Step 7 Gate 4: adversarial checks ---

// A raw upgrade request: Node sends the path and headers exactly as given (no URL normalisation).
function rawUpgrade({ path = ADMIN_REALTIME_PATH, headers = {}, method = 'GET', base = stack.ws } = {}) {
  const { port } = new URL(base)
  return new Promise((resolve) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: config.appOrigin, Cookie: cookie, ...headers } })
    req.on('response', (res) => { resolve(res.statusCode); res.resume() })
    req.on('upgrade', (_res, socket) => { resolve(101); socket.destroy() })
    req.on('error', () => resolve('error'))
    req.end()
  })
}

test('only the exact raw realtime path upgrades; dot, encoding and authority tricks are refused', async () => {
  for (const path of [
    `${ADMIN_REALTIME_PATH}/`, '/api/v1/admin/x/../realtime', '/api/v1/admin/x/%2e%2e/realtime', '/api/v1/admin/./realtime',
    '/api/v1/admin//realtime', `//evil${ADMIN_REALTIME_PATH}`, '/api/v1/admin/%72ealtime', '/api/v1/admin/REALTIME', `${ADMIN_REALTIME_PATH}x`,
    `/x${ADMIN_REALTIME_PATH}`, '/api/v1/admin', '/api/v1/admin/orders', '/api/v1/health', '/ws', '/', `${ADMIN_REALTIME_PATH};x`,
  ]) assert.equal(await rawUpgrade({ path }), 404, path)
  assert.equal(await rawUpgrade({ path: `${ADMIN_REALTIME_PATH}?anything=1` }), 101, 'a query string is ignored')
  assert.equal(await rawUpgrade({ headers: { Upgrade: 'h2c' } }), 400, 'non-WebSocket upgrade')
  assert.equal(await rawUpgrade({ headers: { 'Sec-WebSocket-Key': '' } }), 400, 'malformed handshake')
  assert.ok((await rawUpgrade({ method: 'POST' })) >= 400, 'non-GET upgrade')
  await sleep(100)
  assert.equal(stack.realtime.connections().length, 0)
})

test('cookie parsing fails closed on duplicates and lookalikes, never picks one ambiguously', async () => {
  const valid = cookie.slice('sf_admin='.length)
  const other = await session()
  const idle = await session()
  await pool.query("UPDATE admin_sessions SET last_seen_at=now()-interval '8 days',created_at=now()-interval '8 days' WHERE token_hash=$1", [hashSessionToken(idle.token)])
  const cases = [
    [`a=1; sf_admin_x=junk; sf_admin=${valid}; xsf_admin=junk; b=2`, 101],
    [`sf_admin=${valid}; sf_admin=${createSessionToken()}`, 401],
    [`sf_admin=${createSessionToken()}; sf_admin=${valid}`, 401],
    [`sf_admin=${valid}; sf_admin=${other.token}`, 401],
    [`sf_admin=${valid};sf_admin=${valid}`, 401],
    [`sf_admin = ${valid}`, 401], [`SF_ADMIN=${valid}`, 401], [`sf_admin=${valid}x`, 401], [`sf_admin="${valid}"`, 401],
    [`sf_admin=${'%41'.repeat(15)}`, 401], ['sf_admin=', 401], [idle.cookie, 401],
    [`${'pad=' + 'x'.repeat(4_000) + '; '}sf_admin=${valid}`, 101],
  ]
  for (const [header, expected] of cases) assert.equal(await rawUpgrade({ headers: { Cookie: header } }), expected, header.slice(0, 60))
  assert.ok([431, 'error'].includes(await rawUpgrade({ headers: { Cookie: `pad=${'x'.repeat(20_000)}; ${cookie}` } })), 'oversized headers are refused by Node')
})

test('realtime checks never refresh a session, so an open tab still idle-expires', async () => {
  const beat = await startStack({ heartbeatMs: 40 })
  try {
    await pool.query("UPDATE admin_sessions SET created_at=now()-interval '3 hours',last_seen_at=now()-interval '30 minutes' WHERE admin_id=$1", [adminId])
    const before = await one('SELECT last_seen_at,expires_at FROM admin_sessions WHERE admin_id=$1', [adminId])
    const client = await connect({ url: beat.ws })
    assert.equal(client.status, 101)
    await sleep(400)                                   // ~10 heartbeat revalidations
    await api('POST', '/storefront/orders', { body: checkoutBody(await product()), session: '', base: beat.http })
    assert.ok(await until(() => client.events.length === 1), 'pre-send check passed')
    assert.deepEqual(await one('SELECT last_seen_at,expires_at FROM admin_sessions WHERE admin_id=$1', [adminId]), before, 'upgrade, heartbeat and pre-send left it untouched')
    // Control: ordinary HTTP does refresh, so the assertion above can detect a refresh.
    await api('GET', '/admin/notifications', { base: beat.http })
    assert.notDeepEqual((await one('SELECT last_seen_at FROM admin_sessions WHERE admin_id=$1', [adminId])).last_seen_at, before.last_seen_at)
    await pool.query("UPDATE admin_sessions SET last_seen_at=now()-interval '61 minutes' WHERE admin_id=$1", [adminId])
    assert.equal(await closeCode(client), 4401, 'idle expiry closes the socket on the next heartbeat')
  } finally { await beat.close() }
})

test('an open socket closes when its session passes the 6 h absolute limit, however active it is', async () => {
  const beat = await startStack({ heartbeatMs: 40 })
  try {
    const client = await connect({ url: beat.ws })
    assert.equal(client.status, 101)
    await pool.query("UPDATE admin_sessions SET created_at=now()-interval '6 hours 1 minute',last_seen_at=now(),expires_at=now()+interval '6 days' WHERE admin_id=$1", [adminId])
    assert.equal(await closeCode(client), 4401)
    assert.equal((await connect({ url: beat.ws })).status, 401, 'and a new upgrade is refused')
  } finally { await beat.close() }
})

test('Origin edge cases: trailing dot, ports, comma-joined and duplicate values are refused', async () => {
  const origin = new URL(config.appOrigin)
  const port = Number(origin.port || (origin.protocol === 'https:' ? 443 : 80))
  for (const value of [
    `${origin.protocol}//${origin.hostname}.:${port}`, `${origin.protocol}//${origin.hostname}:${port + 1}`, `${origin.protocol}//${origin.hostname}`,
    `${config.appOrigin}, https://evil.example`, `https://evil.example, ${config.appOrigin}`, `${config.appOrigin},${config.appOrigin}`,
    `${origin.protocol}//attacker-${origin.host}`, `${origin.protocol}//${origin.hostname}.attacker.example:${port}`,
  ]) assert.equal(await rawUpgrade({ headers: { Origin: value } }), 403, value)
})

test('client frames of every shape are refused, and oversize frames never buffer or act', async () => {
  const witness = await connect()
  const frames = [
    JSON.stringify({ type: 'publish', event: 'notification.new_order' }), JSON.stringify({ type: 'broadcast' }), JSON.stringify([1, 2]),
    '"notification.new_order"', '42', 'true', 'null', 'x'.repeat(1_000), 'x'.repeat(1_024),
  ]
  for (const frame of frames) {
    const client = await connect()
    client.socket.send(frame)
    assert.equal(await closeCode(client), 1008, frame.slice(0, 30))
  }
  const rss = process.memoryUsage().rss
  for (const size of [1_025, 64 * 1024, 1024 * 1024]) {
    for (let i = 0; i < 5; i += 1) {
      const client = await connect()
      client.socket.send(Buffer.alloc(size, 120))
      assert.equal(await closeCode(client), 1009, String(size))
    }
  }
  assert.ok(process.memoryUsage().rss - rss < 64 * 1024 * 1024, 'no retained oversize payloads')
  await sleep(200)
  assert.equal(witness.events.length, 0)
  for (const table of ['orders', 'admin_notifications', 'email_outbox', 'order_status_history', 'stock_movements']) assert.equal(await count(table), 0, table)
  assert.equal(stack.realtime.connections().length, 1)
  witness.socket.close()
})

test('compression stays off and the only outbound bytes are the frozen envelope', async () => {
  const client = await connect({ perMessageDeflate: true })
  assert.equal(client.socket.extensions, '', 'permessage-deflate is not negotiated')
  stack.realtime.publishNewOrderNotification({ customer: 'Maya', orderId: 7, total: 4500 })
  assert.ok(await until(() => client.raw.length === 1))
  assert.deepEqual(client.raw, ['{"type":"notification.new_order","version":1}'], 'arguments can never reach the wire')
  assert.ok(Object.isFrozen(NEW_ORDER_EVENT))
  assert.deepEqual(Object.keys(stack.realtime).sort(), ['attach', 'close', 'connections', 'publishNewOrderNotification'])
  const source = await (await import('node:fs/promises')).readFile(new URL('../realtime/adminRealtime.js', import.meta.url), 'utf8')
  assert.deepEqual(source.match(/\.send\(\w*/g), ['.send(NEW_ORDER_MESSAGE'], 'one send, of the frozen message only')
  assert.match(source, /perMessageDeflate: false/)
  assert.match(source, /maxPayload: 1024/)
  client.socket.close()
})

test('publish runs only after commit: the Order and bell notification are visible elsewhere and no lock is held', async () => {
  const observer = createPool(config, silent)
  const seen = []
  const probe = {
    publishNewOrderNotification() {
      seen.push((async () => {
        const visible = await observer.query('SELECT (SELECT count(*)::int FROM orders) AS orders,(SELECT count(*)::int FROM admin_notifications) AS notes,(SELECT count(*)::int FROM email_outbox) AS outbox')
        await observer.query('SELECT id FROM product_variants FOR UPDATE NOWAIT')
        return visible.rows[0]
      })())
    },
  }
  const server = createServer(createApp({ db: pool, config, logger: silent, realtime: probe, ...WITHOUT_ORDER_LIMITS }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/v1`
    assert.equal((await api('POST', '/storefront/orders', { body: checkoutBody(await product()), session: '', base })).status, 201)
    assert.equal(seen.length, 1)
    assert.deepEqual(await seen[0], { orders: 1, notes: 1, outbox: 1 })
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await observer.end()
  }
})

test('a throwing publisher or a failing socket send never affects the committed Order', async () => {
  const throwing = createServer(createApp({ db: pool, config, logger: silent, ...WITHOUT_ORDER_LIMITS, realtime: { publishNewOrderNotification() { throw new Error('boom') } } }))
  await new Promise((resolve) => throwing.listen(0, '127.0.0.1', resolve))
  try {
    const response = await api('POST', '/storefront/orders', { body: checkoutBody(await product()), session: '', base: `http://127.0.0.1:${throwing.address().port}/api/v1` })
    assert.equal(response.status, 201)
  } finally { await new Promise((resolve) => throwing.close(resolve)) }
  const client = await connect()
  assert.equal(stack.realtime.connections().length, 1)
  const [{ socket }] = stack.realtime.connections()
  socket.send = () => { throw new Error('socket gone') }
  const order = await placeOrder()
  assert.equal(await closeCode(client), 1011)
  const row = await one('SELECT status,payment_status FROM orders WHERE tracking_id=$1', [order.reference])
  assert.deepEqual(row, { status: 'pending_confirmation', payment_status: 'unpaid' })
  assert.equal(await count('orders'), 2)
  assert.equal(await count('admin_notifications'), 2)
  assert.equal(await count('email_outbox'), 2)
  assert.equal(stack.realtime.connections().length, 0)
})

test('concurrent identical Checkout replays emit exactly one event', async () => {
  const client = await connect()
  const body = checkoutBody(await product())
  const responses = await Promise.all(Array.from({ length: 6 }, () => api('POST', '/storefront/orders', { body, session: '' })))
  assert.ok(responses.every((response) => response.status === 201 || response.status === 200))
  await sleep(400)
  assert.equal(client.events.length, 1)
  assert.equal(await count('orders'), 1)
  assert.equal(await count('admin_notifications'), 1)
  client.socket.close()
})

test('stock adjustments, notification deletes, mark-all and email retries emit nothing', async () => {
  const client = await connect()
  const item = await product()
  await placeOrder(checkoutBody(item))
  assert.ok(await until(() => client.events.length === 1))
  assert.equal((await api('POST', `/admin/inventory/${item.variantId}/adjustments`, { body: { delta: 3, reason: 'received' } })).status, 201)
  assert.equal((await api('PATCH', '/admin/notifications/read-all', { body: {} })).status, 204)
  const [note] = (await (await api('GET', '/admin/notifications')).json()).items
  assert.equal((await api('DELETE', `/admin/notifications/${note.id}`)).status, 204)
  const { createEmailDispatcher } = await import('../email/dispatcher.js')
  const { EmailTransportError } = await import('../email/transport.js')
  const dispatcher = createEmailDispatcher({ db: pool, transport: { async send() { throw new EmailTransportError('provider_busy') } }, appOrigin: config.appOrigin, logger: silent })
  await dispatcher.runOnce()
  await pool.query('UPDATE email_outbox SET next_attempt_at=clock_timestamp()')
  await dispatcher.runOnce()
  await sleep(300)
  assert.equal(client.events.length, 1)
  client.socket.close()
})

test('heartbeat and delivery checks that resolve after the socket closed do nothing', async () => {
  const real = createAuthService(pool)
  let gate = null
  const unhandled = []
  const onUnhandled = (error) => unhandled.push(error)
  process.on('unhandledRejection', onUnhandled)
  const slow = await startStack({ heartbeatMs: 60, authService: { findSessionAdmin: async (hash) => { if (gate) await gate.promise; return real.findSessionAdmin(hash) } } })
  try {
    const client = await connect({ url: slow.ws })
    let release
    gate = { promise: new Promise((resolve) => { release = resolve }) }
    slow.realtime.publishNewOrderNotification()          // delivery check now pending
    await sleep(150)                                    // heartbeat checks pending too
    client.socket.terminate()
    assert.ok(await until(() => slow.realtime.connections().length === 0))
    release(); gate = null
    await sleep(200)
    assert.equal(client.events.length, 0)
    assert.equal(slow.realtime.connections().length, 0, 'never re-registered')
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
    await slow.close()
  }
})

test('backpressure: up to 64 KB buffered still delivers, beyond it the client is cut and others continue', async () => {
  const slowClient = await connect()
  const healthy = await connect()
  assert.equal(stack.realtime.connections().length, 2)
  const [slow] = stack.realtime.connections()   // registration order: slowClient first
  Object.defineProperty(slow.socket, 'bufferedAmount', { configurable: true, get: () => 64 * 1024 })
  stack.realtime.publishNewOrderNotification()
  assert.ok(await until(() => slowClient.events.length === 1 && healthy.events.length === 1), 'at the threshold it still sends')
  Object.defineProperty(slow.socket, 'bufferedAmount', { configurable: true, get: () => 64 * 1024 + 1 })
  stack.realtime.publishNewOrderNotification()
  assert.equal(await closeCode(slowClient), 1006)
  assert.ok(await until(() => healthy.events.length === 2))
  assert.equal(stack.realtime.connections().length, 1)
  healthy.socket.close()
})

test('connection churn leaves no registry, listener or warning leak', async () => {
  const warnings = []
  const onWarning = (warning) => warnings.push(warning.name)
  process.on('warning', onWarning)
  try {
    for (let i = 0; i < 120; i += 1) {
      const client = await connect()
      if (i % 3 === 0) client.socket.terminate(); else client.socket.close()
      await client.closed
    }
    assert.ok(await until(() => stack.realtime.connections().length === 0))
    const live = await connect()
    await placeOrder()
    assert.ok(await until(() => live.events.length === 1), 'still delivering after churn')
    live.socket.close()
    assert.deepEqual(warnings, [])
  } finally { process.off('warning', onWarning) }
})

test('stress: several sessions, a burst of Orders and sockets leaving mid-burst stay consistent', async () => {
  const sessions = [{ cookie }, await session(), await session()]
  const clients = []
  for (const { cookie: value } of sessions) for (let tab = 0; tab < 2; tab += 1) clients.push(await connect({ headers: { Origin: config.appOrigin, Cookie: value } }))
  const items = []
  for (let i = 0; i < 25; i += 1) items.push(await product())
  const burst = Promise.all(items.map((item) => api('POST', '/storefront/orders', { body: checkoutBody(item), session: '' })))
  await sleep(30)
  clients[0].socket.terminate(); clients[3].socket.close()
  const statuses = (await burst).map((response) => response.status)
  assert.ok(statuses.every((status) => status === 201), JSON.stringify(statuses))
  const survivors = clients.filter((_, index) => index !== 0 && index !== 3)
  assert.ok(await until(() => survivors.every((client) => client.events.length >= 1)))
  await sleep(300)
  assert.ok(survivors.every((client) => client.events.length <= 25), 'coalesced, never more than one per Order')
  assert.equal(await count('orders'), 25)
  assert.equal(await count('admin_notifications'), 25)
  assert.equal(stack.realtime.connections().length, 4)
  const notifications = await (await api('GET', '/admin/notifications')).json()
  assert.equal(notifications.unreadCount, 25, 'HTTP is the authoritative final state')
  for (const client of survivors) client.socket.close()
})

test('shutdown force-terminates an unresponsive client and tolerates an Order racing it', async () => {
  const closing = await startStack()
  const stuck = await connect({ url: closing.ws })
  stuck.socket._socket.pause()                          // never reads the close frame
  const body = checkoutBody(await product())
  // Realtime shuts down while an Order commits; the HTTP server stays up until both settle.
  const [response] = await Promise.all([api('POST', '/storefront/orders', { body, session: '', base: closing.http }), sleep(5).then(() => closing.realtime.close())])
  assert.equal(response.status, 201)
  const started = Date.now()
  await closing.close()
  assert.ok(Date.now() - started < 3_000, `took ${Date.now() - started}ms`)
  assert.equal(await count('admin_notifications'), 1)
  assert.equal(closing.realtime.connections().length, 0)
})

test('a failed listen leaves no upgrade listener or heartbeat behind', async () => {
  const occupied = createServer()
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve))
  const realtime = createAdminRealtime({ authService: createAuthService(pool), config, logger: silent, heartbeatMs: 10 })
  const server = createServer(createApp({ db: pool, config, logger: silent, realtime, ...WITHOUT_ORDER_LIMITS }))
  realtime.attach(server)
  try {
    await assert.rejects(new Promise((resolve, reject) => { server.once('error', reject); server.listen(occupied.address().port, '127.0.0.1', resolve) }))
  } finally {
    await realtime.close()
    await new Promise((resolve) => occupied.close(resolve))
  }
  assert.equal(server.listenerCount('upgrade'), 0)
  assert.throws(() => realtime.attach(server), /already attached/)
})
