import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { createEmailDispatcher } from '../email/dispatcher.js'
import { renderOrderEmail } from '../email/templates.js'
import { EmailTransportError } from '../email/transport.js'
import {
  EMAIL_MESSAGE, claimDueEmails, enqueueOrderEmails, findOrderEmailSnapshot, markEmailFailed, markEmailSent, renewEmailLease,
} from '../repositories/emailOutboxRepository.js'
import { createOrderService } from '../services/orderService.js'
import { validateCheckout } from '../validation/orders.js'
import { assertTestDatabase } from '../db/safety.js'
import { resetTestDatabase } from './database.js'
import { WITHOUT_ORDER_LIMITS } from './test-limits.js'

const silent = { error() {}, warn() {} }
let config, pool, sequence = 0
const one = async (sql, values) => (await pool.query(sql, values)).rows[0]

async function product({ stock = 20, withImage = false } = {}) {
  sequence += 1
  const created = await one(
    `INSERT INTO products(status,name,slug,sku,base_price_cents,base_sale_price_cents)
     VALUES('active',$1,$2,$3,5000,4000) RETURNING id`,
    [`Snapshot Bag ${sequence}`, `snapshot-bag-${sequence}`, `BAG-${sequence}`],
  )
  const variant = await one(
    "INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',$2,true) RETURNING id",
    [created.id, stock],
  )
  if (withImage) {
    const media = await one(
      `INSERT INTO media_files(storage_key,original_filename,content_type,byte_size)
       VALUES($1,'snapshot.png','image/png',64) RETURNING id`,
      [`email-snapshot-${sequence}.png`],
    )
    await pool.query(
      'INSERT INTO product_media(product_id,media_file_id,alt_text,position) VALUES($1,$2,$3,1)',
      [created.id, media.id, `Snapshot Bag ${sequence}`],
    )
  }
  return { productId: String(created.id), variantId: String(variant.id) }
}

function checkoutValues(item, overrides = {}) {
  return validateCheckout({
    checkoutKey: randomUUID(),
    customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456' },
    delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: 'Building 2', notes: 'Call first' },
    lines: [{ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: 5000, expectedUnitCents: 4000 }],
    expected: { subtotalCents: 4000, deliveryFeeCents: 500, totalCents: 4500 },
    ...overrides,
  })
}

async function place({ adminEmail = 'admin-old@example.com', onEmailsEnqueued, values, productOptions } = {}) {
  await pool.query(
    'UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900,order_notification_email=$1',
    [adminEmail],
  )
  const item = await product(productOptions)
  const service = createOrderService({ db: pool, baseUrl: '/media', onEmailsEnqueued, ...WITHOUT_ORDER_LIMITS })
  const confirmation = await service.checkout(values ?? checkoutValues(item))
  const order = await one('SELECT id,* FROM orders WHERE tracking_id=$1', [confirmation.reference])
  return { service, item, confirmation, order }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Everything an email must never touch: the Order row, stock/reservation, history, bell and payments.
const business = async (orderId, variantId) => ({
  order: await one('SELECT * FROM orders WHERE id=$1', [orderId]),
  stock: await one('SELECT stock,reserved FROM product_variants JOIN variant_stock ON variant_stock.variant_id=product_variants.id WHERE product_variants.id=$1', [variantId]),
  history: (await one('SELECT count(*)::int AS count FROM order_status_history WHERE order_id=$1', [orderId])).count,
  bell: (await one('SELECT count(*)::int AS count FROM admin_notifications')).count,
  payments: (await one('SELECT count(*)::int AS count FROM payment_transactions')).count,
})
const outbox = () => pool.query('SELECT * FROM email_outbox ORDER BY id').then(({ rows }) => rows)

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
})

beforeEach(async () => { await resetTestDatabase(pool); sequence = 0 })
after(async () => { await pool.end() })

test('Checkout atomically snapshots both recipients, versions and stable unique keys', async () => {
  let wakes = 0
  const { service, confirmation, order } = await place({ onEmailsEnqueued: () => { wakes += 1 } })
  assert.equal(wakes, 1, 'post-commit wake occurs for a newly committed Order')
  const rows = await outbox()
  assert.deepEqual(rows.map(({ message_type }) => message_type), [
    EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT, EMAIL_MESSAGE.ADMIN_NEW_ORDER,
  ])
  assert.deepEqual(rows.map(({ recipient_email }) => recipient_email), ['maya@gmail.com', 'admin-old@example.com'])
  assert.deepEqual(rows.map(({ template_version }) => template_version), ['customer-order-ack:v2', 'admin-new-order:v1'])
  // Row-unique random keys (security sweep B5.3): never derived from the Order id, so a restored or reused id cannot collide.
  for (const { idempotency_key: key } of rows) assert.match(key, /^outbox:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.notEqual(rows[0].idempotency_key, rows[1].idempotency_key)
  assert.ok(rows.every(({ order_id, order_reference }) => String(order_id) === String(order.id) && order_reference === confirmation.reference))

  await pool.query("UPDATE store_settings SET order_notification_email='admin-new@example.com'")
  const retry = await service.checkout(validateCheckout({
    ...checkoutValues({ productId: String((await one('SELECT product_id FROM product_variants LIMIT 1')).product_id), variantId: String((await one('SELECT id FROM product_variants LIMIT 1')).id) }),
    checkoutKey: order.checkout_key,
  }))
  assert.equal(retry.reference, confirmation.reference)
  await Promise.all(Array.from({ length: 4 }, () => enqueueOrderEmails(pool, {
    orderId: order.id,
    reference: order.tracking_id,
    customerEmail: order.customer_email,
    adminEmail: 'admin-old@example.com',
  })))
  assert.equal((await outbox()).length, 2)
  assert.equal((await outbox())[1].recipient_email, 'admin-old@example.com')
  await pool.query("UPDATE products SET name='Current Catalogue Name'")
  const snapshot = await findOrderEmailSnapshot(pool, order.id)
  const rendered = renderOrderEmail({
    messageType: EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT, snapshot, appOrigin: config.appOrigin,
  })
  assert.match(rendered.text, /Snapshot Bag 1/)
  assert.doesNotMatch(rendered.text, /Current Catalogue Name/)
})

test('post-commit wake failures and latency never replace a successful Checkout response', async () => {
  const first = await place({ adminEmail: null, onEmailsEnqueued: () => { throw new Error('wake failed') } })
  assert.equal(first.confirmation.status, 'pending_confirmation')
  await resetTestDatabase(pool)
  const second = await place({ adminEmail: null, onEmailsEnqueued: () => Promise.reject(new Error('async wake failed')) })
  assert.equal(second.confirmation.status, 'pending_confirmation')
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 1)
  await resetTestDatabase(pool)
  const third = await place({ adminEmail: null, onEmailsEnqueued: () => new Promise(() => {}) })
  assert.equal(third.confirmation.status, 'pending_confirmation', 'a wake that never settles is not awaited')
  assert.equal((await outbox())[0].status, 'pending', 'the durable row waits for the next scan')
})

test('missing Admin recipient still commits Order and queues only the customer message', async () => {
  const { confirmation } = await place({ adminEmail: null })
  assert.equal(confirmation.status, 'pending_confirmation')
  const rows = await outbox()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].message_type, EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT)
})

test('Admin delivery retries the snapshotted recipient after Store Details changes', async () => {
  await place()
  const attempted = []
  const first = createEmailDispatcher({
    db: pool,
    transport: { async send(message) {
      attempted.push(message.to)
      if (message.to === 'admin-old@example.com') throw new EmailTransportError('provider_busy')
      return { providerMessageId: 'customer-sent' }
    } },
    appOrigin: config.appOrigin,
    logger: silent,
  })
  await first.runOnce()
  await pool.query("UPDATE store_settings SET order_notification_email='admin-new@example.com'")
  await pool.query("UPDATE email_outbox SET next_attempt_at=clock_timestamp() WHERE status='pending'")
  const second = createEmailDispatcher({
    db: pool,
    transport: { async send(message) { attempted.push(message.to); return { providerMessageId: 'admin-sent' } } },
    appOrigin: config.appOrigin,
    logger: silent,
  })
  await second.runOnce()
  assert.deepEqual(attempted.sort(), ['admin-old@example.com', 'admin-old@example.com', 'maya@gmail.com'])
  assert.doesNotMatch(attempted.join(','), /admin-new/)
  assert.ok((await outbox()).every(({ status }) => status === 'sent'))
})

test('outbox insertion failure rolls back all Checkout business writes', async () => {
  await pool.query('CREATE TRIGGER email_outbox_forced_failure BEFORE INSERT ON email_outbox FOR EACH ROW EXECUTE FUNCTION reject_row_changes()')
  try {
    await assert.rejects(place())
    for (const table of ['orders', 'order_items', 'order_status_history', 'admin_notifications', 'email_outbox']) {
      assert.equal((await one(`SELECT count(*)::int AS count FROM ${table}`)).count, 0, table)
    }
    assert.equal((await one('SELECT COALESCE(sum(reserved),0)::int AS reserved FROM variant_stock')).reserved, 0)
  } finally {
    await pool.query('DROP TRIGGER email_outbox_forced_failure ON email_outbox')
  }
})

test('customer and Admin templates are complete, escaped, readable and privacy-separated', () => {
  const snapshot = {
    order: {
      number: 7,
      tracking_id: 'SF-ABC234',
      customer_name: '<script>alert(1)</script> Maya',
      customer_email: 'maya@gmail.com',
      customer_phone: '+96170123456',
      delivery_zone: 'inside_beirut',
      delivery_area: 'Hamra',
      delivery_address: '<img src=x onerror=alert(1)> Main\nStreet',
      delivery_building: 'Building 2',
      delivery_notes: 'Call\r\nfirst',
      subtotal_cents: 8000,
      delivery_fee_cents: 0,
      total_cents: 8000,
      whish_public_id: 'SECRET-WHISH',
      internal_id: 991,
    },
    items: [{
      product_name: '<b>Rose Bag</b>', sku: 'SKU<script>',
      options: [{ name: '<Color>', value: 'Rose & Gold' }], quantity: 2,
      unit_price_cents: 5000, sale_price_cents: 4000, line_total_cents: 8000,
    }],
    adminNotificationEmail: 'private-admin@example.com',
    revenue: 999,
  }
  const customer = renderOrderEmail({ messageType: EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT, snapshot, appOrigin: 'https://shop.example' })
  const admin = renderOrderEmail({ messageType: EMAIL_MESSAGE.ADMIN_NEW_ORDER, snapshot, appOrigin: 'https://shop.example' })
  assert.match(customer.html, /Thank you for your order/)
  assert.match(customer.html, /Follow your order/)
  assert.match(customer.html, /background:#151416/)
  assert.match(customer.html, /border-radius:18px/)
  assert.match(customer.html, /color:#e8a6d3/)
  assert.match(customer.html, /href="https:\/\/shop\.example\/track-order"/)
  assert.match(admin.html, /New order received/)
  assert.match(admin.html, /Customer &amp; contact/)
  assert.match(admin.html, /href="https:\/\/shop\.example\/admin\/orders"/)
  for (const value of [customer.text, customer.html]) {
    for (const expected of ['SF-ABC234', 'Rose Bag', 'Color', 'Rose', 'Qty 2', '$40.00 each', '$80.00', 'Free', 'Inside Beirut', 'Cash on delivery']) assert.match(value, new RegExp(expected.replace('$', '\\$'), 'i'))
    // T-C11: nothing the customer typed (name, email, phone, area, address, building, notes) reaches a customer email.
    assert.doesNotMatch(value, /Maya|maya@|96170|Hamra|Main|Street|Building 2|Call|first|script|onerror/i)
    assert.match(value, /pending confirmation/i)
    assert.match(value, /https:\/\/shop\.example\/track-order/)
    assert.doesNotMatch(value, /private-admin|SECRET-WHISH|revenue|991/)
    // The internal sequential Order number is private: #007, "Order 7" and a bare 7 never reach the customer.
    for (const internal of ['#007', '#7', 'Order 7', 'Order 007']) assert.ok(!value.includes(internal), internal)
    assert.doesNotMatch(value, /Order\s*#/, 'no internal Order number heading reaches the customer')
  }
  assert.doesNotMatch(customer.html, /<script>|<img|<b>/)
  assert.match(customer.html, /&lt;b&gt;Rose Bag/, 'store text is still escaped')
  for (const value of [admin.text, admin.html]) {
    for (const expected of ['#007', 'SF-ABC234', 'maya@gmail.com', '+96170123456', 'SKU', 'Rose Bag', 'Qty 2', '$80.00', 'Cash on delivery']) assert.ok(value.includes(expected), expected)
    assert.match(value, /pending confirmation/i)
    assert.match(value, /https:\/\/shop\.example\/admin\/orders/)
    assert.doesNotMatch(value, /SECRET-WHISH|revenue|991/)
  }
  assert.doesNotMatch(admin.html, /<script>|<img|<b>/)
})

test('checkout snapshots the canonical item image URL and both HTML templates render it without a live media read', async () => {
  const { order } = await place({ productOptions: { withImage: true } })
  let snapshot = await findOrderEmailSnapshot(pool, order.id)
  assert.equal(snapshot.items[0].image_url, '/media/email-snapshot-1.png')

  await pool.query("UPDATE media_files SET storage_key='changed-after-checkout.png'")
  snapshot = await findOrderEmailSnapshot(pool, order.id)
  assert.equal(snapshot.items[0].image_url, '/media/email-snapshot-1.png')
  for (const messageType of Object.values(EMAIL_MESSAGE)) {
    const rendered = renderOrderEmail({ messageType, snapshot, appOrigin: 'https://shop.example' })
    assert.match(rendered.html, /<img src="\/media\/email-snapshot-1\.png"/)
    assert.match(rendered.html, /width="64" height="64"/)
    assert.match(rendered.html, /border-radius:12px/)
    assert.doesNotMatch(rendered.text, /email-snapshot|\.png/)
  }

  const historical = { ...snapshot, items: snapshot.items.map((item) => ({ ...item, image_url: null })) }
  for (const messageType of Object.values(EMAIL_MESSAGE)) {
    assert.doesNotMatch(renderOrderEmail({ messageType, snapshot: historical, appOrigin: 'https://shop.example' }).html, /<img/)
  }
})

test('transient delivery failure retries with the same key and cannot alter the committed Order', async () => {
  const { order, item } = await place({ adminEmail: null })
  const keys = []
  let attempt = 0
  const transport = { async send(message) {
    keys.push(message.idempotencyKey)
    attempt += 1
    if (attempt === 1) throw new EmailTransportError('provider_timeout')
    return { providerMessageId: ' provider-123 ' }
  } }
  const dispatcher = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 1, sent: 0, retrying: 1, failed: 0 })
  let row = (await outbox())[0]
  assert.equal(row.status, 'pending')
  assert.equal(row.attempt_count, 1)
  assert.equal(row.last_error_code, 'provider_timeout')
  assert.equal(row.last_error_retryable, true)
  assert.ok(row.next_attempt_at > row.created_at)
  await pool.query('UPDATE email_outbox SET next_attempt_at=clock_timestamp() WHERE id=$1', [row.id])
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 1, sent: 1, retrying: 0, failed: 0 })
  row = (await outbox())[0]
  assert.equal(row.status, 'sent')
  assert.equal(row.provider_message_id, 'provider-123')
  assert.deepEqual(keys, [row.idempotency_key, row.idempotency_key])
  const persisted = await one('SELECT status,payment_status FROM orders WHERE id=$1', [order.id])
  assert.deepEqual(persisted, { status: 'pending_confirmation', payment_status: 'unpaid' })
  const stock = await one('SELECT stock,reserved FROM product_variants JOIN variant_stock ON variant_stock.variant_id=product_variants.id WHERE product_variants.id=$1', [item.variantId])
  assert.deepEqual([stock.stock, stock.reserved], [20, '1'])
})

test('permanent failures and the bounded transient retry limit become terminal', async () => {
  await place({ adminEmail: null })
  let dispatcher = createEmailDispatcher({
    db: pool,
    transport: { async send() { throw new EmailTransportError('recipient_rejected', { retryable: false }) } },
    appOrigin: config.appOrigin,
    logger: silent,
  })
  await dispatcher.runOnce()
  let row = (await outbox())[0]
  assert.deepEqual([row.status, row.attempt_count, row.last_error_code, row.last_error_retryable], ['failed', 1, 'recipient_rejected', false])
  assert.equal((await dispatcher.runOnce()).claimed, 0)

  await resetTestDatabase(pool)
  await place({ adminEmail: null })
  dispatcher = createEmailDispatcher({
    db: pool,
    transport: { async send() { throw new EmailTransportError('provider_busy') } },
    appOrigin: config.appOrigin,
    logger: silent,
    maxAttempts: 2,
  })
  await dispatcher.runOnce()
  await pool.query('UPDATE email_outbox SET next_attempt_at=clock_timestamp()')
  await dispatcher.runOnce()
  row = (await outbox())[0]
  assert.deepEqual([row.status, row.attempt_count, row.last_error_code], ['failed', 2, 'provider_busy'])
})

test('PostgreSQL claims prevent concurrent delivery and expired leases recover after restart', async () => {
  await place({ adminEmail: null })
  let sends = 0
  const transport = { async send() { sends += 1; return { providerMessageId: `message-${sends}` } } }
  const first = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  const second = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  await Promise.all([first.runOnce(), second.runOnce()])
  assert.equal(sends, 1)
  assert.equal((await outbox())[0].status, 'sent')

  await resetTestDatabase(pool)
  await place({ adminEmail: null })
  await pool.query(
    "UPDATE email_outbox SET status='processing',attempt_count=1,claim_token=$1,lease_expires_at=clock_timestamp()-interval '1 second'",
    [randomUUID()],
  )
  const restarted = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  assert.equal((await restarted.runOnce()).sent, 1)
  const recovered = (await outbox())[0]
  assert.deepEqual([recovered.status, recovered.attempt_count], ['sent', 2])
})

test('initial emails are not duplicated by Order transitions and worker lifecycle shuts down', async () => {
  const { service, order } = await place()
  const admin = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('mail_admin','mail-admin@example.com','Mail Admin','unused') RETURNING id")).id
  await service.transition(String(order.id), 'confirm', admin)
  await assert.rejects(service.markWhishPaid(String(order.id), { publicId: 'WH-MAIL-1' }, admin), (error) => error.code === 'whish_disabled')
  await service.dispatch(String(order.id), admin)
  await service.deliveryFailed(String(order.id), admin)
  assert.equal((await outbox()).length, 2)

  const dispatcher = createEmailDispatcher({
    db: pool,
    transport: { async send() { return { providerMessageId: randomUUID() } } },
    appOrigin: config.appOrigin,
    logger: silent,
  })
  dispatcher.start()
  await dispatcher.stop()
})

test('delivery starts only after Checkout commits, outside its transaction and locks, and never delays the response', async () => {
  const observer = createPool(config, silent)
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const seen = []
  const transport = { async send(message) {
    const reference = /SF-[A-Z0-9]{6}/.exec(message.text)[0]
    const committed = (await observer.query('SELECT count(*)::int AS count FROM orders WHERE tracking_id=$1', [reference])).rows[0].count
    // NOWAIT fails at once if Checkout still held any variant row lock.
    await observer.query('SELECT id FROM product_variants FOR UPDATE NOWAIT')
    seen.push(committed)
    await gate
    return { providerMessageId: 'after-commit' }
  } }
  const dispatcher = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  try {
    dispatcher.start()
    await dispatcher.runOnce()
    const { confirmation } = await place({ adminEmail: null, onEmailsEnqueued: () => dispatcher.wake() })
    assert.equal(confirmation.status, 'pending_confirmation', 'Checkout answered while the send is still blocked')
    for (let tries = 0; tries < 100 && seen.length === 0; tries += 1) await sleep(20)
    assert.deepEqual(seen, [1])
    assert.equal((await outbox())[0].status, 'processing')
    release()
    await dispatcher.stop()
    assert.equal((await outbox())[0].status, 'sent')
  } finally {
    release()
    await dispatcher.stop()
    await observer.end()
  }
})

test('sync, async, retryable, permanent and timed-out transport failures never alter the committed Order', async () => {
  const modes = {
    syncThrow: { transport: { send() { throw new Error('sync failure') } }, status: 'pending', code: 'transport_error' },
    asyncReject: { transport: { async send() { throw new Error('async failure') } }, status: 'pending', code: 'transport_error' },
    retryable: { transport: { async send() { throw new EmailTransportError('provider_busy') } }, status: 'pending', code: 'provider_busy' },
    permanent: { transport: { async send() { throw new EmailTransportError('recipient_rejected', { retryable: false }) } }, status: 'failed', code: 'recipient_rejected' },
    timeout: { transport: { send: () => new Promise(() => {}) }, status: 'pending', code: 'transport_timeout' },
  }
  for (const [mode, { transport, status, code }] of Object.entries(modes)) {
    await resetTestDatabase(pool)
    const { order, item } = await place()
    const before = await business(order.id, item.variantId)
    const dispatcher = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent, sendTimeoutMs: 50 })
    assert.equal((await dispatcher.runOnce()).claimed, 2, mode)
    assert.deepEqual(await business(order.id, item.variantId), before, mode)
    const rows = await outbox()
    assert.ok(rows.every((row) => row.status === status && row.last_error_code === code && row.attempt_count === 1 && row.claim_token === null), mode)
  }
})

test('retry schedule is exact, stops at five attempts, caps at six hours and is not exceeded by lease reclaims', async () => {
  await place({ adminEmail: null })
  let sends = 0
  const keys = new Set()
  const transport = { async send(message) { sends += 1; keys.add(message.idempotencyKey); throw new EmailTransportError('provider_busy') } }
  const dispatcher = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  const delays = []
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    await dispatcher.runOnce()
    const row = await one('SELECT status,attempt_count,EXTRACT(EPOCH FROM next_attempt_at-last_error_at)::float AS delay FROM email_outbox')
    assert.equal(row.attempt_count, attempt)
    if (attempt < 5) {
      assert.equal(row.status, 'pending')
      delays.push(Math.round(row.delay))
      await pool.query('UPDATE email_outbox SET next_attempt_at=clock_timestamp()')
    } else assert.equal(row.status, 'failed')
  }
  assert.deepEqual(delays, [60, 120, 240, 480])
  for (let wake = 0; wake < 3; wake += 1) assert.equal((await dispatcher.runOnce()).claimed, 0)
  assert.equal(sends, 5)
  assert.deepEqual([...keys], [(await one('SELECT idempotency_key FROM email_outbox')).idempotency_key])

  await pool.query("UPDATE email_outbox SET status='pending',attempt_count=9,next_attempt_at=clock_timestamp()")
  await createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent, maxAttempts: 20 }).runOnce()
  assert.equal(Math.round((await one('SELECT EXTRACT(EPOCH FROM next_attempt_at-last_error_at)::float AS delay FROM email_outbox')).delay), 6 * 60 * 60)

  // A worker that died on its last allowed attempt: the reclaim must fail terminally without another send.
  sends = 0
  await pool.query("UPDATE email_outbox SET status='processing',attempt_count=5,claim_token=$1,lease_expires_at=clock_timestamp()-interval '1 second'", [randomUUID()])
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 1, sent: 0, retrying: 0, failed: 1 })
  assert.equal(sends, 0)
  const exhausted = (await outbox())[0]
  assert.deepEqual([exhausted.status, exhausted.attempt_count, exhausted.last_error_code], ['failed', 6, 'attempts_exhausted'])
})

test('only the current claim token can complete, fail or renew a message, and leases gate reclaims', async () => {
  await place({ adminEmail: null })
  const owner = randomUUID()
  const [claimed] = await claimDueEmails(pool, { limit: 5, leaseSeconds: 60, claimToken: owner })
  assert.equal((await claimDueEmails(pool, { limit: 5, leaseSeconds: 60, claimToken: randomUUID() })).length, 0, 'an unexpired lease cannot be reclaimed')
  const stale = randomUUID()
  assert.equal(await markEmailSent(pool, { id: claimed.id, claimToken: stale, providerMessageId: 'forged' }), 0)
  assert.equal(await markEmailFailed(pool, { id: claimed.id, claimToken: stale, errorCode: 'forged', retryable: false, terminal: true, retryDelaySeconds: 1 }), 0)
  assert.equal(await markEmailFailed(pool, { id: claimed.id, claimToken: stale, errorCode: 'forged', retryable: true, terminal: false, retryDelaySeconds: 99999 }), 0)
  assert.equal(await renewEmailLease(pool, { id: claimed.id, claimToken: stale, leaseSeconds: 3600 }), 0)
  let row = (await outbox())[0]
  assert.deepEqual([row.status, row.claim_token, row.provider_message_id, row.last_error_code], ['processing', owner, null, null])

  await pool.query("UPDATE email_outbox SET lease_expires_at=clock_timestamp()-interval '1 second'")
  const successor = randomUUID()
  const [reclaimed] = await claimDueEmails(pool, { limit: 5, leaseSeconds: 60, claimToken: successor })
  assert.equal(reclaimed.attempt_count, 2)
  assert.equal(await markEmailSent(pool, { id: claimed.id, claimToken: owner, providerMessageId: 'late-owner' }), 0, 'the expired owner cannot complete')
  assert.equal(await markEmailSent(pool, { id: claimed.id, claimToken: successor, providerMessageId: 'successor' }), 1)
  assert.equal(await markEmailFailed(pool, { id: claimed.id, claimToken: successor, errorCode: 'late', retryable: true, terminal: false, retryDelaySeconds: 1 }), 0, 'sent is terminal')
  row = (await outbox())[0]
  assert.deepEqual([row.status, row.provider_message_id, row.claim_token], ['sent', 'successor', null])
})

test('an active sender renews its lease so another process cannot reclaim it mid-send', async () => {
  await place({ adminEmail: null })
  const other = createPool(config, silent)
  let sends = 0
  const slow = { async send() { sends += 1; await sleep(3_500); return { providerMessageId: 'slow' } } }
  const first = createEmailDispatcher({ db: pool, transport: slow, appOrigin: config.appOrigin, logger: silent, leaseSeconds: 2 })
  const second = createEmailDispatcher({ db: other, transport: slow, appOrigin: config.appOrigin, logger: silent, leaseSeconds: 2 })
  try {
    const sending = first.runOnce()
    let reclaimed = 0
    for (const end = Date.now() + 3_200; Date.now() < end;) { reclaimed += (await second.runOnce()).claimed; await sleep(200) }
    assert.deepEqual(await sending, { claimed: 1, sent: 1, retrying: 0, failed: 0 })
    assert.equal(reclaimed, 0)
    assert.equal(sends, 1)
  } finally { await other.end() }
})

test('several dispatcher processes polling together deliver each logical message exactly once to one recipient', async () => {
  const orders = []
  for (let count = 0; count < 4; count += 1) orders.push((await place()).order)
  const pools = Array.from({ length: 3 }, () => createPool(config, silent))
  const sent = []
  const transport = { async send(message) { sent.push(message); await sleep(Math.random() * 20); return { providerMessageId: randomUUID() } } }
  try {
    const workers = pools.map((db) => createEmailDispatcher({ db, transport, appOrigin: config.appOrigin, logger: silent, batchSize: 3 }))
    for (let round = 0; round < 4; round += 1) await Promise.all(workers.flatMap((worker) => [worker.runOnce(), worker.runOnce()]))
  } finally { await Promise.all(pools.map((db) => db.end())) }
  assert.equal(sent.length, 8)
  assert.equal(new Set(sent.map(({ idempotencyKey }) => idempotencyKey)).size, 8)
  const rows = await outbox()
  assert.ok(rows.every(({ status }) => status === 'sent'))
  const byKey = new Map(rows.map((row) => [row.idempotency_key, row]))
  for (const message of sent) {
    assert.equal(typeof message.to, 'string')
    assert.doesNotMatch(message.to, /[,;\s]/)
    for (const field of ['cc', 'bcc', 'replyTo']) assert.equal(message[field], undefined)
    assert.equal(message.to, byKey.get(message.idempotencyKey).message_type === 'admin_new_order' ? 'admin-old@example.com' : 'maya@gmail.com')
  }
  assert.ok(orders.every((order) => sent.filter(({ idempotencyKey }) => String(byKey.get(idempotencyKey).order_id) === String(order.id)).length === 2))
})

test('a new dispatcher instance finds pending rows after a restart, and sent rows are never sent again', async () => {
  await place({ adminEmail: null })
  let sends = 0
  const transport = { async send() { sends += 1; return { providerMessageId: 'restart' } } }
  const stopped = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  await stopped.stop()
  assert.equal((await outbox())[0].status, 'pending', 'a stopped instance left the row untouched')
  const restarted = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  assert.equal((await restarted.runOnce()).sent, 1)
  for (let wake = 0; wake < 3; wake += 1) {
    assert.equal((await restarted.runOnce()).claimed, 0)
    assert.equal((await createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent }).runOnce()).claimed, 0)
  }
  assert.equal(sends, 1)
})

test('a hung transport times out, and shutdown waits for an in-flight send then stops claiming', async () => {
  await place({ adminEmail: null })
  const hung = createEmailDispatcher({ db: pool, transport: { send: () => new Promise(() => {}) }, appOrigin: config.appOrigin, logger: silent, sendTimeoutMs: 50 })
  assert.deepEqual(await hung.runOnce(), { claimed: 1, sent: 0, retrying: 1, failed: 0 })
  let row = (await outbox())[0]
  assert.deepEqual([row.status, row.last_error_code, row.claim_token], ['pending', 'transport_timeout', null])
  await pool.query('UPDATE email_outbox SET next_attempt_at=clock_timestamp()')

  let entered, release
  const started = new Promise((resolve) => { entered = resolve })
  const gate = new Promise((resolve) => { release = resolve })
  const dispatcher = createEmailDispatcher({
    db: pool,
    transport: { async send() { entered(); await gate; return { providerMessageId: 'in-flight' } } },
    appOrigin: config.appOrigin,
    logger: silent,
  })
  dispatcher.start()
  await started
  row = (await outbox())[0]
  assert.equal(row.status, 'processing')
  assert.ok(row.claim_token && row.lease_expires_at)
  let stopped = false
  const stopping = dispatcher.stop().then(() => { stopped = true })
  await sleep(50)
  assert.equal(stopped, false, 'shutdown waits for the in-flight send')
  release()
  await stopping
  row = (await outbox())[0]
  assert.deepEqual([row.status, row.attempt_count], ['sent', 2])

  await place({ adminEmail: null })
  dispatcher.wake()
  await sleep(100)
  assert.equal((await outbox())[1].status, 'pending', 'a stopped dispatcher claims nothing')
})

test('rows with an unknown message type or template version fail terminally without a send', async () => {
  await place()
  const client = await pool.connect()
  let sends = 0
  try {
    await client.query('BEGIN')
    // Simulate corruption the schema forbids; everything rolls back below.
    await client.query('ALTER TABLE email_outbox DISABLE TRIGGER email_outbox_protect_identity')
    await client.query('ALTER TABLE email_outbox DROP CONSTRAINT email_outbox_template_check, DROP CONSTRAINT email_outbox_message_type_check')
    await client.query("UPDATE email_outbox SET template_version='customer-order-ack:v9' WHERE message_type='customer_order_acknowledgment'")
    await client.query("UPDATE email_outbox SET message_type='mystery_type' WHERE message_type='admin_new_order'")
    const dispatcher = createEmailDispatcher({ db: client, transport: { async send() { sends += 1; return {} } }, appOrigin: config.appOrigin, logger: silent })
    assert.deepEqual(await dispatcher.runOnce(), { claimed: 2, sent: 0, retrying: 0, failed: 2 })
    const rows = (await client.query('SELECT status,last_error_code,last_error_retryable FROM email_outbox ORDER BY id')).rows
    assert.deepEqual(rows, Array(2).fill({ status: 'failed', last_error_code: 'unsupported_template', last_error_retryable: false }))
    assert.equal(sends, 0)
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
  assert.equal((await outbox()).length, 2)
})

test('transport errors persist only safe codes, and logs carry no recipient, body or secrets', async () => {
  const throwers = [
    () => { throw new Error('SMTP 550 secret-api-key=sk_live_123 for maya@gmail.com') },
    () => { throw { response: { body: 'secret-token', headers: { authorization: 'Bearer secret' } } } },
    () => { throw new EmailTransportError('SMTP 550 <secret>') },
    () => Promise.reject(Object.assign(new Error('secret'), { code: 'ECONNRESET secret' })),
  ]
  for (const send of throwers) {
    await resetTestDatabase(pool)
    await place({ adminEmail: null })
    const logs = []
    const logger = { warn: (...args) => logs.push(args), error: (...args) => logs.push(args), info: (...args) => logs.push(args) }
    await createEmailDispatcher({ db: pool, transport: { send }, appOrigin: config.appOrigin, logger }).runOnce()
    const row = (await outbox())[0]
    assert.equal(row.last_error_code, 'transport_error')
    // "SMTP 550", not a bare 550: a timestamp such as 22.550Z must not fail the check.
    assert.doesNotMatch(JSON.stringify(row), /secret|sk_live|SMTP 550|Bearer|ECONNRESET/i)
    assert.ok(logs.length > 0)
    assert.doesNotMatch(JSON.stringify(logs), /secret|sk_live|maya@example|Main Street|Hamra|Snapshot Bag/i)
  }
})

test('each logical email goes to its snapshotted recipient and renders the immutable Order snapshot truthfully', async () => {
  await place()
  await pool.query("UPDATE products SET name='Renamed Bag',sku='NEW-SKU-1',base_price_cents=9999,base_sale_price_cents=NULL")
  await pool.query("UPDATE store_settings SET delivery_fee_inside_cents=0,order_notification_email='admin-new@example.com'")
  const sent = []
  await createEmailDispatcher({ db: pool, transport: { async send(message) { sent.push(message); return {} } }, appOrigin: 'https://shop.example', logger: silent }).runOnce()
  const customer = sent.find((message) => message.to === 'maya@gmail.com')
  const admin = sent.find((message) => message.to === 'admin-old@example.com')
  assert.equal(sent.length, 2)
  for (const message of [customer, admin]) {
    const body = `${message.text}\n${message.html}`
    assert.match(body, /Snapshot Bag 1/)
    assert.match(body, /\$40\.00 each/)
    assert.match(message.text, /Delivery: \$5\.00/)
    assert.match(message.text, /Total: \$45\.00/)
    assert.doesNotMatch(body, /Renamed Bag|NEW-SKU|\$99\.99|Delivery: Free|admin-new/)
    assert.match(body, /pending confirmation/i)
    assert.match(body, /Cash on delivery/)
    assert.doesNotMatch(body, /\b(confirmed|paid|shipped|delivered|whish)\b/i)
    assert.doesNotMatch(message.subject, /[\r\n]/)
    assert.doesNotMatch(body, /claim|lease|provider|outbox:/i)
  }
  assert.match(admin.text, /SKU: BAG-1/)
  assert.match(customer.subject, /^Special Finds order SF-[A-HJ-NP-Z2-9]{6} received$/)
  assert.match(admin.subject, /^New Special Finds order #\d{3,}$/)
  assert.match(customer.text, /https:\/\/shop\.example\/track-order using/)
  assert.doesNotMatch(customer.html, /track-order[?#]/)
  assert.doesNotMatch(`${customer.text}${customer.html}`, /admin-old|\/admin|70 ?123 ?456|\+961/)
})

test('concurrent identical Checkout replays create one Order and one email per recipient', async () => {
  await pool.query("UPDATE store_settings SET delivery_fee_inside_cents=500,order_notification_email='admin-old@example.com'")
  const values = checkoutValues(await product())
  const service = createOrderService({ db: pool, ...WITHOUT_ORDER_LIMITS })
  const results = await Promise.all(Array.from({ length: 5 }, () => service.checkout(values)))
  assert.equal(new Set(results.map(({ reference }) => reference)).size, 1)
  assert.equal((await one('SELECT count(*)::int AS count FROM orders')).count, 1)
  assert.deepEqual((await outbox()).map(({ message_type }) => message_type), [EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT, EMAIL_MESSAGE.ADMIN_NEW_ORDER])
})

test('templates neutralise hostile markup, entities, control characters and unusual whitespace', () => {
  const hostile = `"><script>alert(1)</script> &amp; ' onmouseover="x" ${String.fromCharCode(0x2028, 7)}\r\nBcc: evil@example.com`
  const snapshot = {
    order: {
      number: 12, tracking_id: 'SF-ABC234', customer_name: hostile, customer_email: 'maya@gmail.com', customer_phone: '+96170123456',
      delivery_zone: 'inside_beirut', delivery_area: hostile, delivery_address: hostile, delivery_building: '', delivery_notes: hostile,
      subtotal_cents: 4000, delivery_fee_cents: 0, total_cents: 4000,
    },
    items: [{ product_name: hostile, sku: hostile, options: [{ name: hostile, value: hostile }], quantity: 1, unit_price_cents: 4000, sale_price_cents: null, line_total_cents: 4000 }],
  }
  const controls = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(9)}${String.fromCharCode(11)}-${String.fromCharCode(31)}${String.fromCharCode(0x2028)}]`)
  for (const messageType of Object.values(EMAIL_MESSAGE)) {
    const { subject, text, html } = renderOrderEmail({ messageType, snapshot, appOrigin: 'https://shop.example' })
    assert.doesNotMatch(subject, /[\r\n]|script|evil/)
    assert.doesNotMatch(html, /<script|onmouseover="x"|">&lt;script/)
    assert.doesNotMatch(html, controls)
    assert.match(html, /&lt;script&gt;/)
    assert.match(html, /&amp;amp;/, 'entity text is shown literally, not decoded')
    assert.match(html, /&quot;&gt;/)
    assert.doesNotMatch(text, controls)
    assert.doesNotMatch(text, /\nBcc:/, 'injected line breaks never start a new line')
    assert.match(text, /Delivery: Free/)
    assert.match(text, /Total: \$40\.00/)
  }
})

test('an idle dispatcher never polls PostgreSQL, and a retry runs on its own timer once due', async () => {
  let queries = 0
  const counted = { query: (...args) => { queries += 1; return pool.query(...args) } }
  const sent = []
  const dispatcher = createEmailDispatcher({
    db: counted,
    transport: { async send(message) { sent.push(message.idempotencyKey); return { providerMessageId: 'scheduled' } } },
    appOrigin: config.appOrigin,
    logger: silent,
  })
  try {
    dispatcher.start()
    await sleep(200)
    const idle = queries
    await sleep(600)
    assert.equal(queries, idle, 'with nothing pending, no query runs until a wake')
    await place({ adminEmail: null })
    await pool.query("UPDATE email_outbox SET next_attempt_at=clock_timestamp()+interval '300 milliseconds'")
    dispatcher.wake()
    for (let tries = 0; tries < 100 && sent.length === 0; tries += 1) await sleep(20)
    assert.equal(sent.length, 1, 'the not-yet-due row was sent when its time came, without another wake')
  } finally {
    await dispatcher.stop()
  }
})

// --- Order cancellation email

test('cancelling commits one customer email to the snapshot address, with a post-commit wake; repeats and confirms add none', async () => {
  let wakes = 0
  const { service, order } = await place({ adminEmail: null, onEmailsEnqueued: () => { wakes += 1 } })
  wakes = 0
  const admin = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('cancel_admin','cancel-admin@example.com','Cancel Admin','unused') RETURNING id")).id
  await service.transition(String(order.id), 'cancel', admin)
  assert.equal(wakes, 1, 'one post-commit wake')
  let rows = (await outbox()).filter((row) => row.message_type === EMAIL_MESSAGE.CUSTOMER_CANCELLATION)
  assert.equal(rows.length, 1)
  assert.deepEqual(
    [rows[0].recipient_email, rows[0].order_reference, rows[0].template_version, rows[0].status],
    ['maya@gmail.com', order.tracking_id, 'customer-order-cancelled:v2', 'pending'],
  )
  assert.match(rows[0].idempotency_key, /^outbox:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  // Cancelling again is refused before anything is written, so nothing is queued or woken twice.
  await assert.rejects(service.transition(String(order.id), 'cancel', admin), (error) => error.status === 409)
  await assert.rejects(service.transition(String(order.id), 'confirm', admin), (error) => error.status === 409)
  assert.equal(wakes, 1)
  rows = (await outbox()).filter((row) => row.message_type === EMAIL_MESSAGE.CUSTOMER_CANCELLATION)
  assert.equal(rows.length, 1)
  // Confirming another Order queues no cancellation email.
  const second = await place({ adminEmail: null })
  await second.service.transition(String(second.order.id), 'confirm', admin)
  const forSecond = (await outbox()).filter((row) => String(row.order_id) === String(second.order.id) && row.message_type === EMAIL_MESSAGE.CUSTOMER_CANCELLATION)
  assert.equal(forSecond.length, 0)
})

test('concurrent cancellations commit exactly one cancellation and one email', async () => {
  const { service, order } = await place({ adminEmail: null })
  const admin = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('race_admin','race-admin@example.com','Race Admin','unused') RETURNING id")).id
  const results = await Promise.allSettled([1, 2, 3].map(() => service.transition(String(order.id), 'cancel', admin)))
  assert.deepEqual(results.map((result) => result.status).sort(), ['fulfilled', 'rejected', 'rejected'])
  assert.equal((await outbox()).filter((row) => row.message_type === EMAIL_MESSAGE.CUSTOMER_CANCELLATION).length, 1)
  assert.equal((await one("SELECT count(*)::int AS count FROM order_status_history WHERE order_id=$1 AND to_status='cancelled'", [order.id])).count, 1)
})

test('a failed cancellation email insert rolls the whole cancellation back', async () => {
  const { order, item } = await place({ adminEmail: null })
  const before = await business(order.id, item.variantId)
  const wrap = (target, failing) => new Proxy(target, { get(inner, name) {
    if (name === 'query') return (sql, ...rest) => (typeof sql === 'string' && failing && sql.includes('INSERT INTO email_outbox') ? Promise.reject(new Error('outbox write failed')) : inner.query(sql, ...rest))
    if (name === 'connect') return async () => wrap(await inner.connect(), true)
    const value = inner[name]
    return typeof value === 'function' ? value.bind(inner) : value
  } })
  const admin = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('fail_admin','fail-admin@example.com','Fail Admin','unused') RETURNING id")).id
  await assert.rejects(createOrderService({ db: wrap(pool, false), baseUrl: '/media', ...WITHOUT_ORDER_LIMITS }).transition(String(order.id), 'cancel', admin))
  const after = await business(order.id, item.variantId)
  assert.equal(after.order.status, 'pending_confirmation')
  assert.deepEqual([after.stock, after.history], [before.stock, before.history], 'the reservation and history are untouched')
  assert.equal((await outbox()).filter((row) => row.message_type === EMAIL_MESSAGE.CUSTOMER_CANCELLATION).length, 0)
})

test('the dispatcher sends the cancellation once with its stable key, and a sent one never sends again', async () => {
  const { service, order } = await place({ adminEmail: null })
  const admin = (await one("INSERT INTO admins(username,email,name,password_hash) VALUES('send_admin','send-admin@example.com','Send Admin','unused') RETURNING id")).id
  const sent = []
  const transport = { async send(message) { sent.push(message); return { providerMessageId: `msg-${sent.length}` } } }
  const dispatcher = createEmailDispatcher({ db: pool, transport, appOrigin: config.appOrigin, logger: silent })
  await dispatcher.runOnce() // the acknowledgment
  await service.transition(String(order.id), 'cancel', admin)
  assert.deepEqual(await dispatcher.runOnce(), { claimed: 1, sent: 1, retrying: 0, failed: 0 })
  for (let wake = 0; wake < 3; wake += 1) assert.equal((await dispatcher.runOnce()).claimed, 0)
  const row = (await outbox()).find((entry) => entry.message_type === EMAIL_MESSAGE.CUSTOMER_CANCELLATION)
  const cancellation = sent.find((message) => message.idempotencyKey === row.idempotency_key)
  assert.equal(cancellation.to, 'maya@gmail.com')
  assert.match(cancellation.subject, /cancelled/i)
  assert.match(cancellation.html, /Your order has been cancelled/)
  const after = (await outbox()).find((entry) => entry.message_type === EMAIL_MESSAGE.CUSTOMER_CANCELLATION)
  assert.deepEqual([after.status, after.provider_message_id, after.attempt_count], ['sent', 'msg-2', 1])
})

test('the cancellation template is complete, escaped, on brand, in HTML and text, and promises no refund', () => {
  const snapshot = {
    order: {
      number: 12, tracking_id: 'SF-CXL234', status: 'cancelled', payment_status: 'unpaid', payment_method: 'cod',
      customer_name: '<script>alert(1)</script> Maya', customer_email: 'maya@gmail.com', customer_phone: '+96170123456',
      delivery_zone: 'inside_beirut', delivery_area: 'Hamra', delivery_address: 'Main Street', delivery_building: '',
      delivery_notes: '', subtotal_cents: 8000, delivery_fee_cents: 500, total_cents: 8500,
    },
    items: [{ product_name: '<b>Rose Bag</b>', sku: 'SKU-1', options: [{ name: 'Color', value: 'Rose & Gold' }], quantity: 2, unit_price_cents: 5000, sale_price_cents: 4000, line_total_cents: 8000, image_url: 'https://media.example/bag.png' }],
  }
  const email = renderOrderEmail({ messageType: EMAIL_MESSAGE.CUSTOMER_CANCELLATION, snapshot, appOrigin: 'https://shop.example' })
  assert.equal(email.subject, 'Special Finds order SF-CXL234 cancelled')
  assert.match(email.html, /Your order has been cancelled/)
  for (const style of [/background:#151416/, /border-radius:18px/, /color:#e8a6d3/]) assert.match(email.html, style, 'the existing dark and pink system')
  for (const value of [email.text, email.html]) {
    for (const expected of ['SF-CXL234', 'Cancelled', 'Rose Bag', 'Qty 2', '$80.00', '$5.00', '$85.00', 'Cash on delivery', 'No payment was taken, so nothing is due.']) assert.ok(value.includes(expected), expected)
    for (const internal of ['#012', '#12', 'Order 12', 'Order 012']) assert.ok(!value.includes(internal), internal)
    assert.doesNotMatch(value, /Order\s*#/, 'the internal Order number stays out of customer email')
    assert.match(value, /https:\/\/shop\.example\/track-order/)
    assert.doesNotMatch(value, /refund|reimburse|money back/i, 'no unsupported refund promise')
    assert.doesNotMatch(value, /SKU-1|\+96170123456/, 'no Admin-only detail')
    assert.doesNotMatch(value, /Maya|maya@|Hamra|Main Street|script/i, 'T-C11: nothing the customer typed')
  }
  assert.doesNotMatch(email.html, /<script>|<b>/)
  assert.match(email.html, /&lt;b&gt;Rose Bag/)
  assert.match(email.text, /^Hello,/)
  assert.doesNotMatch(email.text, /<(?:table|tr|td|p|h1|h2|a|br|img)/, 'the text part carries no template markup')
})
