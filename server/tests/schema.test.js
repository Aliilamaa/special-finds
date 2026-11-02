import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { expectPgError, resetTestDatabase } from './database.js'

const silent = { error() {} }
const TRACKING_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
let pool
let sequence = 0

function trackingId() {
  let number = sequence++
  let code = ''
  for (let index = 0; index < 6; index += 1) {
    code = TRACKING_CHARS[number % TRACKING_CHARS.length] + code
    number = Math.floor(number / TRACKING_CHARS.length)
  }
  return `SF-${code}`
}

async function createProduct(overrides = {}) {
  const current = sequence++
  const values = {
    status: 'draft',
    name: `Product ${current}`,
    slug: `product-${current}`,
    sku: `SKU-${current}`,
    basePriceCents: 1000,
    ...overrides,
  }
  const result = await pool.query(
    `INSERT INTO products (status, name, slug, sku, base_price_cents)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [values.status, values.name, values.slug, values.sku, values.basePriceCents],
  )
  return result.rows[0].id
}

async function createVariant(productId, overrides = {}) {
  const values = { combinationKey: '', sku: null, stock: null, ...overrides }
  const result = await pool.query(
    `INSERT INTO product_variants (product_id, combination_key, sku, stock, media_id, is_active)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [productId, values.combinationKey, values.sku, values.stock, values.mediaId ?? null, values.isActive ?? true],
  )
  return result.rows[0].id
}

async function createOrder(overrides = {}) {
  const values = {
    status: 'pending_confirmation',
    paymentStatus: 'unpaid',
    paymentMethod: 'cod',
    subtotalCents: 1000,
    deliveryFeeCents: 200,
    ...overrides,
  }
  const result = await pool.query(
    `INSERT INTO orders (
       tracking_id, checkout_key, status, payment_status, payment_method,
       customer_name, customer_email, customer_phone,
       delivery_zone, delivery_area, delivery_address,
       subtotal_cents, delivery_fee_cents, total_cents, placed_at
     ) VALUES (
       $1, $2, $3, $4, $5,
       'Test Customer', 'customer@example.test', '+96170123456',
       'inside_beirut', 'Beirut', 'Synthetic test address',
       $6, $7, $8, now()
     ) RETURNING id`,
    [
      trackingId(),
      randomUUID(),
      values.status,
      values.paymentStatus,
      values.paymentMethod,
      values.subtotalCents,
      values.deliveryFeeCents,
      values.totalCents ?? values.subtotalCents + values.deliveryFeeCents,
    ],
  )
  return result.rows[0].id
}

async function createOrderItem(orderId, productId, variantId, quantity = 1, line = 1) {
  return pool.query(
    `INSERT INTO order_items (
       order_id, line_number, product_id, variant_id, product_name, sku,
       options, quantity, unit_price_cents, sale_price_cents
     ) VALUES ($1, $2, $3, $4, 'Snapshot Product', 'SNAP-1', '[]', $5, 1000, 800)
     RETURNING id, line_total_cents`,
    [orderId, line, productId, variantId, quantity],
  )
}

before(async () => {
  const config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  const schema = await pool.query("SELECT to_regclass('products') AS products")
  assert.ok(schema.rows[0].products, 'Step 1 migrations must run before schema tests')
})

beforeEach(async () => {
  await resetTestDatabase(pool)
})

after(async () => {
  await pool?.end()
})

test('category names, cycles, and dependencies are protected', async () => {
  const parentA = (await pool.query("INSERT INTO categories (name, slug, position) VALUES ('Bags', 'bags', 1) RETURNING id")).rows[0].id
  await expectPgError(
    pool.query("INSERT INTO categories (name, slug, position) VALUES ('bags', 'bags-duplicate', 2)"),
    '23505',
  )
  const parentB = (await pool.query("INSERT INTO categories (name, slug, position) VALUES ('Shoes', 'shoes', 2) RETURNING id")).rows[0].id
  const child = (await pool.query("INSERT INTO categories (parent_id, name, slug, position) VALUES ($1, 'Small', 'small-a', 1) RETURNING id", [parentA])).rows[0].id
  await expectPgError(
    pool.query("INSERT INTO categories (parent_id, name, slug, position) VALUES ($1, 'small', 'small-duplicate', 2)", [parentA]),
    '23505',
  )
  await pool.query("INSERT INTO categories (parent_id, name, slug, position) VALUES ($1, 'Small', 'small-b', 1)", [parentB])
  const grandchild = (await pool.query("INSERT INTO categories (parent_id, name, slug, position) VALUES ($1, 'Mini', 'mini', 1) RETURNING id", [child])).rows[0].id
  await expectPgError(pool.query('UPDATE categories SET parent_id = id WHERE id = $1', [parentA]), '23514')
  await expectPgError(pool.query('UPDATE categories SET parent_id = $1 WHERE id = $2', [grandchild, parentA]), '23514')
  await expectPgError(pool.query('DELETE FROM categories WHERE id = $1', [parentA]), ['23001', '23503'])
})

test('concurrent Category reparenting cannot commit a cycle', async () => {
  const first = (await pool.query("INSERT INTO categories (name, slug, position) VALUES ('Concurrent A', 'concurrent-a', 1) RETURNING id")).rows[0].id
  const second = (await pool.query("INSERT INTO categories (name, slug, position) VALUES ('Concurrent B', 'concurrent-b', 2) RETURNING id")).rows[0].id
  const left = await pool.connect()
  const right = await pool.connect()
  try {
    await Promise.all([left.query('BEGIN'), right.query('BEGIN')])
    await Promise.all([
      left.query('UPDATE categories SET parent_id = $1 WHERE id = $2', [second, first]),
      right.query('UPDATE categories SET parent_id = $1 WHERE id = $2', [first, second]),
    ])
    const commits = await Promise.allSettled([left.query('COMMIT'), right.query('COMMIT')])
    assert.deepEqual(commits.map(({ status }) => status).sort(), ['fulfilled', 'rejected'])
    const rejected = commits.find(({ status }) => status === 'rejected')
    assert.equal(rejected.reason.code, '23514')
  } finally {
    await Promise.allSettled([left.query('ROLLBACK'), right.query('ROLLBACK')])
    left.release()
    right.release()
  }

  const rows = await pool.query('SELECT id, parent_id FROM categories WHERE id = ANY($1::bigint[])', [[first, second]])
  const parents = new Map(rows.rows.map((row) => [String(row.id), row.parent_id == null ? null : String(row.parent_id)]))
  assert.ok(!(parents.get(String(first)) === String(second) && parents.get(String(second)) === String(first)))
})

test('Product creation keys are nullable for legacy rows and unique with a paired payload hash', async () => {
  await pool.query("INSERT INTO products(status) VALUES('draft')")
  const key = randomUUID()
  const hash = 'a'.repeat(64)
  await pool.query("INSERT INTO products(status,creation_key,creation_payload_hash) VALUES('draft',$1,$2)", [key, hash])
  await expectPgError(pool.query("INSERT INTO products(status,creation_key,creation_payload_hash) VALUES('draft',$1,$2)", [key, hash]), '23505')
  await expectPgError(pool.query("INSERT INTO products(status,creation_key) VALUES('draft',$1)", [randomUUID()]), '23514')
  await expectPgError(pool.query("INSERT INTO products(status,creation_key,creation_payload_hash) VALUES('draft',$1,'invalid')", [randomUUID()]), '23514')
})

test('draft products may be incomplete while active products require only basic sellable fields', async () => {
  await pool.query('INSERT INTO products DEFAULT VALUES')
  await expectPgError(
    pool.query("INSERT INTO products (status, slug, sku, base_price_cents) VALUES ('active', 'missing-name', 'A-1', 1000)"),
    '23514',
  )
  // A configurable Product has no Product SKU (017); the service requires one for a simple Product.
  await pool.query("INSERT INTO products (status, name, slug, base_price_cents) VALUES ('active', 'No Product SKU', 'no-product-sku', 1000)")
  await expectPgError(
    pool.query("INSERT INTO products (status, name, slug, sku) VALUES ('active', 'Missing price', 'missing-price', 'A-3')"),
    '23514',
  )
  await pool.query(
    "INSERT INTO products (status, name, slug, sku, base_price_cents) VALUES ('active', 'No taxonomy', 'no-taxonomy', 'A-4', 1000)",
  )
})

test('SKU registry owns one case-insensitive namespace and cleans up on deletion', async () => {
  const first = await createProduct({ sku: 'ABC-100' })
  await expectPgError(createProduct({ sku: 'abc-100' }), '23505')

  const second = await createProduct({ sku: 'MASTER-2' })
  await expectPgError(createVariant(second, { combinationKey: '2', sku: 'AbC-100' }), '23505')
  await expectPgError(createVariant(second, { combinationKey: '', sku: 'DEFAULT-SKU' }), '23514')

  await createVariant(first, { combinationKey: 'red', sku: 'VAR-1' })
  await expectPgError(createVariant(second, { combinationKey: 'blue', sku: 'var-1' }), '23505')
  await createVariant(second, { combinationKey: 'green', sku: 'KEPT-1', isActive: false })
  await expectPgError(createProduct({ sku: 'kept-1' }), '23505')

  const deletable = await createProduct({ sku: 'REUSABLE-1' })
  await pool.query('DELETE FROM products WHERE id = $1', [deletable])
  await createProduct({ sku: 'reusable-1' })
})

test('media, option values, combinations, and stock cannot cross product boundaries', async () => {
  const first = await createProduct()
  const second = await createProduct()
  const mediaFile = (await pool.query("INSERT INTO media_files (storage_key, original_filename, content_type, byte_size) VALUES ('one', 'one.jpg', 'image/jpeg', 10) RETURNING id")).rows[0].id
  const productMedia = (await pool.query('INSERT INTO product_media (product_id, media_file_id, position) VALUES ($1, $2, 1) RETURNING id', [first, mediaFile])).rows[0].id
  await expectPgError(createVariant(second, { combinationKey: 'foreign-media', mediaId: productMedia }), '23503')

  const variant = await createVariant(first, { combinationKey: 'red', stock: null })
  await createVariant(first, { combinationKey: 'zero', stock: 0 })
  await expectPgError(createVariant(first, { combinationKey: 'negative', stock: -1 }), '23514')
  await expectPgError(createVariant(first, { combinationKey: 'red', stock: 1 }), '23505')

  const option = (await pool.query("INSERT INTO product_options (product_id, name, position) VALUES ($1, 'Color', 1) RETURNING id", [second])).rows[0].id
  const value = (await pool.query("INSERT INTO product_option_values (option_id, label, position) VALUES ($1, 'Rose', 1) RETURNING id", [option])).rows[0].id
  await expectPgError(
    pool.query('INSERT INTO variant_option_values (product_id, variant_id, option_id, option_value_id) VALUES ($1, $2, $3, $4)', [first, variant, option, value]),
    '23503',
  )
})

test('orders reject invalid state and preserve snapshot fields', async () => {
  await expectPgError(createOrder({ status: 'reserved' }), '23514')
  await expectPgError(createOrder({ paymentStatus: 'pending' }), '23514')
  await expectPgError(createOrder({ paymentMethod: 'cash-on-delivery' }), '23514')
  await expectPgError(createOrder({ totalCents: 9999 }), '23514')
  const order = await createOrder()
  await expectPgError(pool.query("UPDATE orders SET customer_name = 'Changed' WHERE id = $1", [order]), '55000')
  await pool.query("UPDATE orders SET status = 'confirmed' WHERE id = $1", [order])
})

test('order item snapshots are calculated and immutable; only a deleted Product nulls their live links', async () => {
  const product = await createProduct()
  const variant = await createVariant(product)
  const order = await createOrder()
  const inserted = await createOrderItem(order, product, variant, 3)
  assert.equal(inserted.rows[0].line_total_cents, 2400)
  await expectPgError(pool.query('UPDATE order_items SET quantity = 2 WHERE id = $1', [inserted.rows[0].id]), '55000')
  await expectPgError(pool.query("UPDATE order_items SET image_url = 'https://media.example/swap.png' WHERE id = $1", [inserted.rows[0].id]), '55000')
  await expectPgError(pool.query('DELETE FROM order_items WHERE id = $1', [inserted.rows[0].id]), '55000')
  // An ordered Variant cannot leave on its own while its Product stays.
  await expectPgError(pool.query('DELETE FROM product_variants WHERE id = $1', [variant]), '55000')
  const snapshot = 'SELECT order_id, line_number, product_name, sku, options, quantity, unit_price_cents, sale_price_cents, line_total_cents, image_url FROM order_items WHERE id = $1'
  const before = (await pool.query(snapshot, [inserted.rows[0].id])).rows
  await pool.query('DELETE FROM products WHERE id = $1', [product])
  assert.deepEqual((await pool.query(snapshot, [inserted.rows[0].id])).rows, before)
  assert.deepEqual((await pool.query('SELECT product_id, variant_id FROM order_items WHERE id = $1', [inserted.rows[0].id])).rows, [{ product_id: null, variant_id: null }])
  await expectPgError(pool.query('UPDATE order_items SET quantity = 2 WHERE id = $1', [inserted.rows[0].id]), '55000')
  await expectPgError(pool.query('DELETE FROM order_items WHERE id = $1', [inserted.rows[0].id]), '55000')
})

test('order status history permits only locked append-only transitions', async () => {
  const order = await createOrder()
  const initial = (await pool.query("INSERT INTO order_status_history (order_id, from_status, to_status) VALUES ($1, NULL, 'pending_confirmation') RETURNING id", [order])).rows[0].id
  await pool.query("INSERT INTO order_status_history (order_id, from_status, to_status) VALUES ($1, 'pending_confirmation', 'confirmed')", [order])
  await expectPgError(
    pool.query("INSERT INTO order_status_history (order_id, from_status, to_status) VALUES ($1, 'confirmed', 'cancelled')", [order]),
    '23514',
  )
  await expectPgError(
    pool.query("INSERT INTO order_status_history (order_id, from_status, to_status) VALUES ($1, 'pending_confirmation', 'confirmed')", [order]),
    '23505',
  )
  await expectPgError(pool.query('UPDATE order_status_history SET admin_id = NULL WHERE id = $1', [initial]), '55000')
  await expectPgError(pool.query('DELETE FROM order_status_history WHERE id = $1', [initial]), '55000')
})

test('payment ledger prevents duplicate recognition and invalid reversals', async () => {
  const order = await createOrder()
  const payment = (await pool.query("INSERT INTO payment_transactions (order_id, kind, method, amount_cents, occurred_at) VALUES ($1, 'payment', 'cod', 1200, now()) RETURNING id", [order])).rows[0].id
  await expectPgError(
    pool.query("INSERT INTO payment_transactions (order_id, kind, method, amount_cents, occurred_at) VALUES ($1, 'payment', 'cod', 1200, now())", [order]),
    '23505',
  )
  const reversal = (await pool.query("INSERT INTO payment_transactions (order_id, kind, method, amount_cents, reverses_id, occurred_at) VALUES ($1, 'reversal', 'cod', -1200, $2, now()) RETURNING id", [order, payment])).rows[0].id
  await expectPgError(
    pool.query("INSERT INTO payment_transactions (order_id, kind, method, amount_cents, reverses_id, occurred_at) VALUES ($1, 'reversal', 'cod', -1200, $2, now())", [order, payment]),
    '23505',
  )

  const whishOrder = await createOrder()
  const whishPayment = (await pool.query("INSERT INTO payment_transactions (order_id, kind, method, amount_cents, whish_public_id, occurred_at) VALUES ($1, 'payment', 'whish', 1200, 'WHISH-1', now()) RETURNING id", [whishOrder])).rows[0].id
  await expectPgError(
    pool.query("INSERT INTO payment_transactions (order_id, kind, method, amount_cents, reverses_id, occurred_at) VALUES ($1, 'reversal', 'cod', -1200, $2, now())", [whishOrder, whishPayment]),
    '23514',
  )
  const otherOrder = await createOrder()
  await expectPgError(
    pool.query("INSERT INTO payment_transactions (order_id, kind, method, amount_cents, whish_public_id, occurred_at) VALUES ($1, 'payment', 'whish', 1200, 'WHISH-1', now())", [otherOrder]),
    '23505',
  )
  await expectPgError(pool.query('UPDATE payment_transactions SET occurred_at = now() WHERE id = $1', [payment]), '55000')
  await expectPgError(pool.query('DELETE FROM payment_transactions WHERE id = $1', [reversal]), '55000')
})

test('variant_stock derives reservations only from pending and confirmed orders', async () => {
  const product = await createProduct()
  const variant = await createVariant(product, { stock: 10 })
  const pending = await createOrder({ status: 'pending_confirmation' })
  const confirmed = await createOrder({ status: 'confirmed' })
  const dispatched = await createOrder({ status: 'out_for_delivery' })
  await createOrderItem(pending, product, variant, 3)
  await createOrderItem(confirmed, product, variant, 2)
  await createOrderItem(dispatched, product, variant, 4)

  let stock = (await pool.query('SELECT on_hand, reserved, available FROM variant_stock WHERE variant_id = $1', [variant])).rows[0]
  assert.deepEqual({ onHand: Number(stock.on_hand), reserved: Number(stock.reserved), available: Number(stock.available) }, { onHand: 10, reserved: 5, available: 5 })

  await pool.query("UPDATE orders SET status = 'cancelled' WHERE id = $1", [pending])
  await pool.query("UPDATE orders SET status = 'out_for_delivery' WHERE id = $1", [confirmed])
  stock = (await pool.query('SELECT reserved, available FROM variant_stock WHERE variant_id = $1', [variant])).rows[0]
  assert.deepEqual({ reserved: Number(stock.reserved), available: Number(stock.available) }, { reserved: 0, available: 10 })
})

test('stock movements stay append-only and leave only with their deleted variant', async () => {
  const movement = async (variant, change) => (await pool.query(
    "INSERT INTO stock_movements (variant_id, quantity_change, stock_after, reason, source) VALUES ($1, $2, $2, 'correction', 'product_editor') RETURNING id",
    [variant, change],
  )).rows[0].id
  const movements = async (variant) => (await pool.query('SELECT count(*)::int AS count FROM stock_movements WHERE variant_id = $1', [variant])).rows[0].count
  const ordered = await createProduct()
  const orderedVariant = await createVariant(ordered, { stock: 2 })
  const kept = await movement(orderedVariant, 2)
  const removed = await createProduct()
  const removedVariant = await createVariant(removed, { stock: 3 })
  await movement(removedVariant, 3)

  await expectPgError(pool.query('DELETE FROM stock_movements WHERE id = $1', [kept]), '55000')
  await expectPgError(pool.query("UPDATE stock_movements SET note = 'Changed' WHERE id = $1", [kept]), '55000')

  await pool.query('DELETE FROM products WHERE id = $1', [removed])
  assert.equal(await movements(removedVariant), 0)
  assert.equal(await movements(orderedVariant), 1)

  const order = await createOrder()
  await createOrderItem(order, ordered, orderedVariant)
  await pool.query("INSERT INTO stock_movements (variant_id, quantity_change, stock_after, reason, source, order_id) VALUES ($1, -1, 1, 'order_dispatch', 'order', $2)", [orderedVariant, order])
  await expectPgError(pool.query('DELETE FROM product_variants WHERE id = $1', [orderedVariant]), '55000')
  assert.equal(await movements(orderedVariant), 2)
  await pool.query('DELETE FROM products WHERE id = $1', [ordered])
  assert.equal(await movements(orderedVariant), 0)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM order_items WHERE order_id = $1', [order])).rows[0].count, 1)
})

test('store settings are singleton and content versions are unique and immutable', async () => {
  await expectPgError(pool.query('INSERT INTO store_settings (id) VALUES (2)'), '23514')
  const version = (await pool.query("INSERT INTO content_versions (section, version, is_enabled, body, published_at) VALUES ('announcement_bar', 1, true, 'Test announcement', now()) RETURNING id")).rows[0].id
  await expectPgError(
    pool.query("INSERT INTO content_versions (section, version, is_enabled, body, published_at) VALUES ('announcement_bar', 1, false, 'Duplicate', now())"),
    '23505',
  )
  await expectPgError(pool.query("UPDATE content_versions SET body = 'Changed' WHERE id = $1", [version]), '55000')
  await expectPgError(pool.query('DELETE FROM content_versions WHERE id = $1', [version]), '55000')
})

test('email outbox constrains identity, message versions, uniqueness, Order retention and due lookup', async () => {
  const order = await createOrder()
  const insert = `INSERT INTO email_outbox(
    order_id,order_reference,message_type,recipient_email,template_version,idempotency_key
  ) VALUES($1,'SF-AAAAAA',$2,$3,$4,$5) RETURNING id`
  const message = (await pool.query(insert, [
    order,
    'customer_order_acknowledgment',
    'customer@example.test',
    'customer-order-ack:v1',
    `order:${order}:customer-order-ack:v1`,
  ])).rows[0].id
  await expectPgError(pool.query(insert, [
    order,
    'customer_order_acknowledgment',
    'customer@example.test',
    'customer-order-ack:v1',
    `order:${order}:customer-order-ack:v1`,
  ]), '23505')
  await expectPgError(pool.query(insert, [
    order,
    'customer_order_acknowledgment',
    'customer@example.test',
    'admin-new-order:v1',
    `order:${order}:wrong-template:v1`,
  ]), '23514')
  await expectPgError(pool.query('UPDATE email_outbox SET recipient_email=$2 WHERE id=$1', [message, 'changed@example.test']), '55000')
  await expectPgError(pool.query('DELETE FROM orders WHERE id=$1', [order]), ['23001', '23503'])
  await pool.query("UPDATE email_outbox SET status='processing',attempt_count=1,claim_token=$2,lease_expires_at=now()+interval '1 minute' WHERE id=$1", [message, randomUUID()])
  await pool.query("UPDATE email_outbox SET status='sent',sent_at=now(),claim_token=NULL,lease_expires_at=NULL WHERE id=$1", [message])

  const indexes = (await pool.query("SELECT indexdef FROM pg_indexes WHERE tablename='email_outbox'")).rows.map(({ indexdef }) => indexdef).join('\n')
  assert.match(indexes, /email_outbox_due_idx/)
  assert.match(indexes, /next_attempt_at/)
  assert.match(indexes, /UNIQUE.*idempotency_key/i)
})
