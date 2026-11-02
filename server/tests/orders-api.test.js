import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { findOrderEmailSnapshot } from '../repositories/emailOutboxRepository.js'
import { assertTestDatabase } from '../db/safety.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { resetTestDatabase } from './database.js'
import { WITHOUT_ORDER_LIMITS } from './test-limits.js'

const silent = { error() {} }
let adminId, baseUrl, config, cookie, pool, server, sequence = 0
const one = async (sql, values) => (await pool.query(sql, values)).rows[0]
const id = async (sql, values) => String((await one(sql, values)).id)

function request(method, path, { body, session, origin = config.appOrigin } = {}) {
  const headers = {}
  if (session) headers.Cookie = session
  if (origin) headers.Origin = origin
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return fetch(`${baseUrl}/api/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}
const publicPost = (path, body) => request('POST', `/storefront${path}`, { body })
const admin = (method, path, body) => request(method, `/admin${path}`, { body, session: cookie })
const orderIdFor = async (order) => String((await one('SELECT id FROM orders WHERE tracking_id=$1', [order.reference])).id)

async function product({ name = 'Rose Bag', sku = `BAG-${++sequence}`, price = 5000, sale = 4000, stock = 3, status = 'active' } = {}) {
  const productId = await id(
    'INSERT INTO products(status,name,slug,sku,base_price_cents,base_sale_price_cents) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
    [status, name, `${sku.toLowerCase()}-${sequence}`, sku, price, sale],
  )
  const variantId = await id("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',$2,true) RETURNING id", [productId, stock])
  return { productId, variantId, regularCents: price, unitCents: sale ?? price }
}

const checkoutBody = (item, overrides = {}) => ({
  checkoutKey: crypto.randomUUID(),
  customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456' },
  delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: '', notes: '' },
  lines: [{ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: item.regularCents, expectedUnitCents: item.unitCents }],
  expected: { subtotalCents: item.unitCents, deliveryFeeCents: 500, totalCents: item.unitCents + 500 },
  ...overrides,
})

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  const app = createApp({ db: pool, config, logger: silent, ...WITHOUT_ORDER_LIMITS })
  server = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

beforeEach(async () => {
  await resetTestDatabase(pool); sequence = 0
  await pool.query('UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900')
  adminId = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('orders_admin','orders@example.com','Orders Admin','unused') RETURNING id")).id
  const token = createSessionToken()
  await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [adminId, hashSessionToken(token)])
  cookie = `sf_admin=${token}`
})

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  await pool.end()
})

test('checkout creates one immutable pending COD snapshot, reservation, history and notification', async () => {
  const item = await product()
  const response = await publicPost('/orders', checkoutBody(item))
  assert.equal(response.status, 201)
  const { order } = await response.json()
  assert.match(order.reference, /^SF-[A-HJ-NP-Z2-9]{6}$/)
  assert.equal(order.status, 'pending_confirmation')
  assert.equal(order.paymentMethod, 'cod')
  assert.deepEqual([order.lines[0].priceCents, order.lines[0].salePriceCents, order.lines[0].unitCents, order.totalCents], [5000, 4000, 4000, 4500])
  const stock = await one('SELECT on_hand,reserved,available FROM variant_stock WHERE variant_id=$1', [item.variantId])
  assert.deepEqual([Number(stock.on_hand), Number(stock.reserved), Number(stock.available)], [3, 1, 2])
  assert.equal((await one('SELECT count(*)::int AS count FROM order_status_history')).count, 1)
  assert.equal((await one('SELECT count(*)::int AS count FROM admin_notifications')).count, 1)
  assert.equal((await one('SELECT count(*)::int AS count FROM stock_movements')).count, 0)
  assert.equal((await one('SELECT count(*)::int AS count FROM payment_transactions')).count, 0)
})

test('checkout accepts approved email providers and Lebanese mobiles, while malformed or unsupported contact data writes nothing', async () => {
  const item = await product({ stock: 30 })
  const validEmails = ['customer@GMAIL.COM', '  Person.Name@Outlook.com  ', 'someone@yahoo.co.uk']
  const validPhones = ['03 123 456', '70 123 456', '71 123 456', '76 123 456', '78 123 456', '79 123 456', '81 123 456', '+961 3 123 456', '+961 70 123 456', '+961 71 123 456', '+961 76 123 456', '+961 78 123 456', '+961 79 123 456', '+961 81 123 456']
  for (const email of validEmails) {
    const response = await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email, phone: '70 123 456' } }))
    assert.equal(response.status, 201, email)
  }
  for (const phone of validPhones) {
    const response = await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone } }))
    assert.equal(response.status, 201, phone)
  }
  const accepted = validEmails.length + validPhones.length
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, accepted)
  // Domain lowercased, local part as typed, whitespace trimmed.
  assert.deepEqual((await pool.query("SELECT DISTINCT customer_email FROM orders WHERE customer_email <> 'maya@gmail.com'")).rows.map(({ customer_email: email }) => email).sort(), ['Person.Name@outlook.com', 'customer@gmail.com', 'someone@yahoo.co.uk'])

  // A direct API call cannot bypass the provider allowlist.
  for (const email of ['person@company.com', 'person@domain.co.uk', 'someone@asdad.com', 'user@gmial.com', 'user@mail.gmail.com', 'user@gmail.com.lb', 'owner@specialfindslb.com']) {
    const response = await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email, phone: '70 123 456' } }))
    assert.equal(response.status, 422, email)
    assert.deepEqual((await response.json()).error.fields, { 'customer.email': 'Please use a supported email provider.' }, email)
  }

  const invalidEmails = ['dasdw@', 'abc', 'a@b', '@gmail.com', 'user@', 'user@.com', 'user@example.', 'user..name@example.com', 'user@example..com', 'user@-example.com', 'user@example-.com', 'user@@example.com', 'first@example.com,second@example.com', 'user @example.com', `user@example.com\n`, 'a'.repeat(255), ['user@example.com'], { value: 'user@example.com' }]
  for (const email of invalidEmails) {
    const response = await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email, phone: '70 123 456' } }))
    assert.equal(response.status, 422, String(email))
    assert.equal((await response.json()).error.fields['customer.email'], 'Enter a valid email address.', String(email))
  }
  const invalidPhones = ['08 123 456', '01 123 456', '04 123 456', '05 123 456', '06 123 456', '09 123 456', '72 123 456', '77 123 456', '70 123', '70 123 4567', '70 ABC 456', '+962 70 123 456', '70 123 456 / 71 123 456', `70 123 456\n`, ['70 123 456'], { value: '70 123 456' }]
  for (const phone of invalidPhones) {
    const response = await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone } }))
    assert.equal(response.status, 422, String(phone))
  }
  for (const table of ['orders', 'order_items', 'order_status_history', 'admin_notifications']) {
    assert.equal((await one(`SELECT count(*)::int AS count FROM ${table}`)).count, accepted, table)
  }
  const stock = await one('SELECT on_hand,reserved,available FROM variant_stock WHERE variant_id=$1', [item.variantId])
  assert.deepEqual([Number(stock.on_hand), Number(stock.reserved), Number(stock.available)], [30, accepted, 30 - accepted])
})

test('checkout is idempotent by checkoutKey and duplicate cart identities are rejected', async () => {
  const item = await product({ stock: 1 })
  const body = checkoutBody(item)
  const [first, retry] = await Promise.all([publicPost('/orders', body), publicPost('/orders', body)])
  assert.deepEqual([first.status, retry.status], [201, 201])
  assert.equal((await first.json()).order.reference, (await retry.json()).order.reference)
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 1)
  assert.equal((await one('SELECT reserved FROM variant_stock WHERE variant_id=$1', [item.variantId])).reserved, '1')
  const reused = { ...body, customer: { ...body.customer, name: 'Different Customer' } }
  assert.equal((await publicPost('/orders', reused)).status, 409)
  const duplicate = { ...checkoutBody(item), lines: [...body.lines, ...body.lines] }
  assert.equal((await publicPost('/orders', duplicate)).status, 422)
})

test('concurrent final-stock checkouts serialize and cannot oversell', async () => {
  const item = await product({ stock: 1 })
  const responses = await Promise.all([publicPost('/orders', checkoutBody(item)), publicPost('/orders', checkoutBody(item))])
  assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 409])
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 1)
  const stock = await one('SELECT on_hand,reserved,available FROM variant_stock WHERE variant_id=$1', [item.variantId])
  assert.deepEqual([Number(stock.on_hand), Number(stock.reserved), Number(stock.available)], [1, 1, 0])
})

test('checkout rejects quote, fee, stock, lifecycle, pairing and mass-assignment tampering atomically', async () => {
  const item = await product({ stock: 1 })
  const other = await product({ name: 'Other', stock: 1 })
  const attempts = [
    { ...checkoutBody(item), status: 'confirmed' },
    { ...checkoutBody(item), lines: [{ ...checkoutBody(item).lines[0], quantity: 0 }] },
    { ...checkoutBody(item), lines: [{ ...checkoutBody(item).lines[0], expectedUnitCents: 1 }], expected: { subtotalCents: 1, deliveryFeeCents: 500, totalCents: 501 } },
    { ...checkoutBody(item), expected: { subtotalCents: 4000, deliveryFeeCents: 1, totalCents: 4001 } },
    { ...checkoutBody(item), lines: [{ ...checkoutBody(item).lines[0], quantity: 2 }], expected: { subtotalCents: 8000, deliveryFeeCents: 500, totalCents: 8500 } },
    { ...checkoutBody(item), lines: [{ ...checkoutBody(item).lines[0], variantId: other.variantId }] },
  ]
  for (const body of attempts) assert.ok([409, 422].includes((await publicPost('/orders', body)).status))
  await pool.query("UPDATE products SET status='archived' WHERE id=$1", [item.productId])
  assert.equal((await publicPost('/orders', checkoutBody(item))).status, 409)
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 0)
})

test('missing delivery fee blocks checkout while free delivery snapshots zero', async () => {
  const item = await product()
  await pool.query('UPDATE store_settings SET delivery_fee_inside_cents=NULL')
  assert.equal((await publicPost('/orders', checkoutBody(item))).status, 409)
  await pool.query('UPDATE store_settings SET free_delivery=true')
  const body = checkoutBody(item, { expected: { subtotalCents: 4000, deliveryFeeCents: 0, totalCents: 4000 } })
  const response = await publicPost('/orders', body)
  assert.equal(response.status, 201)
  assert.equal((await response.json()).order.deliveryFeeCents, 0)
})

test('confirm preserves reservation; cancel releases it without moving On hand', async () => {
  const item = await product()
  let order = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  let orderId = await orderIdFor(order)
  let response = await admin('POST', `/orders/${orderId}/confirm`, {})
  assert.equal(response.status, 200)
  assert.equal((await response.json()).order.status, 'confirmed')
  assert.equal((await one('SELECT reserved FROM variant_stock WHERE variant_id=$1', [item.variantId])).reserved, '1')
  assert.equal((await admin('POST', `/orders/${orderId}/cancel`, {})).status, 409)

  order = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  orderId = await orderIdFor(order)
  response = await admin('POST', `/orders/${orderId}/cancel`, {})
  assert.equal(response.status, 200)
  assert.equal((await response.json()).order.status, 'cancelled')
  assert.equal((await one('SELECT stock FROM product_variants WHERE id=$1', [item.variantId])).stock, 3)
  assert.equal((await one('SELECT reserved FROM variant_stock WHERE variant_id=$1', [item.variantId])).reserved, '1')
  // The customer's cancellation email is queued with it, once; the confirmed Order has none.
  const cancellations = async () => (await pool.query("SELECT order_id,recipient_email FROM email_outbox WHERE message_type='customer_order_cancelled'")).rows
  assert.deepEqual((await cancellations()).map((row) => [String(row.order_id), row.recipient_email]), [[orderId, 'maya@gmail.com']])
  assert.equal((await admin('POST', `/orders/${orderId}/cancel`, {})).status, 409)
  assert.equal((await cancellations()).length, 1)
  const emails = (await (await admin('GET', `/orders/${orderId}/emails`)).json()).emails
  assert.deepEqual(emails.map(({ type, status }) => [type, status]).find(([type]) => type === 'customer_order_cancelled'), ['customer_order_cancelled', 'pending'])
})

test('COD dispatch and failure atomically move stock and append one payment plus reversal', async () => {
  const item = await product()
  const order = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  const orderId = await orderIdFor(order)
  await admin('POST', `/orders/${orderId}/confirm`, {})
  let response = await admin('POST', `/orders/${orderId}/out-for-delivery`, {})
  assert.equal(response.status, 200)
  let detail = (await response.json()).order
  assert.deepEqual([detail.status, detail.paymentStatus, detail.paymentMethod], ['out_for_delivery', 'paid', 'cod'])
  assert.equal((await one('SELECT stock FROM product_variants WHERE id=$1', [item.variantId])).stock, 2)
  assert.equal((await admin('POST', `/orders/${orderId}/out-for-delivery`, {})).status, 409)
  response = await admin('POST', `/orders/${orderId}/delivery-failed`, {})
  detail = (await response.json()).order
  assert.deepEqual([detail.status, detail.paymentStatus], ['delivery_failed', 'unpaid'])
  assert.equal((await one('SELECT stock FROM product_variants WHERE id=$1', [item.variantId])).stock, 3)
  assert.equal((await admin('POST', `/orders/${orderId}/delivery-failed`, {})).status, 409)
  const ledger = (await pool.query('SELECT kind,method,amount_cents FROM payment_transactions ORDER BY id')).rows
  assert.deepEqual(ledger, [{ kind: 'payment', method: 'cod', amount_cents: 4500 }, { kind: 'reversal', method: 'cod', amount_cents: -4500 }])
  assert.deepEqual((await pool.query('SELECT reason,quantity_change FROM stock_movements ORDER BY id')).rows, [
    { reason: 'order_dispatch', quantity_change: -1 }, { reason: 'delivery_failed_return', quantity_change: 1 },
  ])
})

test('Admin records a verified Whish transfer once, with an immutable ledger and accurate revenue', async () => {
  const item = await product()
  const placed = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  const orderId = await orderIdFor(placed)
  const pay = (publicId) => admin('POST', '/orders/' + orderId + '/mark-whish-paid', { publicId })
  assert.equal((await pay('WH-123')).status, 409, 'pending Orders are ineligible')
  await admin('POST', '/orders/' + orderId + '/confirm', {})
  assert.deepEqual((await (await admin('GET', '/orders/' + orderId)).json()).order.allowedActions, ['out_for_delivery', 'mark_whish_paid'])
  for (const body of [{}, { publicId: '' }, { publicId: 'x'.repeat(65) }, { publicId: 'WH-123', amountCents: 1 }, { publicId: 'ref\u0000' }]) {
    assert.equal((await admin('POST', '/orders/' + orderId + '/mark-whish-paid', body)).status, 422)
  }
  const paid = await pay(' WH-123 ')
  assert.equal(paid.status, 200)
  const detail = (await paid.json()).order
  assert.deepEqual([detail.status, detail.paymentStatus, detail.paymentMethod, detail.whishPublicId], ['confirmed', 'paid', 'whish', 'WH-123'])
  assert.deepEqual(detail.allowedActions, ['out_for_delivery'])
  assert.equal((await pay('WH-456')).status, 409, 'cannot record a second payment')
  assert.deepEqual((await pool.query('SELECT kind,method,amount_cents,whish_public_id,admin_id FROM payment_transactions')).rows, [
    { kind: 'payment', method: 'whish', amount_cents: 4500, whish_public_id: 'WH-123', admin_id: adminId },
  ])
  assert.equal((await one('SELECT stock FROM product_variants WHERE id=$1', [item.variantId])).stock, 3, 'recording payment does not move stock')
  assert.equal((await one('SELECT count(*)::int AS n FROM order_status_history')).n, 2, 'payment does not invent a status transition')
  const revenue = (await (await admin('GET', '/finance/revenue')).json())
  assert.equal(revenue.current.revenueCents, 4500)
  const transactions = (await (await admin('GET', '/finance/transactions')).json()).items
  assert.equal(transactions[0].method, 'whish')
  assert.equal((await admin('POST', '/orders/' + orderId + '/out-for-delivery', {})).status, 200)
  assert.equal((await admin('POST', '/orders/' + orderId + '/delivery-failed', {})).status, 200)
  assert.equal((await one('SELECT count(*)::int AS n FROM payment_transactions')).n, 1, 'no COD charge or Whish reversal')
  assert.equal((await one('SELECT stock FROM product_variants WHERE id=$1', [item.variantId])).stock, 3)
  assert.equal((await (await admin('GET', '/finance/revenue')).json()).current.revenueCents, 4500, 'historical Whish stays collected after failed delivery')
  const tracked = await (await publicPost('/track-order', { trackingId: placed.reference, phone: '70 123 456' })).text()
  assert.doesNotMatch(tracked, /whish|WH-123|payment/i)
})

test('Whish reference uniqueness across Orders and concurrent recording/dispatch are atomic', async () => {
  const item = await product({ stock: 12 })
  const orders = []
  for (let n = 0; n < 4; n++) {
    const placed = (await (await publicPost('/orders', checkoutBody(item))).json()).order
    const id = await orderIdFor(placed)
    await admin('POST', '/orders/' + id + '/confirm', {})
    orders.push(id)
  }
  const pay = (id, ref) => admin('POST', '/orders/' + id + '/mark-whish-paid', { publicId: ref })
  const sameRef = await Promise.all(orders.slice(0, 2).map((id) => pay(id, 'WH-SHARED')))
  assert.deepEqual(sameRef.map((r) => r.status).sort(), [200, 409])
  const loser = orders[sameRef.findIndex((r) => r.status === 409)]
  assert.deepEqual(await one('SELECT payment_status,payment_method FROM orders WHERE id=$1', [loser]), { payment_status: 'unpaid', payment_method: 'cod' })
  const repeats = await Promise.all(Array.from({ length: 5 }, (_, n) => pay(orders[2], 'WH-RACE-' + n)))
  assert.deepEqual(repeats.map((r) => r.status).sort(), [200, 409, 409, 409, 409])
  const dispatchRace = await Promise.all([pay(orders[3], 'WH-DISPATCH'), admin('POST', '/orders/' + orders[3] + '/out-for-delivery', {})])
  assert.equal(dispatchRace[1].status, 200)
  assert.ok([200, 409].includes(dispatchRace[0].status))
  assert.equal((await one('SELECT count(*)::int AS n FROM payment_transactions WHERE order_id=$1', [orders[3]])).n, 1)
  assert.equal((await one('SELECT count(*)::int AS n FROM payment_transactions')).n, 3)
})

test('Whish cannot be recorded for cancelled, dispatched, failed or missing Orders', async () => {
  const item = await product({ stock: 5 })
  const place = async () => orderIdFor((await (await publicPost('/orders', checkoutBody(item))).json()).order)
  const pay = (id) => admin('POST', '/orders/' + id + '/mark-whish-paid', { publicId: 'WH-INVALID' })
  const cancelled = await place()
  await admin('POST', '/orders/' + cancelled + '/cancel', {})
  assert.equal((await pay(cancelled)).status, 409)
  const dispatched = await place()
  await admin('POST', '/orders/' + dispatched + '/confirm', {})
  await admin('POST', '/orders/' + dispatched + '/out-for-delivery', {})
  assert.equal((await pay(dispatched)).status, 409)
  await admin('POST', '/orders/' + dispatched + '/delivery-failed', {})
  assert.equal((await pay(dispatched)).status, 409)
  assert.equal((await pay('999999')).status, 404)
  assert.equal((await pay('invalid')).status, 422)
})

test('below-reserved stock blocks dispatch with no side effects until stock is restored', async () => {
  const item = await product({ stock: 2 })
  const order = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  const orderId = await orderIdFor(order)
  await admin('POST', `/orders/${orderId}/confirm`, {})
  await pool.query('UPDATE product_variants SET stock=0 WHERE id=$1', [item.variantId])
  let response = await admin('POST', `/orders/${orderId}/out-for-delivery`, {})
  assert.equal(response.status, 409)
  assert.equal((await response.json()).error.code, 'dispatch_stock_shortage')
  assert.equal((await one('SELECT status FROM orders WHERE id=$1', [orderId])).status, 'confirmed')
  assert.equal((await one('SELECT count(*)::int AS count FROM stock_movements')).count, 0)
  assert.equal((await one('SELECT count(*)::int AS count FROM payment_transactions')).count, 0)
  await pool.query('UPDATE product_variants SET stock=2 WHERE id=$1', [item.variantId])
  response = await admin('POST', `/orders/${orderId}/out-for-delivery`, {})
  assert.equal(response.status, 200)
})

test('Track Order is phone-normalized, privacy-neutral and excludes payment/Admin data', async () => {
  const item = await product()
  const placed = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  let response = await publicPost('/track-order', { trackingId: placed.reference.toLowerCase(), phone: '+961 70 123 456' })
  assert.equal(response.status, 200)
  const text = JSON.stringify(await response.json())
  assert.doesNotMatch(text, /payment|whish|notification|admin|customer_email|maya@example/i)
  const failures = [
    { trackingId: placed.reference, phone: '71 123 456' },
    { trackingId: 'SF-AAAAAA', phone: '70 123 456' },
  ]
  const bodies = []
  for (const body of failures) { response = await publicPost('/track-order', body); bodies.push([response.status, await response.json()]) }
  assert.deepEqual(bodies[0], bodies[1])

  const local03 = checkoutBody(item, { customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: '03 654 321' } })
  const order03 = (await (await publicPost('/orders', local03)).json()).order
  response = await publicPost('/track-order', { trackingId: order03.reference, phone: '+961 3 654 321' })
  assert.equal(response.status, 200)
})

test('checkout and Track Order take any country in canonical E.164, and keep the same neutral failures', async () => {
  const item = await product({ stock: 30 })
  // The client sends E.164; the server re-validates it on its own and stores exactly that.
  const international = [
    ['+12025550123', '+12025550123'],
    ['+447400123456', '+447400123456'],
    ['+971501234567', '+971501234567'],
    ['+819012345678', '+819012345678'],
    ['+96170123456', '+96170123456'],
    // A bare national number is still read as Lebanese, so every historical Lebanese format keeps working.
    ['03 123 456', '+9613123456'],
    ['00961 81 123 456', '+96181123456'],
  ]
  for (const [sent, stored] of international) {
    const response = await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: sent } }))
    assert.equal(response.status, 201, sent)
    const { order } = await response.json()
    assert.equal((await one('SELECT customer_phone FROM orders WHERE tracking_id=$1', [order.reference])).customer_phone, stored, sent)
    // The same canonical number tracks the Order, whatever its country.
    assert.equal((await publicPost('/track-order', { trackingId: order.reference, phone: stored })).status, 200, stored)
  }
  // Impossible, malformed, over-long and wrong-country numbers are refused with nothing written.
  const before = (await one('SELECT count(*)::int AS count FROM orders')).count
  for (const phone of ['+1 202', '+44 7400', '+9999999999999', '+1'.padEnd(60, '9'), '+12025550123 +447400123456', '2025550123', '+0 000 000']) {
    const response = await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone } }))
    assert.equal(response.status, 422, phone)
    assert.deepEqual((await response.json()).error.fields, { 'customer.phone': 'Enter a valid phone number for the chosen country.' }, phone)
  }
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, before)

  // Privacy is unchanged: a wrong phone on a real tracking ID answers exactly like an unknown tracking ID.
  const placed = (await (await publicPost('/orders', checkoutBody(item, { customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: '+447400123456' } }))).json()).order
  const answers = []
  for (const lookup of [{ trackingId: placed.reference, phone: '+12025550123' }, { trackingId: 'SF-AAAAAA', phone: '+447400123456' }]) {
    const response = await publicPost('/track-order', lookup)
    answers.push([response.status, await response.json()])
  }
  assert.deepEqual(answers[0], answers[1])
  assert.equal(answers[0][0], 404)
})

test('Admin Order, finance, overview and notification endpoints are protected and real', async () => {
  const item = await product()
  const order = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  const orderId = await orderIdFor(order)
  for (const path of ['/admin/orders', '/admin/orders/1', '/admin/orders/1/emails', '/admin/finance/transactions', '/admin/finance/revenue', '/admin/overview', '/admin/notifications']) {
    assert.equal((await request('GET', path)).status, 401, path)
  }
  await admin('POST', `/orders/${orderId}/confirm`, {})
  await admin('POST', `/orders/${orderId}/out-for-delivery`, {})
  const orders = await (await admin('GET', '/orders')).json()
  assert.equal(orders.items.length, 1)
  const transactions = await (await admin('GET', '/finance/transactions')).json()
  assert.deepEqual([transactions.items.length, transactions.items[0].amountCents], [1, 4500])
  const revenue = await (await admin('GET', '/finance/revenue?days=30')).json()
  assert.equal(revenue.current.revenueCents, 4500)
  const overview = await (await admin('GET', '/overview')).json()
  assert.equal(overview.revenue.current.revenueCents, 4500)
  const notifications = await (await admin('GET', '/notifications')).json()
  assert.deepEqual([notifications.items.length, notifications.unreadCount], [1, 1])
  assert.equal((await admin('PATCH', `/notifications/${notifications.items[0].id}`, { read: true })).status, 204)
  assert.equal((await admin('DELETE', `/notifications/${notifications.items[0].id}`)).status, 204)
})

test('protected Admin email state is safe for pending, processing, sent, failed and unconfigured messages', async () => {
  await pool.query("UPDATE store_settings SET order_notification_email='admin@example.com'")
  const create = async () => {
    const payload = await (await publicPost('/orders', checkoutBody(await product()))).json()
    assert.doesNotMatch(JSON.stringify(payload), /admin@example|recipientEmail|lastFailure|providerMessageId|email_outbox|attempts/i)
    const placed = payload.order
    return orderIdFor(placed)
  }
  const pendingId = await create()
  let response = await admin('GET', `/orders/${pendingId}/emails`)
  assert.equal(response.status, 200)
  let emails = (await response.json()).emails
  assert.deepEqual(emails.map(({ type, recipientEmail, status, attempts, sentAt, lastFailure }) => ({ type, recipientEmail, status, attempts, sentAt, lastFailure })), [
    { type: 'customer_order_acknowledgment', recipientEmail: 'maya@gmail.com', status: 'pending', attempts: 0, sentAt: null, lastFailure: null },
    { type: 'admin_new_order', recipientEmail: 'admin@example.com', status: 'pending', attempts: 0, sentAt: null, lastFailure: null },
  ])
  assert.doesNotMatch(JSON.stringify(emails), /claim|lease|provider|last_error|outbox/i)
  for (const email of emails) assert.deepEqual(Object.keys(email).sort(), ['attempts', 'lastFailure', 'recipientEmail', 'sentAt', 'status', 'type'])
  // Email state is backend-owned: no write verb exists on the email resource.
  for (const [method, path] of [['POST', 'emails'], ['PATCH', 'emails'], ['PUT', 'emails'], ['DELETE', 'emails'], ['POST', 'emails/send'], ['PATCH', 'emails/1']]) {
    const body = method === 'DELETE' ? undefined : { status: 'sent', attempts: 0, recipient: 'x@example.com', claimToken: 'x', providerMessageId: 'x' }
    // POST /:id/emails reaches the Step 5 action allowlist (422); every other write has no route (404).
    assert.equal((await admin(method, `/orders/${pendingId}/${path}`, body)).status, method === 'POST' && path === 'emails' ? 422 : 404, `${method} ${path}`)
  }
  assert.equal((await one("SELECT count(*)::int AS count FROM email_outbox WHERE order_id=$1 AND status='pending' AND attempt_count=0", [pendingId])).count, 2)
  const storefront = await (await request('GET', '/storefront/products')).text()
  assert.doesNotMatch(storefront, /recipientEmail|lastFailure|providerMessageId|email_outbox|attempt_count|template_version|admin@example/i)

  const processingId = await create()
  await pool.query("UPDATE email_outbox SET status='processing',attempt_count=1,claim_token=$2,lease_expires_at=clock_timestamp()+interval '1 minute' WHERE order_id=$1", [processingId, crypto.randomUUID()])
  emails = (await (await admin('GET', `/orders/${processingId}/emails`)).json()).emails
  assert.ok(emails.every((email) => email.status === 'processing' && email.attempts === 1))
  assert.doesNotMatch(JSON.stringify(emails), /claim|lease/)

  const sentId = await create()
  await pool.query("UPDATE email_outbox SET status='sent',attempt_count=1,sent_at=clock_timestamp(),provider_message_id='private-provider-id' WHERE order_id=$1", [sentId])
  emails = (await (await admin('GET', `/orders/${sentId}/emails`)).json()).emails
  assert.ok(emails.every((email) => email.status === 'sent' && email.attempts === 1 && email.sentAt && email.lastFailure == null))
  assert.doesNotMatch(JSON.stringify(emails), /private-provider-id/)

  const failedId = await create()
  await pool.query("UPDATE email_outbox SET status='failed',attempt_count=2,last_error_code='provider_timeout',last_error_retryable=true,last_error_at=clock_timestamp() WHERE order_id=$1", [failedId])
  emails = (await (await admin('GET', `/orders/${failedId}/emails`)).json()).emails
  assert.ok(emails.every((email) => email.status === 'failed' && email.attempts === 2 && email.lastFailure === 'Temporary delivery failure'))
  assert.doesNotMatch(JSON.stringify(emails), /provider_timeout/)

  await pool.query('UPDATE store_settings SET order_notification_email=NULL')
  const unconfiguredId = await create()
  emails = (await (await admin('GET', `/orders/${unconfiguredId}/emails`)).json()).emails
  assert.deepEqual(emails.map(({ type, status }) => ({ type, status })), [{ type: 'customer_order_acknowledgment', status: 'pending' }])
  const before = (await one('SELECT count(*)::int AS count FROM email_outbox WHERE order_id=$1', [unconfiguredId])).count
  assert.equal((await admin('POST', `/orders/${unconfiguredId}/emails/resend`, {})).status, 404)
  assert.equal((await one('SELECT count(*)::int AS count FROM email_outbox WHERE order_id=$1', [unconfiguredId])).count, before)
})

test('checkout allowlists reject mass assignment, pollution shapes and non-JSON bodies without writes', async () => {
  const item = await product()
  const forbidden = [
    ['status', 'confirmed'], ['paymentStatus', 'paid'], ['paymentMethod', 'whish'], ['whishPublicId', 'WH-OWNED'],
    ['number', 1], ['trackingId', 'SF-AAAAAA'], ['subtotalCents', 1], ['totalCents', 1],
    ['sku', 'FORGED'], ['productName', 'Forged'], ['stock', 999], ['history', []], ['transactions', []], ['notification', {}],
  ]
  for (const [key, value] of forbidden) {
    const response = await publicPost('/orders', { ...checkoutBody(item), [key]: value })
    assert.equal(response.status, 422, key)
  }
  const line = checkoutBody(item); line.lines[0].sku = 'FORGED'
  assert.equal((await publicPost('/orders', line)).status, 422)
  const raw = await fetch(`${baseUrl}/api/v1/storefront/orders`, {
    method: 'POST', headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify(checkoutBody(item)).replace('{', '{"__proto__":{"polluted":true},'),
  })
  assert.equal(raw.status, 400)
  assert.equal({}.polluted, undefined)
  assert.equal((await publicPost('/orders', { ...checkoutBody(item), customer: { ...checkoutBody(item).customer, constructor: { prototype: { polluted: true } } } })).status, 422)
  assert.equal((await fetch(`${baseUrl}/api/v1/storefront/orders`, { method: 'POST', headers: { Origin: config.appOrigin, 'Content-Type': 'text/plain' }, body: '{}' })).status, 422)
  assert.equal((await fetch(`${baseUrl}/api/v1/storefront/orders`, { method: 'POST', headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ padding: 'x'.repeat(110_000) }) })).status, 413)
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 0)
})

test('hostile text is parameterized and remains plain snapshot data; public responses keep Admin payment data private', async () => {
  const item = await product({ name: '<img src=x onerror=alert(1)>' })
  const body = checkoutBody(item, {
    customer: { name: "Robert'); DROP TABLE orders;-- <script>alert(1)</script>", email: 'safe@gmail.com', phone: '70 123 456' },
    delivery: { zone: 'inside_beirut', area: '<b>Hamra</b>', address: "1'); SELECT pg_sleep(1);--", building: '', notes: '<svg onload=alert(1)>' },
  })
  const response = await publicPost('/orders', body)
  assert.equal(response.status, 201)
  const placed = (await response.json()).order
  assert.equal(placed.contact.name, body.customer.name)
  assert.equal(placed.delivery.address, body.delivery.address)
  assert.doesNotMatch(JSON.stringify(placed), /whishPublicId|paymentTransactions|adminId|checkoutKey|recipientMasked|lastFailure|providerMessageId|email_outbox|attempts/)
  const orderId = await orderIdFor(placed)
  await admin('POST', `/orders/${orderId}/confirm`, {})
  const whish = await admin('POST', `/orders/${orderId}/mark-whish-paid`, { publicId: "WH-1'); DROP TABLE orders;--<script>" })
  assert.equal(whish.status, 200, 'a verified reference is stored as plain text, never executed')
  const tracked = await publicPost('/track-order', { trackingId: placed.reference, phone: '70 123 456' })
  const publicText = JSON.stringify(await tracked.json())
  assert.doesNotMatch(publicText, /WH-1|payment|revenue|admin|checkoutKey|customer_email|recipientMasked|lastFailure|providerMessageId|email_outbox|attempts/i)
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 1)
})

test('all Step 5 Admin surfaces reject bad session states and production origin attacks', async () => {
  const paths = ['/orders', '/orders/1', '/orders/1/emails', '/finance/transactions', '/finance/revenue', '/overview', '/notifications']
  const expired = createSessionToken(); const revoked = createSessionToken()
  await pool.query(`INSERT INTO admin_sessions(admin_id,token_hash,created_at,last_seen_at,expires_at)
    VALUES($1,$2,now()-interval '2 days',now()-interval '2 days',now()-interval '1 day'),
          ($1,$3,now(),now(),now()+interval '1 day')`, [adminId, hashSessionToken(expired), hashSessionToken(revoked)])
  await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hashSessionToken(revoked)])
  for (const bad of [undefined, 'sf_admin=invalid', `sf_admin=${expired}`, `sf_admin=${revoked}`]) {
    for (const path of paths) assert.equal((await request('GET', `/admin${path}`, { session: bad })).status, 401, `${bad} ${path}`)
    assert.equal((await request('POST', '/admin/orders/1/mark-whish-paid', { session: bad, body: { publicId: 'WH-AUTH' } })).status, 401)
  }
  await pool.query('UPDATE admins SET is_enabled=false WHERE id=$1', [adminId])
  for (const path of paths) assert.equal((await request('GET', `/admin${path}`, { session: cookie })).status, 401, `disabled ${path}`)
  assert.equal((await admin('POST', '/orders/1/mark-whish-paid', { publicId: 'WH-AUTH' })).status, 401)
  await pool.query('UPDATE admins SET is_enabled=true WHERE id=$1', [adminId])

  const production = createApp({ db: pool, config: { ...config, nodeEnv: 'production' }, logger: silent, ...WITHOUT_ORDER_LIMITS })
  const productionServer = await new Promise((resolve) => { const listening = production.listen(0, '127.0.0.1', () => resolve(listening)) })
  const url = `http://127.0.0.1:${productionServer.address().port}/api/v1`
  try {
    for (const origin of [undefined, 'null', 'https://evil.example', `${config.appOrigin}.evil.example`]) {
      const headers = { Cookie: cookie, 'Content-Type': 'application/json' }
      if (origin !== undefined) headers.Origin = origin
      assert.equal((await fetch(`${url}/admin/orders/1/confirm`, { method: 'POST', headers, body: '{}' })).status, 403)
      assert.equal((await fetch(`${url}/admin/orders/1/mark-whish-paid`, { method: 'POST', headers, body: JSON.stringify({ publicId: 'WH-AUTH' }) })).status, 403)
    }
    const item = await product()
    const publicResponse = await fetch(`${url}/storefront/orders`, { method: 'POST', headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify(checkoutBody(item)) })
    assert.equal(publicResponse.status, 201, 'public checkout needs no Admin session')
  } finally {
    await new Promise((resolve, reject) => productionServer.close((error) => error ? reject(error) : resolve()))
  }
})

test('opposite cart order stress has deterministic locks and never double-reserves stock', async () => {
  for (let run = 0; run < 5; run += 1) {
    const first = await product({ name: `First ${run}`, stock: 1, price: 1000, sale: null })
    const second = await product({ name: `Second ${run}`, stock: 1, price: 2000, sale: null })
    const lines = [first, second].map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: item.regularCents, expectedUnitCents: item.unitCents }))
    const make = (ordered) => checkoutBody(first, { checkoutKey: crypto.randomUUID(), lines: ordered, expected: { subtotalCents: 3000, deliveryFeeCents: 500, totalCents: 3500 } })
    const attempts = await Promise.all([publicPost('/orders', make(lines)), publicPost('/orders', make(lines.toReversed()))])
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [201, 409])
    const stocks = (await pool.query('SELECT reserved,available FROM variant_stock WHERE variant_id=ANY($1::bigint[]) ORDER BY variant_id', [[first.variantId, second.variantId]])).rows
    assert.deepEqual(stocks.map((row) => [Number(row.reserved), Number(row.available)]), [[1, 0], [1, 0]])
  }
})

test('checkout races Inventory adjustments and Product price changes without lost updates or stale snapshots', async () => {
  for (let run = 0; run < 5; run += 1) {
    const item = await product({ stock: 1 })
    const [checkout, adjustment] = await Promise.all([
      publicPost('/orders', checkoutBody(item)),
      admin('POST', `/inventory/${item.variantId}/adjustments`, { delta: -1, reason: 'correction', note: null, acknowledgeStockBelowReserved: false }),
    ])
    assert.deepEqual([checkout.status, adjustment.status].sort(), [201, 409])
    const stock = await one('SELECT on_hand,reserved,available FROM variant_stock WHERE variant_id=$1', [item.variantId])
    assert.ok((Number(stock.on_hand) === 1 && Number(stock.reserved) === 1 && Number(stock.available) === 0)
      || (Number(stock.on_hand) === 0 && Number(stock.reserved) === 0 && Number(stock.available) === 0))
  }
  for (let run = 0; run < 5; run += 1) {
    const item = await product({ stock: 2 })
    const [checkout] = await Promise.all([
      publicPost('/orders', checkoutBody(item)),
      pool.query('UPDATE product_variants SET sale_price_cents=3500 WHERE id=$1', [item.variantId]),
    ])
    assert.ok([201, 409].includes(checkout.status))
    if (checkout.status === 201) {
      const created = (await checkout.json()).order
      const snapshot = await one('SELECT sale_price_cents FROM order_items WHERE order_id=$1', [await orderIdFor(created)])
      assert.equal(snapshot.sale_price_cents, 4000)
    }
  }
})

test('forced item, history, notification and email enqueue failures roll the whole checkout back', async () => {
  for (const table of ['order_items', 'order_status_history', 'admin_notifications', 'email_outbox']) {
    const item = await product()
    await pool.query(`CREATE TRIGGER step5_forced_failure BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION reject_row_changes()`)
    try {
      assert.equal((await publicPost('/orders', checkoutBody(item))).status, 500, table)
      assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 0)
      assert.equal((await one('SELECT reserved FROM variant_stock WHERE variant_id=$1', [item.variantId])).reserved, '0')
      assert.equal((await one('SELECT count(*)::int AS count FROM admin_notifications')).count, 0)
      assert.equal((await one('SELECT count(*)::int AS count FROM email_outbox')).count, 0)
    } finally {
      await pool.query(`DROP TRIGGER step5_forced_failure ON ${table}`)
    }
  }
})

test('illegal and concurrent Admin transitions produce exactly one status, stock and ledger effect', async () => {
  const pendingItem = await product({ stock: 2 })
  const pending = (await (await publicPost('/orders', checkoutBody(pendingItem))).json()).order
  const pendingId = await orderIdFor(pending)
  assert.equal((await admin('POST', `/orders/${pendingId}/out-for-delivery`, {})).status, 409)
  assert.equal((await admin('POST', `/orders/${pendingId}/delivery-failed`, {})).status, 409)
  const decision = await Promise.all([admin('POST', `/orders/${pendingId}/confirm`, {}), admin('POST', `/orders/${pendingId}/cancel`, {})])
  assert.deepEqual(decision.map(({ status }) => status).sort(), [200, 409])

  const item = await product({ stock: 2 })
  const placed = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  const orderId = await orderIdFor(placed)
  await admin('POST', `/orders/${orderId}/confirm`, {})
  assert.equal((await admin('POST', `/orders/${orderId}/cancel`, {})).status, 409)
  const dispatches = await Promise.all([admin('POST', `/orders/${orderId}/out-for-delivery`, {}), admin('POST', `/orders/${orderId}/out-for-delivery`, {})])
  assert.deepEqual(dispatches.map(({ status }) => status).sort(), [200, 409])
  assert.equal((await one('SELECT stock FROM product_variants WHERE id=$1', [item.variantId])).stock, 1)
  assert.equal((await one("SELECT count(*)::int AS count FROM payment_transactions WHERE order_id=$1 AND kind='payment'", [orderId])).count, 1)
  const failures = await Promise.all([admin('POST', `/orders/${orderId}/delivery-failed`, {}), admin('POST', `/orders/${orderId}/delivery-failed`, {})])
  assert.deepEqual(failures.map(({ status }) => status).sort(), [200, 409])
  assert.equal((await one('SELECT stock FROM product_variants WHERE id=$1', [item.variantId])).stock, 2)
  assert.equal((await one("SELECT count(*)::int AS count FROM payment_transactions WHERE order_id=$1 AND kind='reversal'", [orderId])).count, 1)
  assert.equal((await one('SELECT COALESCE(sum(amount_cents),0)::int AS net FROM payment_transactions WHERE order_id=$1', [orderId])).net, 0)
})

test('multi-line dispatch is atomic and delivery fee/free-delivery revenue is exact', async () => {
  const first = await product({ stock: 2, price: 6000, sale: null })
  const second = await product({ stock: 2, price: 4000, sale: null })
  const lines = [first, second].map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: item.unitCents, expectedUnitCents: item.unitCents }))
  const placed = (await (await publicPost('/orders', checkoutBody(first, { lines, expected: { subtotalCents: 10000, deliveryFeeCents: 500, totalCents: 10500 } }))).json()).order
  const orderId = await orderIdFor(placed)
  await admin('POST', `/orders/${orderId}/confirm`, {})
  await pool.query('UPDATE product_variants SET stock=0 WHERE id=$1', [second.variantId])
  assert.equal((await admin('POST', `/orders/${orderId}/out-for-delivery`, {})).status, 409)
  assert.deepEqual((await pool.query('SELECT stock FROM product_variants WHERE id=ANY($1::bigint[]) ORDER BY id', [[first.variantId, second.variantId]])).rows.map(({ stock }) => stock), [2, 0])
  assert.equal((await one('SELECT count(*)::int AS count FROM stock_movements WHERE order_id=$1', [orderId])).count, 0)
  await pool.query('UPDATE product_variants SET stock=2 WHERE id=$1', [second.variantId])
  assert.equal((await admin('POST', `/orders/${orderId}/out-for-delivery`, {})).status, 200)
  assert.equal((await one("SELECT amount_cents FROM payment_transactions WHERE order_id=$1 AND kind='payment'", [orderId])).amount_cents, 10500)

  await pool.query('UPDATE store_settings SET free_delivery=true')
  const freeItem = await product({ price: 10000, sale: null })
  const free = (await (await publicPost('/orders', checkoutBody(freeItem, { expected: { subtotalCents: 10000, deliveryFeeCents: 0, totalCents: 10000 } }))).json()).order
  const freeId = await orderIdFor(free)
  await admin('POST', `/orders/${freeId}/confirm`, {}); await admin('POST', `/orders/${freeId}/out-for-delivery`, {})
  assert.equal((await one("SELECT amount_cents FROM payment_transactions WHERE order_id=$1 AND kind='payment'", [freeId])).amount_cents, 10000)
})

test('active option Products checkout by stable Product/Variant identity and reject historical Variants', async () => {
  const item = await product({ stock: 2 })
  await pool.query('UPDATE product_variants SET is_active=false WHERE id=$1', [item.variantId])
  const optionId = await id("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Color',1,true) RETURNING id", [item.productId])
  const valueId = await id("INSERT INTO product_option_values(option_id,label,position,price_adjustment_cents,is_active) VALUES($1,'Rose',1,0,true) RETURNING id", [optionId])
  const variantId = await id("INSERT INTO product_variants(product_id,combination_key,sku,stock,is_active) VALUES($1,$2,'ROSE-1',2,true) RETURNING id", [item.productId, valueId])
  await pool.query('INSERT INTO variant_option_values(product_id,variant_id,option_id,option_value_id) VALUES($1,$2,$3,$4)', [item.productId, variantId, optionId, valueId])
  const optionItem = { ...item, variantId }
  const response = await publicPost('/orders', checkoutBody(optionItem))
  assert.equal(response.status, 201)
  const line = (await response.json()).order.lines[0]
  assert.deepEqual(line.options, [{ name: 'Color', value: 'Rose' }])
  assert.equal((await publicPost('/orders', checkoutBody(item))).status, 409)
})

test('Order snapshots, status history and finance ledger reject direct mutation', async () => {
  const item = await product()
  const placed = (await (await publicPost('/orders', checkoutBody(item))).json()).order
  const orderId = await orderIdFor(placed)
  await admin('POST', `/orders/${orderId}/confirm`, {}); await admin('POST', `/orders/${orderId}/out-for-delivery`, {})
  for (const statement of [
    ['UPDATE order_items SET product_name=$2 WHERE order_id=$1', [orderId, 'Changed']],
    ['DELETE FROM order_status_history WHERE order_id=$1', [orderId]],
    ['UPDATE payment_transactions SET amount_cents=1 WHERE order_id=$1', [orderId]],
    ['DELETE FROM payment_transactions WHERE order_id=$1', [orderId]],
  ]) await assert.rejects(pool.query(...statement), (error) => error.code === '55000')
  assert.equal((await one('SELECT product_name FROM order_items WHERE order_id=$1', [orderId])).product_name, 'Rose Bag')
  assert.equal((await one('SELECT amount_cents FROM payment_transactions WHERE order_id=$1', [orderId])).amount_cents, 4500)
})

test('a Product in order history can only be archived (D26); delete is refused and changes nothing, Orders keep their snapshot', async () => {
  const item = await product({ name: 'Gone Bag', sku: 'GONE-1', stock: 5 })
  const kept = await product({ name: 'Kept Bag', sku: 'KEPT-1' })
  const place = async (lines) => {
    const body = checkoutBody(item)
    body.lines = lines.map((line) => ({ productId: line.productId, variantId: line.variantId, quantity: 1, expectedRegularCents: line.regularCents, expectedUnitCents: line.unitCents }))
    const subtotalCents = lines.reduce((sum, line) => sum + line.unitCents, 0)
    body.expected = { subtotalCents, deliveryFeeCents: 500, totalCents: subtotalCents + 500 }
    const response = await publicPost('/orders', body)
    assert.equal(response.status, 201)
    const order = (await response.json()).order
    return { order, id: await orderIdFor(order) }
  }
  const delivered = await place([item, kept])
  await admin('POST', `/orders/${delivered.id}/confirm`, {}); await admin('POST', `/orders/${delivered.id}/out-for-delivery`, {})
  const pending = await place([item]); const toCancel = await place([item])

  const ok = async (response) => { assert.equal(response.status, 200); return response.json() }
  const facts = async () => ({
    detail: (await ok(await admin('GET', `/orders/${delivered.id}`))).order,
    tracked: (await ok(await publicPost('/track-order', { trackingId: delivered.order.reference, phone: '70 123 456' }))).order,
    items: (await pool.query('SELECT * FROM order_items ORDER BY id')).rows,
    orders: (await pool.query('SELECT * FROM orders ORDER BY id')).rows,
    history: (await pool.query('SELECT * FROM order_status_history ORDER BY id')).rows,
    payments: (await pool.query('SELECT * FROM payment_transactions ORDER BY id')).rows,
    outbox: (await pool.query('SELECT id,message_type,status FROM email_outbox ORDER BY id')).rows,
    email: await findOrderEmailSnapshot(pool, delivered.id),
    revenue: await ok(await admin('GET', '/finance/revenue?days=30')),
    transactions: await ok(await admin('GET', '/finance/transactions?page=1&pageSize=25')),
    list: await ok(await admin('GET', '/orders?page=1&pageSize=25')),
  })
  const before = await facts()
  assert.equal(before.items.length, 4)
  const { slug } = await one('SELECT slug FROM products WHERE id=$1', [item.productId])
  assert.equal((await request('GET', `/storefront/products/${slug}`)).status, 200)

  // Archive-only once ever ordered (owner decision D26): the delete is refused before anything changes.
  const refused = await admin('DELETE', `/products/${item.productId}`)
  assert.equal(refused.status, 409)
  assert.equal((await refused.json()).error.code, 'product_ordered')
  assert.deepEqual(await facts(), before)
  for (const table of ['products', 'product_variants']) assert.equal((await one(`SELECT count(*)::int AS count FROM ${table} WHERE ${table === 'products' ? 'id' : 'product_id'}=$1`, [item.productId])).count, 1, table)
  assert.equal((await one('SELECT count(*)::int AS count FROM sku_registry WHERE sku_key=$1', ['gone-1'])).count, 1)

  // Archive takes it off the storefront; every Order surface keeps its snapshot and live links.
  assert.equal((await admin('PATCH', `/products/${item.productId}/status`, { status: 'archived' })).status, 200)
  assert.equal((await request('GET', `/storefront/products/${slug}`)).status, 404)
  const after = await facts()
  for (const key of Object.keys(before)) assert.deepEqual(after[key], before[key], key)
  assert.ok(after.items.every((row) => row.product_id !== null))

  // Open Orders of the archived Product still finish with exact stock and ledger effects.
  let response = await admin('POST', `/orders/${toCancel.id}/cancel`, {})
  assert.equal(response.status, 200)
  for (const action of ['confirm', 'out-for-delivery', 'delivery-failed']) {
    response = await admin('POST', `/orders/${pending.id}/${action}`, {})
    assert.equal(response.status, 200, action)
  }
  assert.deepEqual((await pool.query('SELECT kind,amount_cents FROM payment_transactions WHERE order_id=$1 ORDER BY id', [pending.id])).rows, [{ kind: 'payment', amount_cents: 4500 }, { kind: 'reversal', amount_cents: -4500 }])
  assert.deepEqual((await pool.query('SELECT reason, quantity_change FROM stock_movements WHERE order_id=$1 ORDER BY id', [pending.id])).rows, [{ reason: 'order_dispatch', quantity_change: -1 }, { reason: 'delivery_failed_return', quantity_change: 1 }])
  // A Product never ordered still hard-deletes.
  const fresh = await product({ name: 'Never Ordered', sku: 'FRESH-1' })
  assert.equal((await admin('DELETE', `/products/${fresh.productId}`)).status, 204)
})

test('the notification list keeps every unread entry plus the 50 newest, so it never grows with history', async () => {
  for (let index = 0; index < 60; index += 1) {
    const order = await one(
      `INSERT INTO orders (tracking_id,checkout_key,status,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
       VALUES ($1,$2,'pending_confirmation','Customer','c@example.com','+96170123456','inside_beirut','Hamra','Street',1000,0,1000,now()) RETURNING id`,
      [`SF-${'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[index % 32]}${'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(index / 32)]}AAAA`, crypto.randomUUID()],
    )
    // The 5 oldest stay unread; everything newer is read.
    await pool.query("INSERT INTO admin_notifications(order_id,created_at,read_at) VALUES($1, now() - ($2::int * interval '1 minute'), CASE WHEN $2::int > 55 THEN NULL ELSE now() END)", [order.id, 60 - index])
  }
  const { items, unreadCount } = await (await admin('GET', '/notifications')).json()
  assert.equal(items.length, 55, '50 newest read + the 5 older unread')
  assert.equal(unreadCount, 5)
  assert.equal(items.filter(({ unread }) => unread).length, 5)
})

test('Today, period filters and revenue days are Beirut days even in a GMT session (Neon runs in GMT)', async () => {
  const { default: pg } = await import('pg')
  const { createOrderService } = await import('../services/orderService.js')
  const gmt = new pg.Pool({ connectionString: config.databaseUrl, options: '-c TimeZone=GMT' })
  try {
    assert.equal((await gmt.query('SHOW TimeZone')).rows[0].TimeZone, 'GMT')
    // 00:30 in Beirut is still the previous day in GMT.
    const earlyToday = "(((now() AT TIME ZONE 'Asia/Beirut')::date)::timestamp + interval '30 minutes') AT TIME ZONE 'Asia/Beirut'"
    const order = await one(
      `INSERT INTO orders (tracking_id,checkout_key,status,payment_status,payment_method,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
       VALUES ('SF-TZTEST',$1,'out_for_delivery','paid','cod','Night Owl','owl@example.com','+96170123456','inside_beirut','Hamra','Street',1000,0,1000,${earlyToday}) RETURNING id`,
      [crypto.randomUUID()],
    )
    await pool.query(`INSERT INTO payment_transactions(order_id,kind,method,amount_cents,admin_id,occurred_at) VALUES ($1,'payment','cod',1000,$2,${earlyToday})`, [order.id, adminId])
    const service = createOrderService({ db: gmt, ...WITHOUT_ORDER_LIMITS })
    const today = await service.list({ page: 1, pageSize: 10, search: '', status: '', payment: '', period: '1' })
    assert.deepEqual(today.items.map(({ id }) => id), [String(order.id)])
    const ledger = await service.transactions({ page: 1, pageSize: 10, search: '', period: '1', status: '' })
    assert.equal(ledger.items.length, 1)
    const revenue = await service.revenue({ days: 7 })
    assert.equal(revenue.series.at(-1).value, 1000, "a 00:30 Beirut payment is on today's bar")
    assert.equal(revenue.current.revenueCents, 1000)
    assert.equal(revenue.previous.revenueCents, 0)
  } finally {
    await gmt.end()
  }
})
