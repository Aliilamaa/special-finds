// WP3 (security sweep B5.1-B5.3): checkout abuse controls, spam cancellation and outbox quarantine.
import assert from 'node:assert/strict'
import { afterEach, after, before, beforeEach, test } from 'node:test'
import { ORDERS_PER_CONTACT_PER_DAY } from '../../shared/limits.js'
import { createApp } from '../app.js'
import { ConfigError, loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createEmailDispatcher } from '../email/dispatcher.js'
import { renderSecurityNotice } from '../email/templates.js'
import { createLoginRateLimiter } from '../rate-limit/login.js'
import { runOutboxCommand } from '../scripts/email-outbox.js'
import { createSecurityEvents } from '../security/events.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { resetTestDatabase } from './database.js'
import { WITHOUT_ORDER_LIMITS } from './test-limits.js'

const silent = { error() {}, warn() {}, info() {} }
const WINDOW = 600_000
let adminId, config, cookie, pool, sequence = 0
const servers = []
const one = async (sql, values) => (await pool.query(sql, values)).rows[0]
const count = async (sql, values) => (await one(sql, values)).n
const events = async (event) => (await pool.query('SELECT event, outcome, admin_id, order_id, ip_prefix FROM security_events WHERE event=$1 ORDER BY id', [event])).rows

async function product({ stock = 50, price = 5000 } = {}) {
  sequence += 1
  const { id: productId } = await one(
    "INSERT INTO products(status,name,slug,sku,base_price_cents) VALUES('active',$1,$2,$3,$4) RETURNING id",
    [`Abuse Bag ${sequence}`, `abuse-bag-${sequence}`, `ABUSE-${sequence}`, price],
  )
  const { id: variantId } = await one("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',$2,true) RETURNING id", [productId, stock])
  return { productId: String(productId), variantId: String(variantId), price }
}

function order(items, { email = 'maya@gmail.com', phone = '70 123 456', quantity = 1 } = {}) {
  const list = Array.isArray(items) ? items : [items]
  const subtotal = list.reduce((sum, item) => sum + item.price * quantity, 0)
  return {
    checkoutKey: crypto.randomUUID(),
    customer: { name: 'Maya Saad', email, phone },
    delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: '', notes: '' },
    lines: list.map((item) => ({ productId: item.productId, variantId: item.variantId, quantity, expectedRegularCents: item.price, expectedUnitCents: item.price })),
    expected: { subtotalCents: subtotal, deliveryFeeCents: 500, totalCents: subtotal + 500 },
  }
}

/** A fresh app on its own port; proxy trust 1 so a test can speak as any client address. */
async function serve(options = {}) {
  const app = createApp({ db: pool, config: { ...config, trustProxy: 1 }, logger: silent, ...WITHOUT_ORDER_LIMITS, ...options })
  const server = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  servers.push(server)
  const base = `http://127.0.0.1:${server.address().port}/api/v1`
  const send = (method, path, { body, raw, ip = '203.0.113.7', session = cookie, origin = config.appOrigin } = {}) => fetch(`${base}${path}`, {
    method,
    headers: { ...(origin && { Origin: origin }), ...(session && { Cookie: session }), 'X-Forwarded-For': ip, ...((body !== undefined || raw !== undefined) && { 'Content-Type': 'application/json' }) },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  })
  return {
    checkout: (body, ip) => send('POST', '/storefront/orders', { body, ip, session: null }),
    checkoutRaw: (raw, ip) => send('POST', '/storefront/orders', { raw, ip, session: null }),
    admin: (method, path, body, options) => send(method, `/admin${path}`, { body, ...options }),
    get: (path) => send('GET', path, { session: null }),
  }
}
const limiters = (client, global) => ({
  checkoutRateLimiter: createLoginRateLimiter({ limit: client, windowMs: WINDOW }),
  checkoutGlobalRateLimiter: createLoginRateLimiter({ limit: global, windowMs: WINDOW }),
})
const statusOf = async (id) => (await one('SELECT status FROM orders WHERE id=$1', [id])).status
const idOf = async (response) => String((await one('SELECT id FROM orders WHERE tracking_id=$1', [(await response.json()).order.reference])).id)
/** Ages rows past the 24-hour windows. The immutability trigger is bypassed for this one statement (test owner only). */
async function age(table, trigger, where = 'true') {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`)
    const column = table === 'orders' ? 'placed_at' : 'created_at'
    await client.query(`UPDATE ${table} SET ${column} = ${column} - interval '25 hours' WHERE ${where}`)
    await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
const reserved = async (item) => Number((await one('SELECT reserved FROM variant_stock WHERE variant_id=$1', [item.variantId])).reserved)

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
})

beforeEach(async () => {
  await resetTestDatabase(pool); sequence = 0
  await pool.query("UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900,order_notification_email='orders@example.com'")
  adminId = String((await one("INSERT INTO admins(username,email,name,password_hash) VALUES('abuse_admin','owner@example.com','Owner','unused') RETURNING id")).id)
  const token = createSessionToken()
  await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [adminId, hashSessionToken(token)])
  cookie = `sf_admin=${token}`
})

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
})

after(async () => { await pool.end() })

test('T-C05: checkout attempts are limited per client before parsing or any database work, with one event per window', async () => {
  const api = await serve(limiters(2, 100))
  const item = await product()
  assert.equal((await api.checkout(order(item), '203.0.113.7')).status, 201)
  assert.equal((await api.checkoutRaw('{"not json', '203.0.113.7')).status, 400, 'a malformed attempt still counts')

  // Another transaction holds the Product row: a refused attempt answers anyway, so it never queued on a lock.
  const holder = await pool.connect()
  try {
    await holder.query('BEGIN')
    await holder.query('SELECT 1 FROM products WHERE id=$1 FOR UPDATE', [item.productId])
    for (const send of [() => api.checkout(order(item), '203.0.113.7'), () => api.checkoutRaw('{"not json', '203.0.113.7'), () => api.checkout(order(item), '203.0.113.7')]) {
      const refused = await send()
      assert.equal(refused.status, 429)
      assert.match(refused.headers.get('retry-after'), /^[1-9]\d*$/)
      assert.equal((await refused.json()).error.code, 'checkout_rate_limited')
    }
  } finally {
    await holder.query('ROLLBACK')
    holder.release()
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM orders'), 1)
  assert.deepEqual(await events('checkout_rate_limited'), [{ event: 'checkout_rate_limited', outcome: 'refused', admin_id: null, order_id: null, ip_prefix: '203.0.113.0/24' }], 'one event per window, coarse prefix only')

  // Another IPv4 client is unaffected; one IPv6 /64 is one client, a neighbouring /64 is another.
  assert.equal((await api.checkout(order(item), '198.51.100.9')).status, 201)
  assert.equal((await api.checkout(order(item), '2001:db8:1:2::a')).status, 201)
  assert.equal((await api.checkout(order(item), '2001:db8:1:2::b')).status, 201)
  assert.equal((await api.checkout(order(item), '2001:db8:1:2:ffff:ffff:ffff:c')).status, 429, 'rotating inside the /64 does not reset the limit')
  assert.equal((await api.checkout(order(item), '2001:db8:1:3::a')).status, 201)
})

test('T-C05: the global ceiling refuses every client once reached', async () => {
  const api = await serve(limiters(10, 3))
  const item = await product()
  for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) assert.equal((await api.checkout(order(item), ip)).status, 201, ip)
  for (const ip of ['198.51.100.4', '198.51.100.5', '198.51.100.6']) {
    const refused = await api.checkout(order(item), ip)
    assert.equal(refused.status, 429, ip)
    assert.equal((await refused.json()).error.code, 'checkout_rate_limited')
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM orders'), 3)
  assert.equal((await events('checkout_rate_limited')).length, 1, 'the shared ceiling is logged once per window')
})

test('every refused checkout attempt counts toward the alert: one client past the threshold raises exactly one alert (review fix 5)', async () => {
  const sent = []
  const api = await serve({ ...limiters(2, 1000), emailTransport: { async send(message) { sent.push(message); return { providerMessageId: 'alert' } } } })
  const item = await product()
  const alerts = () => count('SELECT count(*)::int AS n FROM security_events WHERE event = $1', ['security_alert_checkout_limits'])
  const card = async () => (await (await api.admin('GET', '/security')).json()).signals.find(({ key }) => key === 'checkout_limits')
  for (let index = 0; index < 2; index += 1) assert.equal((await api.checkout(order(item))).status, 201)
  for (let index = 1; index <= 19; index += 1) assert.equal((await api.checkout(order(item))).status, 429)
  assert.equal(await alerts(), 0, '19 refusals: below the threshold')
  assert.equal((await card()).count, 19, 'the card shows the refusals, not the one logged event')
  assert.equal((await api.checkout(order(item))).status, 429)
  assert.equal(await alerts(), 1, 'the 20th refusal raises the alert')
  for (let index = 0; index < 30; index += 1) assert.equal((await api.checkout(order(item))).status, 429)
  assert.equal(await alerts(), 1, 'once per alert window')
  assert.deepEqual(sent.map(({ to, subject }) => ({ to, subject })), [{ to: 'owner@example.com', subject: renderSecurityNotice('alert_checkout_limits').subject }])
  assert.equal((await events('checkout_rate_limited')).length, 1, 'the event log stays one row per client per window')
  const shown = await card()
  assert.deepEqual([shown.count, shown.threshold, Boolean(shown.alertedAt)], [50, 20, true])
  assert.equal(await count('SELECT count(*)::int AS n FROM orders'), 2)
})

test('T-C03: three Orders per mailbox or phone per 24 hours, exact under concurrency and across case, +tags and Gmail dots', async () => {
  const api = await serve({ ordersPerContactPerDay: ORDERS_PER_CONTACT_PER_DAY })
  const item = await product()
  const raced = await Promise.all(Array.from({ length: 6 }, (_, index) => api.checkout(order(item, { phone: `70 000 00${index + 1}` }))))
  assert.deepEqual(raced.map(({ status }) => status).sort(), [201, 201, 201, 429, 429, 429])
  for (const email of ['Maya@gmail.com', 'maya+shop@gmail.com', 'm.a.y.a@googlemail.com', 'MAYA@GMAIL.COM']) {
    const refused = await api.checkout(order(item, { email, phone: '76 555 555' }))
    assert.equal(refused.status, 429, email)
    assert.equal((await refused.json()).error.code, 'order_limit_reached')
  }
  assert.equal((await api.checkout(order(item, { email: 'maya@outlook.com', phone: '76 555 555' }))).status, 201, 'another mailbox')
  assert.equal(await reserved(item), 4, 'refused attempts reserve nothing')

  // The phone cap, whatever the email.
  for (const email of ['sara@outlook.com', 'sara@yahoo.com']) assert.equal((await api.checkout(order(item, { email, phone: '76 555 555' }))).status, 201)
  assert.equal((await api.checkout(order(item, { email: 'sara@icloud.com', phone: '+961 76 555 555' }))).status, 429)
  assert.equal((await events('order_limit_reached')).length, 3 + 4 + 1)
  assert.equal(await count('SELECT count(*)::int AS n FROM orders'), 6)

  // A day later the allowance returns; spam-cancelled Orders still counted while they were recent.
  await age('orders', 'orders_protect_snapshot')
  assert.equal((await api.checkout(order(item))).status, 201)
})

test('identical retries of the third Order that wait on the contact lock replay it instead of meeting the cap (review fix 4)', async () => {
  const api = await serve({ ordersPerContactPerDay: ORDERS_PER_CONTACT_PER_DAY })
  const item = await product()
  for (const phone of ['70 000 001', '70 000 002']) assert.equal((await api.checkout(order(item, { phone }))).status, 201)
  const third = order(item, { phone: '70 000 003' })
  const outboxBefore = await count('SELECT count(*)::int AS n FROM email_outbox')

  // Hold Maya's mailbox lock, so every identical request passes the first replay check and then waits on it.
  const holder = await pool.connect()
  let responses
  try {
    await holder.query('BEGIN')
    await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('order-contact:email:' || order_contact_email($1), 0))", ['maya@gmail.com'])
    const pending = Promise.all(Array.from({ length: 4 }, () => api.checkout(third)))
    const waiting = async () => count("SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted")
    for (let tries = 0; await waiting() < 4; tries += 1) {
      assert.ok(tries < 200, 'all four requests reach the contact lock')
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await holder.query('COMMIT')
    responses = await pending
  } finally {
    await holder.query('ROLLBACK').catch(() => {})
    holder.release()
  }
  const bodies = await Promise.all(responses.map((response) => response.json()))
  assert.deepEqual(responses.map((response) => response.status), [201, 201, 201, 201], JSON.stringify(bodies.map((body) => body.error?.code)))
  assert.equal(new Set(bodies.map((body) => body.order.reference)).size, 1, 'every replay returns the same confirmation')
  assert.equal(await count('SELECT count(*)::int AS n FROM orders'), 3, 'exactly one new Order')
  assert.equal(await reserved(item), 3, 'one reservation effect')
  assert.deepEqual((await pool.query('SELECT message_type, count(*)::int AS n FROM email_outbox WHERE order_id = (SELECT max(id) FROM orders) GROUP BY 1 ORDER BY 1')).rows,
    [{ message_type: 'admin_new_order', n: 1 }, { message_type: 'customer_order_acknowledgment', n: 1 }], 'one email per message type')
  assert.equal(await count('SELECT count(*)::int AS n FROM email_outbox'), outboxBefore + 2)
  assert.equal((await events('order_limit_reached')).length, 0, 'no replay was refused')
  // A different fourth Order still meets the cap.
  const fourth = await api.checkout(order(item, { phone: '70 000 004' }))
  assert.equal(fourth.status, 429)
  assert.equal((await fourth.json()).error.code, 'order_limit_reached')
  // And a replay with a changed payload is still refused, never treated as the stored Order.
  const tampered = await api.checkout({ ...third, lines: [{ ...third.lines[0], quantity: 2 }], expected: { subtotalCents: 10000, deliveryFeeCents: 500, totalCents: 10500 } })
  assert.equal(tampered.status, 409)
  assert.equal((await tampered.json()).error.code, 'checkout_already_processed')
})

test('T-C02: at most 20 lines and 5 of each item, enforced by the API', async () => {
  const api = await serve()
  const items = []
  for (let index = 0; index < 21; index += 1) items.push(await product({ price: 1000 }))
  const tooMany = await api.checkout(order(items))
  assert.equal(tooMany.status, 422)
  assert.equal((await tooMany.json()).error.fields.lines, 'Add 1 to 20 different items.')
  const tooMuch = await api.checkout(order(items[0], { quantity: 6 }))
  assert.equal(tooMuch.status, 422)
  assert.equal((await tooMuch.json()).error.fields['lines.0.quantity'], 'Choose 1 to 5 of each item.')
  assert.equal(await count('SELECT count(*)::int AS n FROM orders'), 0)
  assert.equal((await api.checkout(order(items.slice(0, 20), { quantity: 5 }))).status, 201, 'both limits reached exactly')
  assert.equal(await count('SELECT count(*)::int AS n FROM order_items'), 20)
})

test('T-C09: the Admin can pause and resume checkout; a paused store refuses new Orders but replays placed ones', async () => {
  const api = await serve()
  const item = await product()
  const placed = order(item)
  const first = await api.checkout(placed)
  assert.equal(first.status, 201)
  const reference = (await first.json()).order.reference

  assert.equal((await api.admin('PUT', '/checkout', { paused: true }, { session: null })).status, 401)
  assert.equal((await api.admin('PUT', '/checkout', { paused: true }, { origin: 'https://evil.example' })).status, 403)
  for (const body of [{ paused: 'yes' }, {}, { paused: true, extra: 1 }]) assert.equal((await api.admin('PUT', '/checkout', body)).status, 422, JSON.stringify(body))
  assert.equal(await count('SELECT count(*)::int AS n FROM security_events'), 0)

  const paused = await api.admin('PUT', '/checkout', { paused: true })
  assert.deepEqual([paused.status, await paused.json()], [200, { paused: true }])
  assert.deepEqual(await (await api.admin('GET', '/checkout')).json(), { paused: true })
  assert.equal((await (await api.get('/storefront')).json()).settings.checkoutPaused, true)
  const refused = await api.checkout(order(item, { email: 'other@gmail.com', phone: '71 222 333' }))
  assert.equal(refused.status, 503)
  assert.equal((await refused.json()).error.code, 'checkout_paused')
  assert.equal(await count('SELECT count(*)::int AS n FROM orders'), 1)
  assert.equal(await reserved(item), 1)
  const replay = await api.checkout(placed)
  assert.equal((await replay.json()).order.reference, reference, 'a retry of a placed Order still gets its confirmation')

  assert.equal((await api.admin('PUT', '/checkout', { paused: false })).status, 200)
  assert.equal((await api.checkout(order(item, { email: 'other@gmail.com', phone: '71 222 333' }))).status, 201)
  assert.deepEqual(await events('checkout_paused_changed'), Array(2).fill({ event: 'checkout_paused_changed', outcome: 'success', admin_id: adminId, order_id: null, ip_prefix: '203.0.113.0/24' }))
})

test('T-C07: cancel as spam, single and bulk: all-or-nothing, releases stock, no customer email, audited per Order', async () => {
  const api = await serve()
  const item = await product()
  const ids = []
  for (let index = 0; index < 4; index += 1) ids.push(await idOf(await api.checkout(order(item, { email: `buyer${index}@gmail.com`, phone: `71 300 00${index}` }))))
  const [single, confirmed, a, b] = ids
  assert.deepEqual((await (await api.admin('GET', `/orders/${single}`)).json()).order.allowedActions, ['confirm', 'cancel', 'cancel_spam'])
  const customerEmails = () => count("SELECT count(*)::int AS n FROM email_outbox WHERE message_type <> 'admin_new_order'")
  const before = await customerEmails()

  assert.equal((await api.admin('POST', `/orders/${single}/cancel-spam`, {}, { session: null })).status, 401)
  assert.equal((await api.admin('POST', `/orders/${single}/cancel-spam`, {})).status, 200)
  assert.equal(await statusOf(single), 'cancelled')
  assert.equal((await api.admin('POST', `/orders/${single}/cancel-spam`, {})).status, 409, 'only once, only from Pending')
  assert.equal((await api.admin('POST', `/orders/${confirmed}/confirm`, {})).status, 200)

  for (const orderIds of [[], ['abc'], [a, a], Array.from({ length: 101 }, (_, index) => String(index + 1))]) {
    assert.equal((await api.admin('POST', '/orders/cancel-spam', { orderIds })).status, 422, JSON.stringify(orderIds).slice(0, 40))
  }
  const blocked = await api.admin('POST', '/orders/cancel-spam', { orderIds: [b, confirmed, a, '999999'] })
  assert.equal(blocked.status, 409)
  const error = (await blocked.json()).error
  assert.equal(error.code, 'orders_not_pending')
  assert.deepEqual(error.details.orderIds.sort(), [confirmed, '999999'].sort())
  assert.deepEqual([await statusOf(a), await statusOf(b)], ['pending_confirmation', 'pending_confirmation'], 'nothing changed')

  const bulk = await api.admin('POST', '/orders/cancel-spam', { orderIds: [b, a] })
  assert.deepEqual([bulk.status, (await bulk.json()).cancelled], [200, [a, b]])
  assert.deepEqual([await statusOf(a), await statusOf(b), await statusOf(confirmed)], ['cancelled', 'cancelled', 'confirmed'])
  assert.equal(await reserved(item), 1, 'only the confirmed Order still reserves stock')
  assert.equal(await customerEmails(), before, 'no cancellation email to a spam address')
  assert.deepEqual((await events('order_spam_cancelled')).map((row) => [String(row.order_id), String(row.admin_id), row.outcome]), [single, a, b].map((id) => [id, adminId, 'success']))
  assert.equal(await count("SELECT count(*)::int AS n FROM order_status_history WHERE to_status='cancelled' AND admin_id=$1", [adminId]), 3)
})

test('T-C10: past the daily budget customer emails are held, the Admin email is not, and the alert is raised once', async () => {
  // 200 customer emails in the last 24 hours (the budget), from seeded Orders.
  await pool.query(`INSERT INTO orders (tracking_id,checkout_key,status,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
    SELECT 'SF-AAAA' || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', n / 32 + 1, 1) || substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', n % 32 + 1, 1),
      gen_random_uuid(), 'cancelled', 'Seed', 'seed' || n || '@gmail.com', '+96171234567', 'inside_beirut', 'Beirut', 'Street', 1000, 0, 1000, now()
    FROM generate_series(0, 199) AS n`)
  await pool.query(`INSERT INTO email_outbox (order_id,order_reference,message_type,recipient_email,template_version,idempotency_key,status,sent_at)
    SELECT id, tracking_id, 'customer_order_acknowledgment', customer_email, 'customer-order-ack:v2', 'outbox:' || gen_random_uuid(), 'sent', now() FROM orders`)
  const sent = []
  const transport = { async send(message) { sent.push(message); return { providerMessageId: `p-${sent.length}` } } }
  const api = await serve({ emailTransport: transport })
  const item = await product()
  const first = await idOf(await api.checkout(order(item)))
  const second = await idOf(await api.checkout(order(item, { email: 'sara@gmail.com', phone: '71 444 555' })))
  const rows = await pool.query('SELECT order_id::text, message_type, status FROM email_outbox WHERE order_id = ANY($1::bigint[]) ORDER BY id', [[first, second]])
  assert.deepEqual(rows.rows, [
    { order_id: first, message_type: 'customer_order_acknowledgment', status: 'held' }, { order_id: first, message_type: 'admin_new_order', status: 'pending' },
    { order_id: second, message_type: 'customer_order_acknowledgment', status: 'held' }, { order_id: second, message_type: 'admin_new_order', status: 'pending' },
  ])
  assert.deepEqual((await events('email_budget_held')).map((row) => String(row.order_id)), [first, second])
  assert.equal(await count('SELECT count(*)::int AS n FROM security_events WHERE event=$1', ['security_alert_email_delivery']), 1, 'one alert per window')
  assert.deepEqual(sent.map(({ to, subject }) => ({ to, subject })), [{ to: 'owner@example.com', subject: renderSecurityNotice('alert_email_delivery').subject }])

  // The dispatcher sends the Admin emails and never a held one.
  sent.length = 0
  const dispatcher = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 2, sent: 2, retrying: 0, failed: 0 })
  assert.deepEqual(sent.map(({ to }) => to), ['orders@example.com', 'orders@example.com'])
})

test('T-I05/T-I06: operator hold, release, cancel and 24-hour expiry; nothing held, cancelled or expired is ever sent', async () => {
  const api = await serve()
  const item = await product()
  await api.checkout(order(item))
  await api.checkout(order(item, { email: 'sara@gmail.com', phone: '71 444 555' }))
  const sent = []
  const securityEvents = createSecurityEvents({ db: pool, logger: silent })
  const dispatcher = createEmailDispatcher({ db: pool, transport: { async send(message) { sent.push(message.to); return { providerMessageId: 'x' } } }, appOrigin: config.appOrigin, logger: silent, securityEvents })

  const listed = await runOutboxCommand(pool, 'list')
  assert.equal(listed.length, 4)
  assert.ok(listed.every((row) => !('recipient_email' in row) && ['gmail.com', 'example.com'].includes(row.recipient_domain)), 'the list shows the domain only')
  const held = await runOutboxCommand(pool, 'hold')
  assert.equal(held.length, 4)
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 0, sent: 0, retrying: 0, failed: 0 })

  const [keep, stale, ...rest] = held
  await age('email_outbox', 'email_outbox_protect_identity', `id = ${Number(stale)}`)
  assert.deepEqual(await runOutboxCommand(pool, 'release', [keep, stale]), [{ id: keep, status: 'pending' }, { id: stale, status: 'expired' }].sort((x, y) => Number(x.id) - Number(y.id)))
  assert.deepEqual(await runOutboxCommand(pool, 'cancel', rest), rest)
  assert.deepEqual(await runOutboxCommand(pool, 'release'), [], 'nothing left held')
  assert.equal((await dispatcher.runOnce()).sent, 1)
  assert.equal(sent.length, 1)
  assert.deepEqual((await pool.query('SELECT id::text, status FROM email_outbox ORDER BY id')).rows.map(({ status }) => status).sort(), ['cancelled', 'cancelled', 'expired', 'sent'])
  for (const [event, n] of [['email_held', 4], ['email_released', 1], ['email_delivery_expired', 1], ['email_cancelled', 2]]) assert.equal((await events(event)).length, n, event)
  await assert.rejects(runOutboxCommand(pool, 'purge'), ConfigError)

  // The dispatcher itself expires anything pending past 24 hours instead of sending it.
  await api.checkout(order(item, { email: 'nour@gmail.com', phone: '71 666 777' }))
  await age('email_outbox', 'email_outbox_protect_identity', "status = 'pending'")
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 0, sent: 0, retrying: 0, failed: 0 })
  assert.equal(await count("SELECT count(*)::int AS n FROM email_outbox WHERE status='expired'"), 3)
  assert.equal((await events('email_delivery_expired')).length, 2)
  assert.equal(sent.length, 1)
})
