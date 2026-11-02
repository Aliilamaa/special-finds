import { draftProduct, productReferences } from './product-fixture.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { resetTestDatabase } from './database.js'

// Step 4F Gate 4: adversarial Inventory checks (auth, Origin, mass assignment,
// validation, concurrency, rollback, leakage, cross-surface consistency).
const silent = { error() {} }
let references, adminId, baseUrl, config, cookie, pool, server

const listen = (app) => new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
const close = (listening) => new Promise((resolve, reject) => listening.close((error) => (error ? reject(error) : resolve())))
function request(method, route, { body, raw, session = cookie, origin = config.appOrigin, base = baseUrl, prefix = '/api/v1/admin' } = {}) {
  const headers = {}
  if (session) headers.Cookie = session
  if (origin) headers.Origin = origin
  if (body !== undefined || raw !== undefined) headers['Content-Type'] = 'application/json'
  if (method === 'POST' && route === '/products') headers['Idempotency-Key'] = randomUUID()
  return fetch(`${base}${prefix}${route}`, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) })
}
const getJson = (route) => request('GET', route).then((response) => response.json())
const adjust = (variantId, body, options) => request('POST', `/inventory/${variantId}/adjustments`, { body, ...options })
const one = async (sql, params) => (await pool.query(sql, params)).rows[0]
const id = async (sql, params) => String((await one(sql, params)).id)
const movements = (variantId) => pool.query('SELECT id, quantity_change, stock_after, reason, source, note FROM stock_movements WHERE variant_id=$1 ORDER BY id', [variantId]).then(({ rows }) => rows)
const stockOf = async (variantId) => (await one('SELECT stock FROM product_variants WHERE id=$1', [variantId])).stock
const thresholdOf = async (variantId) => (await one('SELECT low_stock_threshold FROM product_variants WHERE id=$1', [variantId])).low_stock_threshold
const count = async (table) => (await one(`SELECT count(*)::int AS n FROM ${table}`)).n
/** No leaked internals in any error body. */
const LEAK = /select |insert |update |delete |stack|constraint|_check|_fkey|postgres|DATABASE_URL|special_finds|[A-Z]:\\|node_modules|\.js:\d|Private Person|private@example/i

async function simple({ name = 'Tote', sku = 'TOTE-1', stock = 5, threshold = null } = {}) {
  const productId = await id("INSERT INTO products(status,name,slug,sku,base_price_cents) VALUES('active',$1,$2,$3,1000) RETURNING id", [name, sku.toLowerCase(), sku])
  const variantId = await id("INSERT INTO product_variants(product_id,combination_key,stock,low_stock_threshold,is_active) VALUES($1,'',$2,$3,true) RETURNING id", [productId, stock, threshold])
  return { productId, variantId, slug: sku.toLowerCase() }
}
let orderSequence = 0
async function order(productId, variantId, quantity, status = 'pending_confirmation') {
  orderSequence += 1
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const tracking = `SF-SEC${chars[orderSequence % 24]}${chars[Math.floor(orderSequence / 24) % 24]}${chars[Math.floor(orderSequence / 576) % 24]}`
  const orderId = await id(`INSERT INTO orders(tracking_id,checkout_key,status,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
    VALUES($1,$2,$3,'Private Person','private@example.com','+96171234567','inside_beirut','Beirut','Hidden Street',1000,0,1000,now()) RETURNING id`, [tracking, `30000000-0000-4000-8000-${String(orderSequence).padStart(12, '0')}`, status])
  await pool.query("INSERT INTO order_items(order_id,line_number,product_id,variant_id,product_name,sku,quantity,unit_price_cents) VALUES($1,1,$2,$3,'Snapshot','SNAP',$4,1000)", [orderId, productId, variantId, quantity])
  return orderId
}
const ordersSnapshot = () => pool.query('SELECT o.*, i.* FROM orders o JOIN order_items i ON i.order_id = o.id ORDER BY o.id').then(({ rows }) => JSON.stringify(rows))

/** A simple Product saved through the editor API, as the Admin UI sends it. */
async function editorProduct(onHand = 5) {
  const product = (await (await request('POST', '/products', { body: draftProduct(references) })).json()).product
  const body = ({ onHand: stock, expectedOnHand, threshold, name = 'Editor Tote', acknowledge = false }) => ({
    name, description: null, productSku: 'ED-TOTE', categoryId: references.categoryId, brandId: references.brandId, basePriceCents: 5000, salePriceCents: null,
    isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [], acknowledgeStockBelowReserved: acknowledge,
    variants: [{ id: product.variants[0].id, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: stock, ...(expectedOnHand !== undefined && { expectedOnHand }), ...(threshold !== undefined && { threshold }), mediaKey: null, isActive: true }],
  })
  assert.equal((await request('PUT', `/products/${product.id}`, { body: body({ onHand, threshold: null }) })).status, 200)
  return { productId: product.id, variantId: product.variants[0].id, save: (fields) => request('PUT', `/products/${product.id}`, { body: body(fields) }) }
}

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  server = await listen(createApp({ db: pool, config, logger: silent }))
  baseUrl = `http://127.0.0.1:${server.address().port}`
})
beforeEach(async () => {
  await resetTestDatabase(pool); references = await productReferences(pool); orderSequence = 0
  adminId = (await one("INSERT INTO admins (username,email,name,password_hash) VALUES ('security_admin','security@example.com','Security Admin','unused') RETURNING id")).id
  const token = createSessionToken()
  await pool.query("INSERT INTO admin_sessions (admin_id,token_hash,last_seen_at,expires_at) VALUES ($1,$2,now(),now()+interval '1 day')", [adminId, hashSessionToken(token)])
  cookie = `sf_admin=${token}`
})
after(async () => { await close(server); await pool.end() })

test('expired, idle, revoked and disabled sessions are refused everywhere; nothing is written', async () => {
  const item = await simple()
  const session = async (sql) => {
    const token = createSessionToken()
    await pool.query(sql, [adminId, hashSessionToken(token)])
    return `sf_admin=${token}`
  }
  const expired = await session("INSERT INTO admin_sessions (admin_id,token_hash,created_at,last_seen_at,expires_at) VALUES ($1,$2,now()-interval '3 days',now()-interval '2 days',now()-interval '1 day')")
  const idle = await session("INSERT INTO admin_sessions (admin_id,token_hash,created_at,last_seen_at,expires_at) VALUES ($1,$2,now()-interval '400 days',now()-interval '365 days',now()+interval '1 day')")
  const revoked = await session("INSERT INTO admin_sessions (admin_id,token_hash,last_seen_at,expires_at) VALUES ($1,$2,now(),now()+interval '1 day')")
  await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hashSessionToken(revoked.slice('sf_admin='.length))]) // sign-out deletes the session
  const calls = [['GET', '/inventory'], ['GET', '/inventory/summary'], ['GET', `/inventory/${item.variantId}/movements`], ['POST', `/inventory/${item.variantId}/adjustments`, { delta: 1, reason: 'received', acknowledgeStockBelowReserved: true }], ['PATCH', `/inventory/${item.variantId}/threshold`, { threshold: 2 }]]
  for (const bad of [expired, idle, revoked, 'sf_admin=', 'sf_admin=not-a-token', `sf_admin=${'A'.repeat(4000)}`]) {
    for (const [method, route, body] of calls) {
      const response = await request(method, route, { body, session: bad })
      assert.equal(response.status, 401, `${method} ${route} with ${bad.slice(0, 30)}`)
      assert.doesNotMatch(await response.text(), LEAK)
    }
  }
  await pool.query('UPDATE admins SET is_enabled=false WHERE id=$1', [adminId])
  for (const [method, route, body] of calls) assert.equal((await request(method, route, { body })).status, 401, `disabled admin: ${method} ${route}`)
  assert.equal(await stockOf(item.variantId), 5)
  assert.equal(await thresholdOf(item.variantId), null)
  assert.equal(await count('stock_movements'), 0)
})

test('mutations need the exact configured Origin (and, in production, any Origin at all)', async () => {
  const item = await simple()
  for (const origin of ['http://evil.example', `${config.appOrigin}/`, `${config.appOrigin}.evil.example`, 'null', config.appOrigin.replace('http:', 'https:'), config.appOrigin.toUpperCase()]) {
    for (const [method, route, body] of [['POST', `/inventory/${item.variantId}/adjustments`, { delta: 1, reason: 'received', acknowledgeStockBelowReserved: true }], ['PATCH', `/inventory/${item.variantId}/threshold`, { threshold: 1 }]]) {
      const response = await request(method, route, { body, origin })
      assert.equal(response.status, 403, `${method} from ${origin}`)
      assert.equal((await response.json()).error.code, 'invalid_origin')
    }
  }
  const production = await listen(createApp({ db: pool, config: { ...config, nodeEnv: 'production' }, logger: silent }))
  try {
    const base = `http://127.0.0.1:${production.address().port}`
    assert.equal((await request('POST', `/inventory/${item.variantId}/adjustments`, { body: { delta: 1, reason: 'received' }, origin: null, base })).status, 403)
    assert.equal((await request('PATCH', `/inventory/${item.variantId}/threshold`, { body: { threshold: 1 }, origin: null, base })).status, 403)
  } finally { await close(production) }
  assert.equal(await stockOf(item.variantId), 5)
  assert.equal(await thresholdOf(item.variantId), null)
  assert.equal(await count('stock_movements'), 0)
})

test('mass assignment: derived values, actor, timestamps, source and order refs cannot be sent', async () => {
  const item = await simple()
  const forged = { reserved: 0, available: 999, stockState: 'in_stock', onHand: 999, stock: 999, productStock: 999, stockAfter: 999, quantityChange: 999, createdAt: '2020-01-01T00:00:00Z', created_at: '2020-01-01', at: '2020-01-01', adminId: '1', admin_id: 1, by: 'Someone', source: 'order_dispatch', type: 'order', reasonCode: 'order_dispatch', orderId: '1', order_id: 1, orderNumber: 1, variantId: '1', threshold: 0 }
  for (const [key, value] of Object.entries(forged)) {
    const response = await adjust(item.variantId, { delta: 1, reason: 'received', [key]: value })
    assert.equal(response.status, 422, key)
    assert.equal((await response.json()).error.fields[key], 'This field is not allowed.')
  }
  for (const raw of ['{"delta":1,"reason":"received","__proto__":{"admin":true}}', '{"delta":1,"reason":"received","note":{"__proto__":{"admin":true}}}']) {
    const response = await request('POST', `/inventory/${item.variantId}/adjustments`, { raw })
    assert.deepEqual([response.status, (await response.json()).error.code], [400, 'invalid_json'], raw)
  }
  const login = await request('POST', '/login', { prefix: '/api/v1/auth', session: null, raw: '{"username":"security_admin","password":"x","__proto__":{"isAdmin":true}}' })
  assert.equal(login.status, 400) // every JSON body, Auth included
  for (const reason of ['order_dispatch', 'delivery_failed_return']) assert.equal((await adjust(item.variantId, { delta: 1, reason })).status, 422, reason)
  for (const key of ['onHand', 'stock', 'reserved', 'available', 'stockState', 'lowStockThreshold']) {
    assert.equal((await request('PATCH', `/inventory/${item.variantId}/threshold`, { body: { threshold: 2, [key]: 9 } })).status, 422, key)
  }
  const product = await editorProduct(4)
  for (const extra of [{ stock: 99 }, { reserved: 1 }, { available: 9 }]) {
    const response = await request('PUT', `/products/${product.productId}`, { body: { ...extra, name: 'X', description: null, productSku: 'ED-TOTE', categoryId: references.categoryId, brandId: references.brandId, basePriceCents: 5000, salePriceCents: null, isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [], variants: [], acknowledgeStockBelowReserved: false } })
    assert.equal(response.status, 422, JSON.stringify(extra))
  }
  for (const extra of [{ reserved: 0 }, { available: 9 }, { stockState: 'in_stock' }, { stock: 9 }]) {
    const response = await request('PUT', `/products/${product.productId}`, { body: { name: 'X', description: null, productSku: 'ED-TOTE', categoryId: references.categoryId, brandId: references.brandId, basePriceCents: 5000, salePriceCents: null, isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [], acknowledgeStockBelowReserved: false, variants: [{ id: product.variantId, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 4, threshold: null, mediaKey: null, isActive: true, ...extra }] } })
    assert.equal(response.status, 422, `variant ${JSON.stringify(extra)}`)
  }
  assert.equal(await stockOf(item.variantId), 5)
  assert.equal(await stockOf(product.variantId), 4)
  assert.deepEqual((await movements(item.variantId)).length, 0)
  assert.equal(Object.prototype.polluted, undefined)
})

test('delta, reason, note and malformed bodies: refused with no change; acknowledgement bypasses none of them', async () => {
  const item = await simple({ stock: 999_998 })
  const bad = [
    { delta: 0 }, { delta: -0 }, { delta: 1.5 }, { delta: -0.0001 }, { delta: '2' }, { delta: '+2' }, { delta: [2] }, { delta: { n: 2 } }, { delta: null }, { delta: true },
    { delta: 2 ** 53 }, { delta: -(2 ** 53) }, { delta: Number.MAX_SAFE_INTEGER }, { delta: 1e300 }, { delta: 1_000_001 }, { delta: -1_000_001 },
    { delta: 3 }, // On hand would be 1,000,001: above the limit
  ]
  for (const body of bad) {
    for (const acknowledgeStockBelowReserved of [false, true]) {
      const response = await adjust(item.variantId, { reason: 'other', ...body, acknowledgeStockBelowReserved })
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.doesNotMatch(await response.text(), LEAK)
    }
  }
  for (const reason of ['Received', 'RECEIVED', ' received', 'received ', 'New stock received', 'Inventory correction', '', null, 1, ['received'], { value: 'received' }]) {
    assert.equal((await adjust(item.variantId, { delta: 1, reason, acknowledgeStockBelowReserved: true })).status, 422, JSON.stringify(reason))
  }
  for (const note of ['x'.repeat(201), 'tab\u0007bell', 'esc\u001b[31m', 'nul\u0000', 'del\u007f', 42, ['a'], { a: 1 }, true]) {
    assert.equal((await adjust(item.variantId, { delta: 1, reason: 'other', note, acknowledgeStockBelowReserved: true })).status, 422, JSON.stringify(note))
  }
  for (const raw of ['{"delta":1,"reason":"other",', '[1,2]', '"text"', 'null', '1', '{"delta":1,"reason":"other","delta":0}']) {
    const response = await request('POST', `/inventory/${item.variantId}/adjustments`, { raw })
    assert.ok([400, 422].includes(response.status), raw)
    assert.doesNotMatch(await response.text(), LEAK)
  }
  assert.equal((await request('POST', `/inventory/${item.variantId}/adjustments`, { raw: JSON.stringify({ delta: 1, reason: 'other', note: 'x'.repeat(200_000) }) })).status, 413)
  for (const variantId of ['0', '-1', '1.5', '1e3', '1%20OR%201=1', "1'--", '99999999999999999999', '%00']) {
    assert.ok([404, 422].includes((await adjust(variantId, { delta: 1, reason: 'other' })).status), variantId)
  }
  assert.equal(await stockOf(item.variantId), 999_998)
  assert.equal(await count('stock_movements'), 0)
  // Edges that are allowed: exactly the On hand limit, then a note with line breaks, trimmed.
  assert.equal((await adjust(item.variantId, { delta: 2, reason: 'received', note: '  line one\nline two\ttabbed  ' })).status, 201)
  assert.equal(await stockOf(item.variantId), 1_000_000)
  assert.equal((await adjust(item.variantId, { delta: -1_000_000, reason: 'correction', note: '   ' })).status, 201)
  assert.deepEqual((await movements(item.variantId)).map(({ quantity_change, stock_after, note }) => [quantity_change, stock_after, note]), [[2, 1_000_000, 'line one\nline two\ttabbed'], [-1_000_000, 0, null]])
  const zero = await adjust(item.variantId, { delta: -1, reason: 'lost', acknowledgeStockBelowReserved: true })
  assert.equal(zero.status, 409)
  assert.equal((await zero.json()).error.code, 'stock_below_zero')
  assert.equal(await stockOf(item.variantId), 0)
})

test('notes and names stay plain text end to end (stored and returned verbatim, served as JSON)', async () => {
  const xss = '<img src=x onerror=alert(1)><script>alert(2)</script>'
  const item = await simple({ name: `${xss} Tote`, sku: 'XSS-1' })
  const created = await adjust(item.variantId, { delta: 1, reason: 'other', note: `"'&${xss}` })
  assert.equal(created.status, 201)
  assert.match(created.headers.get('content-type'), /^application\/json/)
  assert.equal(created.headers.get('x-content-type-options'), 'nosniff')
  assert.equal((await created.json()).item.productName, `${xss} Tote`)
  const history = await request('GET', `/inventory/${item.variantId}/movements`)
  assert.match(history.headers.get('content-type'), /^application\/json/)
  assert.equal((await history.json()).items[0].note, `"'&${xss}`)
})

test('SQL injection: every Inventory query parameter is bound or refused', async () => {
  await simple({ name: "O'Brien Bag", sku: 'OB-1' })
  await simple({ name: 'Rose Tote', sku: 'ROSE-1', stock: 0 })
  const skus = async (query) => { const response = await request('GET', `/inventory?${query}`); return [response.status, response.status === 200 ? (await response.json()).items.map(({ sku }) => sku) : null] }
  assert.deepEqual(await skus(`search=${encodeURIComponent("o'brien")}`), [200, ['OB-1']])
  for (const search of ["' OR '1'='1", "'; DROP TABLE products; --", '%', '_', '\\', "') OR 1=1 --", '$1', 'rose%', 'ros_']) {
    const [status, found] = await skus(`search=${encodeURIComponent(search)}`)
    assert.equal(status, 200, search)
    assert.ok(found.length === 0, `${search} → ${found}`)
  }
  for (const query of ["category=bags'--", 'category=x%27%20OR%201%3D1', "status=out_of_stock' OR 1=1", 'status=alerts;DROP', 'page=1;DROP', 'pageSize=10%20OR%201=1', 'page=-1', 'pageSize=1.5', 'search=' + 'x'.repeat(101), 'page=1&page=2', 'status[]=alerts', 'category[x]=1']) {
    const response = await request('GET', `/inventory?${query}`)
    assert.equal(response.status, 422, query)
    assert.doesNotMatch(await response.text(), LEAK)
  }
  for (const query of ['page=1;DROP', 'pageSize=0', "pageSize=1'"]) assert.equal((await request('GET', `/inventory/1/movements?${query}`)).status, 422, query)
  assert.equal(await count('products'), 2)
})

test('rollback: a failure writing the movement or the stock leaves no partial state, and leaks nothing', async () => {
  const item = await simple({ stock: 5 })
  const product = await editorProduct(3)
  const failing = (pattern) => new Proxy(pool, {
    get(target, property) {
      if (property === 'connect') {
        return async () => {
          const client = await target.connect()
          return new Proxy(client, {
            get(inner, key) {
              if (key === 'query') return (sql, ...rest) => (typeof sql === 'string' && pattern.test(sql) ? Promise.reject(Object.assign(new Error(`violates check constraint "stock_movements_secret_check" at C:\\Dev\\special-finds ${config.databaseUrl}`), { code: '08006' })) : inner.query(sql, ...rest))
              const value = inner[key]
              return typeof value === 'function' ? value.bind(inner) : value
            },
          })
        }
      }
      const value = target[property]
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  // Inventory: its stock UPDATE, then its movement INSERT. Editor: its variant UPDATE (stock included), then the movement.
  for (const [pattern, surfaces] of [[/INSERT INTO stock_movements/, ['inventory', 'editor']], [/UPDATE product_variants SET stock/, ['inventory']], [/UPDATE product_variants variant\s+SET combination_key/, ['editor']]]) {
    const broken = await listen(createApp({ db: failing(pattern), config, logger: silent }))
    try {
      const base = `http://127.0.0.1:${broken.address().port}`
      const responses = []
      if (surfaces.includes('inventory')) responses.push(await adjust(item.variantId, { delta: 2, reason: 'received' }, { base }))
      if (surfaces.includes('editor')) responses.push(await request('PUT', `/products/${product.productId}`, { base, body: { name: 'Editor Tote', description: null, productSku: 'ED-TOTE', categoryId: references.categoryId, brandId: references.brandId, basePriceCents: 5000, salePriceCents: null, isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [], acknowledgeStockBelowReserved: false, variants: [{ id: product.variantId, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 9, expectedOnHand: 3, mediaKey: null, isActive: true }] } }))
      for (const response of responses) {
        assert.equal(response.status, 500, `${pattern} ${response.url} ${await response.clone().text()}`)
        const text = await response.text()
        assert.deepEqual(JSON.parse(text), { error: { code: 'internal_error', message: 'An unexpected error occurred.' } })
        assert.doesNotMatch(text, LEAK)
      }
    } finally { await close(broken) }
  }
  assert.equal(await stockOf(item.variantId), 5)
  assert.equal(await stockOf(product.variantId), 3)
  assert.equal((await movements(item.variantId)).length, 0)
  assert.equal((await movements(product.variantId)).length, 1) // only the original editor entry
  assert.equal((await adjust(item.variantId, { delta: 2, reason: 'received' })).status, 201) // the healthy app still works
})

test('concurrency stress: mixed adjustments on one Variant serialize into one consistent ledger', async () => {
  const item = await simple({ stock: 10 })
  await order(item.productId, item.variantId, 3, 'pending_confirmation')
  const deltas = Array.from({ length: 60 }, (_, index) => [-3, 2, -1, 4, -2, 1][index % 6] * (index % 5 === 0 ? 2 : 1))
  const responses = await Promise.all(deltas.map((delta, index) => adjust(item.variantId, { delta, reason: delta > 0 ? 'received' : 'lost', acknowledgeStockBelowReserved: index % 2 === 0 })))
  const statuses = responses.map(({ status }) => status)
  assert.ok(statuses.every((status) => status === 201 || status === 409), statuses.join())
  const applied = deltas.filter((_, index) => statuses[index] === 201)
  const ledger = await movements(item.variantId)
  assert.equal(ledger.length, applied.length)
  assert.deepEqual(ledger.map(({ quantity_change }) => quantity_change).sort((a, b) => a - b), [...applied].sort((a, b) => a - b))
  let running = 10
  for (const row of ledger) { running += row.quantity_change; assert.equal(row.stock_after, running); assert.ok(row.stock_after >= 0) }
  assert.equal(await stockOf(item.variantId), running)
  assert.equal(running, 10 + applied.reduce((sum, delta) => sum + delta, 0))
  const row = (await getJson(`/inventory?search=TOTE-1`)).items[0]
  assert.deepEqual([row.onHand, row.reserved, row.available], [running, 3, Math.max(running - 3, 0)])
})

test('Product Editor never reverts Inventory: unchanged stock and thresholds stand, stale edits get a 409', async () => {
  const product = await editorProduct(5)
  assert.equal((await adjust(product.variantId, { delta: 4, reason: 'received' })).status, 201) // 9 now
  assert.equal((await request('PATCH', `/inventory/${product.variantId}/threshold`, { body: { threshold: 0 } })).status, 200)
  // An editor tab opened at 5 saves an unrelated change: stock and threshold stay as Inventory left them.
  assert.equal((await product.save({ onHand: 5, expectedOnHand: 5, name: 'Renamed' })).status, 200)
  assert.deepEqual([await stockOf(product.variantId), await thresholdOf(product.variantId)], [9, 0])
  // That tab changing the stock it last saw is refused, with the current value and nothing written.
  const stale = await product.save({ onHand: 7, expectedOnHand: 5 })
  assert.equal(stale.status, 409)
  const error = (await stale.json()).error
  assert.equal(error.code, 'stock_changed')
  assert.match(error.fields.variants, /now 9 on hand/)
  assert.equal(await stockOf(product.variantId), 9)
  // A fresh tab applies it, logged once against the real balance.
  assert.equal((await product.save({ onHand: 7, expectedOnHand: 9 })).status, 200)
  assert.equal(await stockOf(product.variantId), 7)
  assert.deepEqual((await movements(product.variantId)).map(({ quantity_change, stock_after, source }) => [quantity_change, stock_after, source]), [[5, 5, 'product_editor'], [4, 9, 'inventory'], [-2, 7, 'product_editor']])
  for (const expectedOnHand of [-1, 1.5, '7', 1_000_001]) assert.equal((await product.save({ onHand: 7, expectedOnHand })).status, 422, JSON.stringify(expectedOnHand))
  // Racing an adjustment: whichever commits first, the other sees it; no lost update.
  const [edit, adjustment] = await Promise.all([product.save({ onHand: 12, expectedOnHand: 7 }), adjust(product.variantId, { delta: 1, reason: 'received' })])
  assert.equal(adjustment.status, 201)
  assert.ok((edit.status === 200 && await stockOf(product.variantId) === 13) || (edit.status === 409 && await stockOf(product.variantId) === 8), `${edit.status} ${await stockOf(product.variantId)}`)
  let running = 0
  for (const row of await movements(product.variantId)) { running += row.quantity_change; assert.equal(row.stock_after, running) }
  assert.equal(running, await stockOf(product.variantId))
})

test('below-Reserved acknowledgement changes stock only: orders, lines, statuses and reservations stay', async () => {
  const item = await simple({ stock: 6 })
  for (const [quantity, status] of [[2, 'pending_confirmation'], [3, 'confirmed'], [4, 'out_for_delivery'], [1, 'cancelled'], [1, 'delivery_failed']]) await order(item.productId, item.variantId, quantity, status)
  const before = await ordersSnapshot()
  const counts = [await count('orders'), await count('order_items'), await count('order_status_history'), await count('payment_transactions')]
  const refused = await adjust(item.variantId, { delta: -4, reason: 'damaged' })
  assert.equal(refused.status, 409)
  assert.deepEqual((await refused.json()).error.details, { onHand: 6, requestedOnHand: 2, reserved: 5 })
  const editor = (await getJson('/inventory')).items[0]
  assert.deepEqual([editor.reserved, editor.available], [5, 1]) // only pending + confirmed reserve
  assert.equal((await adjust(item.variantId, { delta: -4, reason: 'damaged', acknowledgeStockBelowReserved: true })).status, 201)
  assert.equal(await ordersSnapshot(), before)
  assert.deepEqual([await count('orders'), await count('order_items'), await count('order_status_history'), await count('payment_transactions')], counts)
  const row = (await getJson('/inventory')).items[0]
  assert.deepEqual([row.onHand, row.reserved, row.available, row.stockState], [2, 5, 0, 'out_of_stock'])
  assert.equal((await getJson('/inventory/summary')).summary.restockNeeded, 1)
})

test('storefront reflects Inventory on the next normal read; hard delete takes Inventory history with it (010); an ordered Product keeps it (D26)', async () => {
  const item = await simple({ stock: 1, threshold: 2 })
  const publicProduct = async (slug) => (await (await request('GET', `/products/${slug}`, { prefix: '/api/v1/storefront', session: null })).json()).product
  assert.deepEqual([(await publicProduct(item.slug)).availableQuantity, (await publicProduct(item.slug)).stockState], [1, 'low_stock'])
  await adjust(item.variantId, { delta: 5, reason: 'received' })
  assert.deepEqual([(await publicProduct(item.slug)).availableQuantity, (await publicProduct(item.slug)).stockState], [6, 'in_stock'])
  await adjust(item.variantId, { delta: -6, reason: 'lost' })
  assert.deepEqual([(await publicProduct(item.slug)).availableQuantity, (await publicProduct(item.slug)).stockState], [0, 'out_of_stock'])
  // Never ordered: deletes with its Inventory history.
  assert.equal((await request('DELETE', `/products/${item.productId}`)).status, 204)
  assert.equal((await one('SELECT count(*)::int AS n FROM stock_movements WHERE variant_id=$1', [item.variantId])).n, 0)
  // Ordered, even in a cancelled Order: archive-only (D26), so its Inventory history and the order line's links stay.
  const ordered = await simple({ name: 'Ordered', sku: 'ORD-1', stock: 4 })
  await adjust(ordered.variantId, { delta: 1, reason: 'received' })
  const orderId = await order(ordered.productId, ordered.variantId, 1, 'cancelled')
  const movements = (await one('SELECT count(*)::int AS n FROM stock_movements WHERE variant_id=$1', [ordered.variantId])).n
  assert.equal((await request('DELETE', `/products/${ordered.productId}`)).status, 409)
  assert.equal((await one('SELECT count(*)::int AS n FROM stock_movements WHERE variant_id=$1', [ordered.variantId])).n, movements)
  assert.deepEqual(await one('SELECT product_id::text,variant_id::text,product_name FROM order_items WHERE order_id=$1', [orderId]), { product_id: String(ordered.productId), variant_id: String(ordered.variantId), product_name: 'Snapshot' })
})
