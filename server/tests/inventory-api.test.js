import { draftProduct, productReferences } from './product-fixture.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { expectPgError, resetTestDatabase } from './database.js'

// Step 4F Gate 1: the Admin Inventory API (Variant = the unit of stock).
const silent = { error() {} }
let adminId, baseUrl, config, cookie, pool, server

function request(method, route, { body, session = cookie, origin = config.appOrigin } = {}) {
  const headers = {}
  if (session) headers.Cookie = session
  if (origin) headers.Origin = origin
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method === 'POST' && route === '/products') headers['Idempotency-Key'] = randomUUID()
  return fetch(`${baseUrl}/api/v1/admin${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}
const getJson = (route) => request('GET', route).then((response) => response.json())
const adjust = (variantId, body) => request('POST', `/inventory/${variantId}/adjustments`, { body })
const one = async (sql, params) => (await pool.query(sql, params)).rows[0]
const id = async (sql, params) => String((await one(sql, params)).id)
const movements = (variantId) => pool.query('SELECT quantity_change, stock_after, reason, source, note, admin_id FROM stock_movements WHERE variant_id=$1 ORDER BY id', [variantId]).then(({ rows }) => rows)
const stockOf = async (variantId) => (await one('SELECT stock FROM product_variants WHERE id=$1', [variantId])).stock

async function simple({ name = 'Tote', sku = 'TOTE-1', stock = 5, threshold = null, status = 'active', categoryId = null } = {}) {
  const productId = await id('INSERT INTO products(status,name,slug,sku,base_price_cents,category_id) VALUES($1,$2,$3,$4,1000,$5) RETURNING id', [status, name, sku.toLowerCase(), sku, categoryId])
  const variantId = await id("INSERT INTO product_variants(product_id,combination_key,stock,low_stock_threshold,is_active) VALUES($1,'',$2,$3,true) RETURNING id", [productId, stock, threshold])
  return { productId, variantId }
}
/** Colour (Black, White) x Size (S, M); Black/M sold out; an inactive history variant. */
async function optioned({ name = 'Heels', sku = 'HEELS' } = {}) {
  const productId = await id("INSERT INTO products(status,name,slug,sku,base_price_cents) VALUES('active',$1,$2,$3,5000) RETURNING id", [name, sku.toLowerCase(), sku])
  const option = (label, position) => id('INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,$2,$3,true) RETURNING id', [productId, label, position])
  const color = await option('Color', 1); const size = await option('Size', 2)
  const value = (optionId, label, position) => id('INSERT INTO product_option_values(option_id,label,position,price_adjustment_cents,is_active) VALUES($1,$2,$3,0,true) RETURNING id', [optionId, label, position])
  const values = { black: await value(color, 'Black', 1), white: await value(color, 'White', 2), s: await value(size, 'S', 1), m: await value(size, 'M', 2) }
  const variants = {}
  for (const [key, colorValue, sizeValue, stock, active] of [['blackS', 'black', 's', 4, true], ['blackM', 'black', 'm', 0, true], ['whiteS', 'white', 's', 2, true], ['whiteM', 'white', 'm', 7, false]]) {
    variants[key] = await id('INSERT INTO product_variants(product_id,combination_key,sku,stock,is_active) VALUES($1,$2,$3,$4,$5) RETURNING id', [productId, `${values[colorValue]}/${values[sizeValue]}`, `${sku}-${key.toUpperCase()}`, stock, active])
    await pool.query('INSERT INTO variant_option_values(product_id,variant_id,option_id,option_value_id) VALUES($1,$2,$3,$4),($1,$2,$5,$6)', [productId, variants[key], color, values[colorValue], size, values[sizeValue]])
  }
  return { productId, variants }
}
let orderSequence = 0
async function order(productId, variantId, quantity, status = 'pending_confirmation') {
  orderSequence += 1
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
  const tracking = `SF-RSV${chars[orderSequence % 24]}${chars[Math.floor(orderSequence / 24) % 24]}${chars[Math.floor(orderSequence / 576) % 24]}`
  const orderId = await id(`INSERT INTO orders(tracking_id,checkout_key,status,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
    VALUES($1,$2,$3,'Private Person','private@example.com','+96171234567','inside_beirut','Beirut','Hidden Street',1000,0,1000,now()) RETURNING id`, [tracking, `20000000-0000-4000-8000-${String(orderSequence).padStart(12, '0')}`, status])
  await pool.query("INSERT INTO order_items(order_id,line_number,product_id,variant_id,product_name,sku,quantity,unit_price_cents) VALUES($1,1,$2,$3,'Snapshot','SNAP',$4,1000)", [orderId, productId, variantId, quantity])
  return orderId
}

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  const app = createApp({ db: pool, config, logger: silent })
  server = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})
beforeEach(async () => {
  await resetTestDatabase(pool); orderSequence = 0
  adminId = (await one("INSERT INTO admins (username,email,name,password_hash) VALUES ('inventory_admin','inventory@example.com','Inventory Admin','unused') RETURNING id")).id
  const token = createSessionToken()
  await pool.query("INSERT INTO admin_sessions (admin_id,token_hash,last_seen_at,expires_at) VALUES ($1,$2,now(),now()+interval '1 day')", [adminId, hashSessionToken(token)])
  cookie = `sf_admin=${token}`
})
after(async () => { await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))); await pool.end() })

test('every Inventory endpoint needs an Admin session; nothing changes without one', async () => {
  const item = await simple()
  for (const [method, route, body] of [['GET', '/inventory'], ['GET', '/inventory/summary'], ['GET', `/inventory/${item.variantId}/movements`], ['POST', `/inventory/${item.variantId}/adjustments`, { delta: 1, reason: 'received' }], ['PATCH', `/inventory/${item.variantId}/threshold`, { threshold: 2 }]]) {
    assert.equal((await request(method, route, { body, session: null })).status, 401, `${method} ${route}`)
    assert.equal((await request(method, route, { body, session: `sf_admin=${createSessionToken()}` })).status, 401)
  }
  assert.equal(await stockOf(item.variantId), 5)
  assert.deepEqual(await movements(item.variantId), [])
})

test('rows are active Variants with the sellable SKU, option labels and derived stock, across lifecycles', async () => {
  const tote = await simple({ stock: 5, threshold: 2 })
  const heels = await optioned()
  const draft = await simple({ name: 'Draft Bag', sku: 'DRAFT-1', stock: null, status: 'draft' })
  await order(tote.productId, tote.variantId, 2, 'pending_confirmation')
  await order(tote.productId, tote.variantId, 1, 'confirmed')
  for (const status of ['out_for_delivery', 'delivery_failed', 'cancelled']) await order(tote.productId, tote.variantId, 1, status)
  const body = await getJson('/inventory?pageSize=100')
  const rows = Object.fromEntries(body.items.map((row) => [row.sku || row.productName, row]))
  assert.deepEqual(Object.keys(body.items[0]).sort(), ['available', 'image', 'onHand', 'options', 'productId', 'productName', 'productStatus', 'reserved', 'sku', 'stockState', 'threshold', 'variantId'].sort())
  assert.deepEqual(rows['TOTE-1'], { variantId: tote.variantId, productId: tote.productId, productName: 'Tote', productStatus: 'active', sku: 'TOTE-1', options: '', image: null, onHand: 5, reserved: 3, available: 2, threshold: 2, stockState: 'low_stock' })
  assert.deepEqual([rows['HEELS-BLACKS'].options, rows['HEELS-BLACKM'].options, rows['HEELS-WHITES'].options], ['Black / S', 'Black / M', 'White / S'])
  assert.equal(rows['HEELS-BLACKM'].stockState, 'out_of_stock')
  assert.equal(rows['HEELS-WHITEM'], undefined) // inactive history variant is not listed
  assert.deepEqual([rows['DRAFT-1'].productStatus, rows['DRAFT-1'].onHand, rows['DRAFT-1'].available, rows['DRAFT-1'].stockState], ['draft', null, 0, 'out_of_stock'])
  assert.deepEqual(body.counts, { all: 5, inStock: 2, lowStock: 1, outOfStock: 2 })
  assert.equal(JSON.stringify(body).includes('Private Person'), false)
  void heels; void draft
})

test('list is paginated, ordered deterministically, and searched/filtered on the server', async () => {
  const bags = await id("INSERT INTO categories(name,slug,position,is_active) VALUES('Bags','bags',1,true) RETURNING id")
  const totes = await id("INSERT INTO categories(parent_id,name,slug,position,is_active) VALUES($1,'Totes','totes',1,true) RETURNING id", [bags])
  await simple({ name: 'Rose Tote', sku: 'ROSE-1', stock: 1, threshold: 3, categoryId: totes })
  await simple({ name: 'Ivory Clutch', sku: 'IVORY-1', stock: 9, categoryId: bags })
  await optioned({ name: 'Rose Heels', sku: 'RH' })
  const skus = async (query) => (await getJson(`/inventory?${query}`)).items.map(({ sku }) => sku)
  const first = await getJson('/inventory?pageSize=2&page=1'); const second = await getJson('/inventory?pageSize=2&page=2')
  assert.deepEqual([first.pagination, second.pagination.page], [{ page: 1, pageSize: 2, total: 5, pages: 3 }, 2])
  assert.deepEqual(await skus('pageSize=100'), [...first.items, ...second.items, ...(await getJson('/inventory?pageSize=2&page=3')).items].map(({ sku }) => sku))
  assert.deepEqual(await skus('pageSize=100'), await skus('pageSize=100'))
  assert.deepEqual(await skus('search=rose%20black'), ['RH-BLACKS', 'RH-BLACKM'])
  assert.deepEqual(await skus('search=ivory-1'), ['IVORY-1'])
  assert.deepEqual(await skus(`search=${encodeURIComponent('%')}`), [])
  assert.deepEqual((await skus('category=bags')).sort(), ['IVORY-1', 'ROSE-1'])
  assert.deepEqual(await skus('category=totes'), ['ROSE-1'])
  assert.deepEqual(await skus('status=out_of_stock'), ['RH-BLACKM'])
  assert.deepEqual(await skus('status=low_stock'), ['ROSE-1'])
  assert.deepEqual(await skus('status=alerts'), ['ROSE-1', 'RH-BLACKM']) // low first, then out
  for (const query of ['status=sold', 'pageSize=0', 'pageSize=101', 'page=0', 'category=Bags', 'sort=name', 'search[]=x']) assert.equal((await request('GET', `/inventory?${query}`)).status, 422, query)
})

test('adjustments add and remove exactly, write one movement each, and never go below zero', async () => {
  const item = await simple({ stock: 5 })
  let response = await adjust(item.variantId, { delta: 10, reason: 'received', note: '  Supplier delivery #12  ' })
  assert.equal(response.status, 201)
  assert.deepEqual((await response.json()).item.onHand, 15)
  assert.equal((await adjust(item.variantId, { delta: -3, reason: 'damaged' })).status, 201)
  assert.equal(await stockOf(item.variantId), 12)
  response = await adjust(item.variantId, { delta: -13, reason: 'lost' })
  assert.equal(response.status, 409)
  assert.deepEqual((await response.json()).error, { code: 'stock_below_zero', message: 'On hand cannot go below 0. At most 12 can be removed.', details: { onHand: 12, maxRemovable: 12 } })
  for (const body of [{ delta: 0, reason: 'other' }, { delta: 1.5, reason: 'other' }, { delta: '2', reason: 'other' }, { delta: [2], reason: 'other' }, { delta: { n: 2 }, reason: 'other' }, { delta: 1e15, reason: 'other' }, { delta: 2, reason: 'New stock received' }, { delta: 2, reason: 'restock' }, { delta: 2 }, { delta: 2, reason: 'other', note: 'x'.repeat(201) }, { delta: 2, reason: 'other', note: 5 }, { delta: 2, reason: 'other', note: 'bad\u0000note' }]) {
    assert.equal((await adjust(item.variantId, body)).status, 422, JSON.stringify(body))
  }
  assert.equal(await stockOf(item.variantId), 12)
  assert.deepEqual(await movements(item.variantId), [
    { quantity_change: 10, stock_after: 15, reason: 'received', source: 'inventory', note: 'Supplier delivery #12', admin_id: adminId },
    { quantity_change: -3, stock_after: 12, reason: 'damaged', source: 'inventory', note: null, admin_id: adminId },
  ])
  for (const reason of ['received', 'damaged', 'lost', 'correction', 'other']) assert.equal((await adjust(item.variantId, { delta: 1, reason })).status, 201, reason)
  assert.equal((await adjust('999999', { delta: 1, reason: 'other' })).status, 404)
  const heels = await optioned()
  assert.equal((await adjust(heels.variants.whiteM, { delta: 1, reason: 'other' })).status, 404) // inactive history variant
  assert.equal((await adjust('abc', { delta: 1, reason: 'other' })).status, 422)
})

test('concurrent adjustments serialize: no lost update, no negative stock, one movement per success', async () => {
  const item = await simple({ stock: 5 })
  const twin = await Promise.all([adjust(item.variantId, { delta: -4, reason: 'lost' }), adjust(item.variantId, { delta: -4, reason: 'lost' })])
  assert.deepEqual(twin.map(({ status }) => status).sort(), [201, 409])
  assert.equal(await stockOf(item.variantId), 1)
  const burst = await Promise.all(Array.from({ length: 20 }, () => adjust(item.variantId, { delta: 1, reason: 'received' })))
  assert.ok(burst.every(({ status }) => status === 201))
  assert.equal(await stockOf(item.variantId), 21)
  const history = await movements(item.variantId)
  assert.equal(history.length, 21)
  assert.equal(history.reduce((sum, row) => sum + row.quantity_change, 0), 16)
  assert.deepEqual(history.slice(1).map(({ stock_after }) => stock_after), Array.from({ length: 20 }, (_, index) => index + 2))
})

test('below Reserved needs the narrow acknowledgement; orders never change', async () => {
  const item = await simple({ stock: 5 })
  const orderId = await order(item.productId, item.variantId, 4, 'confirmed')
  const before = await pool.query('SELECT o.*, i.* FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.id = $1', [orderId])
  let response = await adjust(item.variantId, { delta: -2, reason: 'damaged' })
  assert.equal(response.status, 409)
  assert.deepEqual((await response.json()).error.details, { onHand: 5, requestedOnHand: 3, reserved: 4 })
  assert.equal(await stockOf(item.variantId), 5)
  assert.equal((await movements(item.variantId)).length, 0)
  for (const body of [{ delta: -9, reason: 'damaged' }, { delta: -2, reason: 'nope' }, { delta: 0, reason: 'other' }, { delta: -2, reason: 'other', note: 7 }, { delta: -2, reason: 'other', acknowledgeStockBelowReserved: 'yes' }, { delta: -2, reason: 'other', force: true }]) {
    const attempt = await adjust(item.variantId, { acknowledgeStockBelowReserved: true, ...body })
    const { code } = (await attempt.json()).error
    assert.ok([409, 422].includes(attempt.status) && code !== 'stock_below_reserved', `${JSON.stringify(body)} → ${attempt.status} ${code}`)
  }
  assert.equal(await stockOf(item.variantId), 5)
  assert.equal((await request('POST', `/inventory/${item.variantId}/adjustments`, { body: { delta: -2, reason: 'damaged', acknowledgeStockBelowReserved: true }, session: null })).status, 401)
  response = await adjust(item.variantId, { delta: -2, reason: 'damaged', acknowledgeStockBelowReserved: true })
  assert.equal(response.status, 201)
  const row = (await response.json()).item
  assert.deepEqual([row.onHand, row.reserved, row.available, row.stockState], [3, 4, 0, 'out_of_stock'])
  assert.deepEqual((await pool.query('SELECT o.*, i.* FROM orders o JOIN order_items i ON i.order_id = o.id WHERE o.id = $1', [orderId])).rows, before.rows)
  assert.equal((await adjust(item.variantId, { delta: 1, reason: 'received' })).status, 201) // restocking while still short needs no acknowledgement
  assert.equal(await stockOf(item.variantId), 4)
})

test('thresholds are explicit (none, 0 or a number), never defaulted, and only change the state', async () => {
  const item = await simple({ stock: 5 })
  const setTo = (threshold) => request('PATCH', `/inventory/${item.variantId}/threshold`, { body: { threshold } })
  const state = async () => (await getJson('/inventory')).items[0]
  assert.deepEqual([(await state()).threshold, (await state()).stockState], [null, 'in_stock'])
  assert.equal((await setTo(2)).status, 200)
  const expected = { 0: 'out_of_stock', 1: 'low_stock', 2: 'low_stock', 3: 'in_stock' }
  for (const [stock, stockState] of Object.entries(expected)) {
    await pool.query('UPDATE product_variants SET stock=$2 WHERE id=$1', [item.variantId, Number(stock)])
    assert.equal((await state()).stockState, stockState, `available ${stock}`)
  }
  await pool.query('UPDATE product_variants SET stock=1 WHERE id=$1', [item.variantId])
  assert.equal((await (await setTo(0)).json()).item.stockState, 'in_stock')
  assert.equal((await state()).threshold, 0)
  assert.equal((await (await setTo(null)).json()).item.threshold, null)
  for (const threshold of [-1, 1.5, 1000, '2', { n: 2 }, [2], true]) assert.equal((await setTo(threshold)).status, 422, JSON.stringify(threshold))
  assert.equal((await request('PATCH', `/inventory/${item.variantId}/threshold`, { body: {} })).status, 422)
  assert.equal((await request('PATCH', `/inventory/${item.variantId}/threshold`, { body: { threshold: 2, stock: 99 } })).status, 422)
  assert.equal(await stockOf(item.variantId), 1)
  assert.deepEqual(await movements(item.variantId), [])
})

test('history is newest first, readable, paginated, and immutable', async () => {
  const item = await simple({ stock: 5 })
  await adjust(item.variantId, { delta: 3, reason: 'received', note: 'First' })
  await adjust(item.variantId, { delta: -1, reason: 'damaged', note: '<b>Second</b>' })
  await adjust(item.variantId, { delta: -2, reason: 'correction' })
  const history = await getJson(`/inventory/${item.variantId}/movements`)
  assert.deepEqual(history.items.map(({ change, stockAfter, reason, source, note, by, orderNumber }) => ({ change, stockAfter, reason, source, note, by, orderNumber })), [
    { change: -2, stockAfter: 5, reason: 'correction', source: 'inventory', note: null, by: 'Inventory Admin', orderNumber: null },
    { change: -1, stockAfter: 7, reason: 'damaged', source: 'inventory', note: '<b>Second</b>', by: 'Inventory Admin', orderNumber: null },
    { change: 3, stockAfter: 8, reason: 'received', source: 'inventory', note: 'First', by: 'Inventory Admin', orderNumber: null },
  ])
  assert.ok(history.items.every(({ at }) => !Number.isNaN(Date.parse(at))))
  assert.deepEqual((await getJson(`/inventory/${item.variantId}/movements?pageSize=1&page=3`)).items.map(({ change }) => change), [3])
  assert.equal((await request('GET', '/inventory/999999/movements')).status, 404)
  const [row] = (await pool.query('SELECT id FROM stock_movements WHERE variant_id=$1 LIMIT 1', [item.variantId])).rows
  await expectPgError(pool.query('UPDATE stock_movements SET quantity_change=99 WHERE id=$1', [row.id]), '55000')
  await expectPgError(pool.query('DELETE FROM stock_movements WHERE id=$1', [row.id]), '55000')
  for (const method of ['PUT', 'PATCH', 'DELETE']) assert.equal((await request(method, `/inventory/${item.variantId}/movements`, { body: method === 'DELETE' ? undefined : {} })).status, 404)
})

test('Restock needed counts out-of-stock Variants (SKUs), never Products', async () => {
  const a = await optioned({ name: 'A', sku: 'A' })
  await pool.query('UPDATE product_variants SET stock=0 WHERE id=$1', [a.variants.blackS]) // A: Black/S and Black/M out
  const b = await simple({ name: 'B', sku: 'B-1', stock: 0 })
  await simple({ name: 'C', sku: 'C-1', stock: 3 })
  const reservedOut = await simple({ name: 'D', sku: 'D-1', stock: 2 })
  await order(reservedOut.productId, reservedOut.variantId, 2, 'confirmed') // on hand but nothing available
  await pool.query('UPDATE product_variants SET stock=0 WHERE id=$1', [a.variants.whiteM]) // inactive: not counted
  const { summary } = await getJson('/inventory/summary')
  assert.equal(summary.restockNeeded, 4)
  assert.deepEqual(summary, { all: 6, inStock: 2, lowStock: 0, outOfStock: 4, restockNeeded: 4 })
  void b
})

test('Product Editor: a new Variant’s entered stock is logged like any editor change, atomically and once', async () => {
  const references = await productReferences(pool)
  const create = await request('POST', '/products', { body: draftProduct(references) })
  const product = (await create.json()).product
  const base = { name: 'Editor', description: null, productSku: 'EDIT-1', categoryId: references.categoryId, brandId: references.brandId, basePriceCents: 5000, salePriceCents: null, isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, media: [], acknowledgeStockBelowReserved: false }
  const options = [{ id: null, key: 'size', name: 'Size', position: 1, isActive: true, values: ['s', 'm', 'l'].map((key, index) => ({ id: null, key, label: key.toUpperCase(), position: index + 1, isActive: true, priceAdjustmentCents: 0 })) }]
  const variant = (key, sku, onHand) => ({ id: null, key, valueKeys: [key], sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand, threshold: null, mediaKey: null, isActive: true })
  const failing = await request('PUT', `/products/${product.id}`, { body: { ...base, options, variants: [variant('s', 'EDIT-S', 4), variant('m', 'EDIT-S', 2), variant('l', 'EDIT-L', 1)] } })
  assert.equal(failing.status, 409) // duplicate SKU: the whole save rolls back
  assert.equal((await one('SELECT count(*)::int AS count FROM stock_movements')).count, 0)
  assert.equal((await one('SELECT count(*)::int AS count FROM product_variants WHERE product_id=$1', [product.id])).count, 1)
  const saved = await request('PUT', `/products/${product.id}`, { body: { ...base, options, variants: [variant('s', 'EDIT-S', 4), variant('m', 'EDIT-M', 0), variant('l', 'EDIT-L', null)] } })
  assert.equal(saved.status, 200)
  const dto = (await saved.json()).product
  const bySku = Object.fromEntries(dto.variants.map((item) => [item.sku, item]))
  assert.deepEqual(await movements(bySku['EDIT-S'].id), [{ quantity_change: 4, stock_after: 4, reason: 'correction', source: 'product_editor', note: null, admin_id: adminId }])
  assert.deepEqual(await movements(bySku['EDIT-M'].id), []) // entered as 0: nothing moved
  assert.deepEqual(await movements(bySku['EDIT-L'].id), []) // left blank: nothing entered
  const values = new Map(dto.options[0].values.map((value) => [value.label.toLowerCase(), value]))
  const again = {
    ...base, options: dto.options.map((option) => ({ id: option.id, key: option.key, name: option.name, position: option.position, isActive: option.isActive, values: option.values.map(({ id: valueId, key, label, position, isActive, priceAdjustmentCents }) => ({ id: valueId, key, label, position, isActive, priceAdjustmentCents })) })),
    variants: dto.variants.filter(({ isActive }) => isActive).map((item) => ({ id: item.id, key: item.key, valueKeys: item.valueIds.map((valueId) => [...values.values()].find(({ id: candidate }) => candidate === valueId).key), sku: item.sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand: item.onHand, threshold: null, mediaKey: null, isActive: true })),
  }
  assert.equal((await request('PUT', `/products/${product.id}`, { body: again })).status, 200)
  assert.equal((await request('PUT', `/products/${product.id}`, { body: { ...again, name: 'Renamed' } })).status, 200)
  assert.equal((await movements(bySku['EDIT-S'].id)).length, 1) // unchanged saves add nothing
  const edited = { ...again, variants: again.variants.map((item) => item.sku === 'EDIT-S' ? { ...item, onHand: 6 } : item) }
  assert.equal((await request('PUT', `/products/${product.id}`, { body: edited })).status, 200)
  assert.deepEqual((await movements(bySku['EDIT-S'].id)).map(({ quantity_change, stock_after }) => [quantity_change, stock_after]), [[4, 4], [2, 6]])
})

test('Product Editor and Inventory share one stock, one derivation, one history', async () => {
  const references = await productReferences(pool)
  const create = await request('POST', '/products', { body: draftProduct(references) })
  const product = (await create.json()).product
  const body = (onHand) => ({ name: 'Shared', description: null, productSku: 'SHARED-1', categoryId: references.categoryId, brandId: references.brandId, basePriceCents: 5000, salePriceCents: null, isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [], variants: [{ id: product.variants[0].id, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand, threshold: 3, mediaKey: null, isActive: true }], acknowledgeStockBelowReserved: false })
  assert.equal((await request('PUT', `/products/${product.id}`, { body: body(5) })).status, 200)
  const variantId = product.variants[0].id
  await order(product.id, variantId, 3)
  assert.equal((await adjust(variantId, { delta: 2, reason: 'received' })).status, 201)
  const editor = (await getJson(`/products/${product.id}`)).product.variants[0]
  const inventory = (await getJson('/inventory')).items[0]
  assert.deepEqual([editor.onHand, editor.reserved, editor.available, editor.stockState], [inventory.onHand, inventory.reserved, inventory.available, inventory.stockState])
  assert.deepEqual([inventory.onHand, inventory.reserved, inventory.available, inventory.stockState], [7, 3, 4, 'in_stock'])
  assert.equal((await request('PUT', `/products/${product.id}`, { body: body(2) })).status, 409) // the same below-Reserved rule
  assert.equal((await adjust(variantId, { delta: -5, reason: 'lost' })).status, 409)
  assert.equal((await request('PUT', `/products/${product.id}`, { body: { ...body(2), acknowledgeStockBelowReserved: true } })).status, 200)
  assert.equal((await request('PUT', `/products/${product.id}`, { body: { ...body(2), name: 'Unrelated edit' } })).status, 200) // unchanged stock: no new prompt
  const history = (await getJson(`/inventory/${variantId}/movements`)).items.map(({ change, stockAfter, source }) => [change, stockAfter, source])
  assert.deepEqual(history, [[-5, 2, 'product_editor'], [2, 7, 'inventory'], [5, 5, 'product_editor']])
})
