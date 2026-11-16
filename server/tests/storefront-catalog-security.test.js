import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createStorefrontProductService } from '../services/storefrontProductService.js'
import { resetTestDatabase } from './database.js'

// Step 4E Gate 4: adversarial review of the public Storefront Catalog API.
const silent = { error() {} }
let pool, server, baseUrl, config
const get = (path, options) => fetch(`${baseUrl}${path}`, options)
const json = (path) => get(path).then((response) => response.json())
const slugs = async (query) => (await json(`/api/v1/storefront/products${query}`)).products.map(({ slug }) => slug)
const id = async (sql, params) => String((await pool.query(sql, params)).rows[0].id)

const category = (name, slug, parentId = null, active = true) => id('INSERT INTO categories(parent_id,name,slug,position,is_active) VALUES($1,$2,$3,1,$4) RETURNING id', [parentId, name, slug, active])
const brand = (name, slug, active = true) => id('INSERT INTO brands(name,slug,position,is_active) VALUES($1,$2,1,$3) RETURNING id', [name, slug, active])
async function product({ name, slug, status = 'active', brandId = null, categoryId = null, price = 1000, sale = null, best = false, kd = null, stock = 5, threshold = null, description = 'Description' }) {
  const productId = await id('INSERT INTO products(status,name,slug,sku,description,brand_id,category_id,base_price_cents,base_sale_price_cents,is_best_seller,kd_position) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id', [status, name, slug, `${slug.toUpperCase().slice(0, 20)}-P`, description, brandId, categoryId, price, sale, best, kd])
  const variantId = await id("INSERT INTO product_variants(product_id,combination_key,stock,low_stock_threshold,is_active) VALUES($1,'',$2,$3,true) RETURNING id", [productId, stock, threshold])
  return { id: productId, variantId }
}
async function photo(productId, key, { position = 1, archived = false, alt = null } = {}) {
  const fileId = await id("INSERT INTO media_files(storage_key,original_filename,content_type,byte_size) VALUES($1,$2,'image/png',10) RETURNING id", [key, `${key}.png`])
  return id('INSERT INTO product_media(product_id,media_file_id,alt_text,position,archived_at) VALUES($1,$2,$3,$4,CASE WHEN $5 THEN now() END) RETURNING id', [productId, fileId, alt, position, archived])
}
let orderSequence = 0
async function reserve(productId, variantId, quantity, status = 'pending_confirmation') {
  orderSequence += 1
  const tracking = `SF-SEC${'ABCDEFGHJK'[orderSequence % 10]}${'ABCDEFGHJK'[Math.floor(orderSequence / 10) % 10]}${'ABCDEFGHJK'[Math.floor(orderSequence / 100) % 10]}`.slice(0, 9)
  const order = await id(`INSERT INTO orders(tracking_id,checkout_key,status,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
    VALUES($1,$2,$3,'Private Customer','private@example.com','+96171234567','inside_beirut','Beirut','Secret Street',1000,0,1000,now()) RETURNING id`, [tracking, `10000000-0000-4000-8000-${String(orderSequence).padStart(12, '0')}`, status])
  await pool.query("INSERT INTO order_items(order_id,line_number,product_id,variant_id,product_name,sku,quantity,unit_price_cents) VALUES($1,1,$2,$3,'Snapshot','SNAP-SKU',$4,1000)", [order, productId, variantId, quantity])
}

/** An option Product: Color (Black +500 | White) x Size (S | M +100), one sold-out cheapest variant, overrides, history. */
async function optionProduct(slug = 'heels') {
  const item = await product({ name: 'Heels', slug, price: 5000, sale: null, stock: 0 })
  await pool.query('UPDATE product_variants SET is_active=false WHERE id=$1', [item.variantId])
  const main = await photo(item.id, `${slug}-main`)
  const black = await photo(item.id, `${slug}-black`, { position: 2, alt: 'Black heels' })
  const archived = await photo(item.id, `${slug}-old`, { position: 3, archived: true })
  const option = (name, position, active = true) => id('INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,$2,$3,$4) RETURNING id', [item.id, name, position, active])
  const value = (optionId, label, position, adjustment = 0, active = true) => id('INSERT INTO product_option_values(option_id,label,position,price_adjustment_cents,is_active) VALUES($1,$2,$3,$4,$5) RETURNING id', [optionId, label, position, adjustment, active])
  const color = await option('Color', 1); const size = await option('Size', 2)
  const values = { black: await value(color, 'Black', 1, 500), white: await value(color, 'White', 2), s: await value(size, 'S', 1), m: await value(size, 'M', 2, 100) }
  const variant = async (key, [first, second], { sku, stock, price = null, sale = null, mediaId = null, active = true }) => {
    const variantId = await id('INSERT INTO product_variants(product_id,combination_key,sku,price_cents,sale_price_cents,stock,media_id,is_active) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id', [item.id, key, sku, price, sale, stock, mediaId, active])
    await pool.query('INSERT INTO variant_option_values(product_id,variant_id,option_id,option_value_id) VALUES($1,$2,$3,$4),($1,$2,$5,$6)', [item.id, variantId, color, first, size, second])
    return variantId
  }
  const variants = {
    blackS: await variant('bs', [values.black, values.s], { sku: `${slug}-BS`, stock: 5, price: 6000, sale: 5500, mediaId: black }),
    blackM: await variant('bm', [values.black, values.m], { sku: `${slug}-BM`, stock: 2 }),
    whiteS: await variant('ws', [values.white, values.s], { sku: `${slug}-WS`, stock: 0 }),
    whiteM: await variant('wm', [values.white, values.m], { sku: `${slug}-WM`, stock: 1, sale: 4900 }),
  }
  const oldOption = await option('Strap', 3, false)
  await value(oldOption, 'Retired', 1, 0, false)
  return { ...item, media: { main, black, archived }, options: { color, size }, values, variants }
}

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  const app = createApp({ db: pool, config, logger: silent })
  server = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})
beforeEach(async () => { await resetTestDatabase(pool); orderSequence = 0 })
after(async () => { await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))); await pool.end() })

test('public routes need no Admin session, ignore credentials, and have no mutation verbs', async () => {
  const item = await product({ name: 'Public', slug: 'public' })
  for (const headers of [{}, { Cookie: 'sf_admin=forged' }, { Authorization: 'Bearer forged' }]) {
    assert.equal((await get('/api/v1/storefront/products', { headers })).status, 200)
    assert.equal((await get('/api/v1/storefront/products/public', { headers })).status, 200)
  }
  for (const path of ['/api/v1/storefront/products', '/api/v1/storefront/products/public', `/api/v1/storefront/products/${item.id}`]) {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await get(path, { method, headers: { 'Content-Type': 'application/json', Origin: config.appOrigin }, body: method === 'DELETE' ? undefined : JSON.stringify({ name: 'Hacked', status: 'draft', basePriceCents: 1 }) })
      assert.equal(response.status, 404, `${method} ${path}`)
    }
  }
  const row = (await pool.query('SELECT name, status, base_price_cents FROM products WHERE id=$1', [item.id])).rows[0]
  assert.deepEqual(row, { name: 'Public', status: 'active', base_price_cents: 1000 })
})

test('Draft, Archived and unknown slugs are indistinguishable 404s; only Active is listed', async () => {
  await product({ name: 'Active', slug: 'active' })
  await product({ name: 'Draft Secret', slug: 'draft', status: 'draft' })
  await product({ name: 'Archived Secret', slug: 'archived', status: 'archived' })
  assert.deepEqual(await slugs(''), ['active'])
  assert.deepEqual(await slugs('?search=secret'), [])
  const answers = []
  for (const slug of ['draft', 'archived', 'never-existed']) {
    const response = await get(`/api/v1/storefront/products/${slug}`)
    answers.push({ status: response.status, type: response.headers.get('content-type'), body: await response.text() })
  }
  assert.equal(new Set(answers.map((answer) => JSON.stringify(answer))).size, 1)
  assert.equal(answers[0].status, 404)
  assert.doesNotMatch(answers[0].body, /draft|archived|secret|status/i)
})

const LIST_KEYS = ['availableQuantity', 'brand', 'category', 'hasOptions', 'id', 'isBestSeller', 'isKdRecommendation', 'kdRecommendationOrder', 'name', 'price', 'primaryImage', 'sellableVariantId', 'slug', 'stockState']
const DETAIL_KEYS = ['availableQuantity', 'brand', 'category', 'description', 'id', 'isBestSeller', 'isKdRecommendation', 'kdRecommendationOrder', 'media', 'name', 'options', 'price', 'sellableVariantId', 'slug', 'stockState', 'variants']
const NESTED = {
  brand: ['id', 'name', 'slug'], category: ['id', 'name', 'slug'], primaryImage: ['alt', 'id', 'url'], media: ['alt', 'id', 'url'],
  price: ['currentCents', 'from', 'regularCents', 'saleCents'], options: ['id', 'name', 'values'], values: ['id', 'image', 'label'],
  variants: ['availableQuantity', 'id', 'isAvailable', 'mediaId', 'optionValueIds', 'price', 'stockState'],
}
function assertKeys(value, allowed, path) {
  assert.deepEqual(Object.keys(value).sort(), [...allowed].sort(), path)
  for (const [key, child] of Object.entries(value)) {
    if (child === null || typeof child !== 'object' || key === 'optionValueIds') continue
    const nested = key === 'price' && path.includes('variants') ? ['currentCents', 'regularCents', 'saleCents'] : NESTED[key]
    for (const [index, item] of (Array.isArray(child) ? child : [child]).entries()) assertKeys(item, nested, `${path}.${key}[${index}]`)
  }
}

test('list and PDP DTOs are exact allowlists with no Admin, stock, SKU, order, history or storage data', async () => {
  const brandId = await brand('Brand', 'brand'); const categoryId = await category('Bags', 'bags')
  const heels = await optionProduct()
  await pool.query('UPDATE products SET brand_id=$2, category_id=$3, is_best_seller=true WHERE id=$1', [heels.id, brandId, categoryId])
  await reserve(heels.id, heels.variants.blackS, 2)
  await pool.query('UPDATE product_variants SET low_stock_threshold=4 WHERE id=$1', [heels.variants.blackS])
  const list = (await json('/api/v1/storefront/products')).products
  const detail = (await json('/api/v1/storefront/products/heels')).product
  for (const card of list) assertKeys(card, LIST_KEYS, 'list')
  assertKeys(detail, DETAIL_KEYS, 'detail')
  const text = JSON.stringify({ list, detail })
  assert.doesNotMatch(text, /heels-(BS|BM|WS|WM)|HEELS-P|sku|onHand|reserved|threshold|status|archived|Strap|Retired|Private Customer|private@|Secret Street|SNAP|storage|uploads|[A-Z]:\\|\.png"/i)
  assert.ok(!detail.media.some(({ id }) => id === heels.media.archived), 'archived Media association listed')
  assert.deepEqual(detail.variants.map(({ id }) => id).sort(), Object.values(heels.variants).sort())
  assert.ok(detail.media.every(({ url }) => /^\/media\/heels-(main|black)$/.test(url)))
  const blackS = detail.variants.find(({ id }) => id === heels.variants.blackS)
  assert.deepEqual([blackS.availableQuantity, blackS.stockState], [3, 'low_stock']) // on hand 5, reserved 2
})

test('pricing is exact integer cents from the server for every precedence rule, and From counts sold-out variants', async () => {
  const simple = await product({ name: 'Base Sale', slug: 'base-sale', price: 4999, sale: 3999 })
  const plain = await product({ name: 'Plain', slug: 'plain', price: 2500 })
  const heels = await optionProduct()
  const detail = (await json('/api/v1/storefront/products/heels')).product
  const price = (key) => detail.variants.find(({ id }) => id === heels.variants[key]).price
  assert.deepEqual(price('blackS'), { regularCents: 6000, saleCents: 5500, currentCents: 5500 }) // variant regular + sale overrides
  assert.deepEqual(price('blackM'), { regularCents: 5600, saleCents: null, currentCents: 5600 }) // base + 500 + 100
  assert.deepEqual(price('whiteS'), { regularCents: 5000, saleCents: null, currentCents: 5000 }) // base, sold out
  assert.deepEqual(price('whiteM'), { regularCents: 5100, saleCents: 4900, currentCents: 4900 }) // base + 100, variant sale
  assert.deepEqual(detail.price, { regularCents: 5000, saleCents: 4900, currentCents: 4900, from: true })
  const cards = Object.fromEntries((await json('/api/v1/storefront/products')).products.map((card) => [card.slug, card.price]))
  assert.deepEqual(cards['base-sale'], { regularCents: 4999, saleCents: 3999, currentCents: 3999, from: false })
  assert.deepEqual(cards.plain, { regularCents: 2500, saleCents: null, currentCents: 2500, from: false })
  assert.deepEqual(cards.heels, detail.price)
  // Sold-out White/S (5000) is still the "From" regular price: From counts every active variant.
  await pool.query('UPDATE product_variants SET sale_price_cents=NULL WHERE id=$1', [heels.variants.whiteM])
  assert.deepEqual((await json('/api/v1/storefront/products/heels')).product.price, { regularCents: 5000, saleCents: 5500, currentCents: 5000, from: true })
  const numbers = JSON.stringify(await json('/api/v1/storefront/products')).match(/Cents":-?[\d.]+/g)
  assert.ok(numbers.every((value) => Number.isInteger(Number(value.split(':')[1]))))
  void simple; void plain
})

test('a sold-out Active product stays Active and public; KD drops it, Best Seller keeps it', async () => {
  const item = await product({ name: 'Sell Out', slug: 'sell-out', best: true, kd: 1, stock: 2 })
  await reserve(item.id, item.variantId, 2, 'confirmed')
  const card = (await json('/api/v1/storefront/products')).products[0]
  assert.deepEqual([card.availableQuantity, card.stockState, card.isBestSeller, card.isKdRecommendation], [0, 'out_of_stock', true, true])
  assert.equal((await pool.query('SELECT status FROM products WHERE id=$1', [item.id])).rows[0].status, 'active')
  const detail = (await json('/api/v1/storefront/products/sell-out')).product
  assert.deepEqual([detail.variants[0].isAvailable, detail.variants[0].availableQuantity], [false, 0])
})

test('variant Media can only point at the product’s own active public Media', async () => {
  const heels = await optionProduct()
  const other = await optionProduct('boots')
  await pool.query('UPDATE product_variants SET media_id=$2 WHERE id=$1', [heels.variants.blackM, heels.media.archived])
  await assert.rejects(pool.query('UPDATE product_variants SET media_id=$2 WHERE id=$1', [heels.variants.whiteM, other.media.black]))
  const detail = (await json('/api/v1/storefront/products/heels')).product
  const media = new Set(detail.media.map(({ id }) => id))
  assert.equal(detail.variants.find(({ id }) => id === heels.variants.blackS).mediaId, heels.media.black)
  assert.equal(detail.variants.find(({ id }) => id === heels.variants.blackM).mediaId, null)
  assert.ok(detail.variants.every(({ mediaId }) => mediaId === null || media.has(mediaId)))
})

test('hostile slugs are rejected or not found safely, never echoed', async () => {
  await product({ name: 'Real', slug: 'real' })
  const hostile = ['..%2F..%2Fetc%2Fpasswd', '%2e%2e%2fadmin', '<script>alert(1)<%2Fscript>', "real'%20OR%201=1--", 'real;DROP%20TABLE%20products', 'a'.repeat(101), '%E2%80%AEreal', 'r%C3%A9al', 'real%00', 'real%5Cadmin', 'REAL', 'real-', '-real', 'real--x']
  for (const slug of hostile) {
    const response = await get(`/api/v1/storefront/products/${slug}`)
    const body = await response.text()
    assert.ok([404, 422].includes(response.status), `${slug}: ${response.status}`)
    assert.doesNotMatch(body, /passwd|script|DROP|admin|SELECT|postgres|stack/i, slug)
  }
  assert.equal((await get('/api/v1/storefront/products/real')).status, 200)
  assert.equal((await pool.query("SELECT to_regclass('public.products') AS name")).rows[0].name, 'products')
})

test('hostile search is data: quotes, SQL, HTML, Unicode, literal wildcards, the 100-character boundary', async () => {
  await product({ name: 'Rose 50% Tote', slug: 'rose' })
  await product({ name: 'Plain_Bag', slug: 'plain' })
  await product({ name: 'Café Clutch', slug: 'cafe' })
  await product({ name: 'Hidden 50% Draft', slug: 'hidden', status: 'draft' })
  for (const search of ["' OR '1'='1", '"; DROP TABLE products; --', '<img src=x onerror=alert(1)>', '\\', 'zzz']) assert.deepEqual(await slugs(`?search=${encodeURIComponent(search)}`), [], search)
  assert.deepEqual(await slugs(`?search=${encodeURIComponent('%')}`), ['rose'])
  assert.deepEqual(await slugs(`?search=${encodeURIComponent('50%')}`), ['rose'])
  assert.deepEqual(await slugs(`?search=${encodeURIComponent('_')}`), ['plain'])
  assert.deepEqual(await slugs(`?search=${encodeURIComponent('café')}`), ['cafe'])
  assert.equal((await get(`/api/v1/storefront/products?search=${'a'.repeat(100)}`)).status, 200)
  assert.equal((await get(`/api/v1/storefront/products?search=${'a'.repeat(101)}`)).status, 422)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM products')).rows[0].count, 4)
})

test('filters accept only real slugs and allowlisted sorts; hidden Categories and archived Brands never return', async () => {
  const bags = await category('Bags', 'bags'); const totes = await category('Totes', 'totes', bags)
  const hiddenParent = await category('Hidden', 'hidden', null, false); const underHidden = await category('Under', 'under', hiddenParent)
  const visible = await brand('Visible', 'visible'); const archived = await brand('Archived Brand', 'gone', false)
  await product({ name: 'Child', slug: 'child', categoryId: totes, brandId: visible, price: 3000 })
  await product({ name: 'Parent', slug: 'parent', categoryId: bags, brandId: archived, price: 1000 })
  await product({ name: 'Buried', slug: 'buried', categoryId: underHidden, brandId: visible, price: 2000 })
  assert.deepEqual(await slugs('?category=bags'), ['child', 'parent'])
  assert.deepEqual(await slugs('?category=hidden'), [])
  assert.deepEqual(await slugs('?category=under'), [])
  assert.deepEqual(await slugs('?category=unknown'), [])
  assert.deepEqual(await slugs('?brand=gone'), [])
  assert.deepEqual(await slugs('?brand=visible'), ['child', 'buried'])
  assert.deepEqual(await slugs(`?search=${encodeURIComponent('archived brand')}`), [])
  assert.deepEqual(await slugs(`?search=${encodeURIComponent('hidden')}`), [])
  const parent = (await json('/api/v1/storefront/products/parent')).product
  const buried = (await json('/api/v1/storefront/products/buried')).product
  assert.deepEqual([parent.brand, buried.category], [null, null])
  assert.deepEqual(await slugs(''), ['child', 'parent', 'buried'])
  assert.deepEqual(await slugs('?sort=price-asc'), ['parent', 'buried', 'child'])
  assert.deepEqual(await slugs('?sort=price-desc'), ['child', 'buried', 'parent'])
  for (const query of ['sort=id;DROP', 'sort=price_asc', 'sort=name', "category='or'1'='1", 'category=Bags', 'brand=a%20b', 'category=a&category=b', 'limit=0', 'limit=13', 'limit=1&limit=2', 'status=draft']) {
    const response = await get(`/api/v1/storefront/products?${query}`)
    assert.equal(response.status, 422, query)
    assert.doesNotMatch(await response.text(), /DROP|SELECT|draft|postgres/i)
  }
})

test('the public list issues a fixed number of queries whatever the catalogue size (no N+1)', async () => {
  const counted = (db) => { let count = 0; return { db: { query: (...args) => { count += 1; return db.query(...args) } }, count: () => count } }
  const one = await optionProduct('first')
  void one
  let probe = counted(pool)
  await createStorefrontProductService(probe.db).list({ category: '', brand: '', sort: '', search: '' })
  const small = probe.count()
  for (let index = 0; index < 12; index += 1) await optionProduct(`bulk-${index}`)
  probe = counted(pool)
  const { products } = await createStorefrontProductService(probe.db).list({ category: '', brand: '', sort: 'price-asc', search: 'heels' })
  assert.equal(products.length, 13)
  assert.equal(probe.count(), small)
  assert.ok(small <= 6, `queries: ${small}`)
})

test('a PDP read is one snapshot even when Options, Values and Variants change mid-read', async () => {
  const heels = await optionProduct()
  const actual = await pool.connect(); let changed = false
  const client = {
    async query(sql, params) {
      const result = await actual.query(sql, params)
      if (!changed && sql.includes('FROM product_options')) {
        changed = true
        await pool.query('UPDATE product_option_values SET is_active=false WHERE id=$1', [heels.values.white])
        await pool.query('UPDATE product_variants SET is_active=false WHERE id = ANY($1::bigint[])', [[heels.variants.whiteS, heels.variants.whiteM]])
        await pool.query("UPDATE product_options SET name='Colour' WHERE id=$1", [heels.options.color])
        await pool.query('UPDATE product_variants SET price_cents=9900 WHERE id=$1', [heels.variants.blackM])
      }
      return result
    },
    release() { actual.release() },
  }
  const detail = await createStorefrontProductService({ async connect() { return client } }).get('heels')
  assert.equal(detail.options[0].name, 'Color')
  assert.deepEqual(detail.options[0].values.map(({ label }) => label), ['Black', 'White'])
  assert.equal(detail.variants.length, 4)
  assert.equal(detail.variants.find(({ id }) => id === heels.variants.blackM).price.regularCents, 5600)
  const valueIds = new Set(detail.options.flatMap(({ values }) => values.map(({ id }) => id)))
  assert.ok(detail.variants.every(({ optionValueIds }) => optionValueIds.length === 2 && optionValueIds.every((value) => valueIds.has(value))))
  const fresh = (await json('/api/v1/storefront/products/heels')).product
  assert.deepEqual([fresh.options[0].name, fresh.options[0].values.length, fresh.variants.length], ['Colour', 1, 2])
})

test('database failures on either public route leak nothing internal', async () => {
  const failure = new Error(`relation "sku_registry" violates constraint "products_status_check" at C:\\Dev\\special-finds\\server\\db ${process.env.DATABASE_URL}`)
  failure.code = '23514'
  const failing = createApp({ db: { async query() { throw failure }, async connect() { throw failure } }, config, logger: silent })
  const listener = await new Promise((resolve, reject) => { const running = failing.listen(0, '127.0.0.1', () => resolve(running)); running.once('error', reject) })
  try {
    for (const path of ['/api/v1/storefront/products', '/api/v1/storefront/products/anything']) {
      const response = await fetch(`http://127.0.0.1:${listener.address().port}${path}`)
      const body = await response.text()
      assert.equal(response.status, 500)
      assert.deepEqual(JSON.parse(body), { error: { code: 'internal_error', message: 'An unexpected error occurred.' } })
      assert.doesNotMatch(body, /sku_registry|constraint|status|postgres|DATABASE|Dev|stack|at /i)
    }
  } finally {
    await new Promise((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())))
  }
})
