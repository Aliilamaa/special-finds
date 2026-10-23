import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { resetTestDatabase } from './database.js'
import { ApiError } from '../../src/api/client.js'
import { getStorefrontProductBySlug, getStorefrontProducts } from '../../src/api/products.js'
import { cartReducer, cartSnapshot } from '../../src/cart/cart.js'
import { findVariant, initialSelection, kdRecommendations, optionValueState, variantImageIndex } from '../../src/utils/catalog.js'

// Step 4E Gate 2: the storefront's own API helpers and catalogue/cart rules
// against the real public Product API (test database), so the UI's reading of
// the contract is checked end to end, not only against hand-written fixtures.

const silent = { error() {} }
const originalFetch = globalThis.fetch
let pool, server, baseUrl

const one = async (sql, params) => (await pool.query(sql, params)).rows[0].id
const category = (name, slug, parentId = null) => one('INSERT INTO categories(parent_id,name,slug,position,is_active) VALUES($1,$2,$3,1,true) RETURNING id', [parentId, name, slug])
const brand = (name, slug) => one('INSERT INTO brands(name,slug,position,is_active) VALUES($1,$2,1,true) RETURNING id', [name, slug])
async function product({ name, slug, status = 'active', brandId = null, categoryId = null, price = 1000, sale = null, best = false, kd = null, stock = 5, threshold = null }) {
  const id = await one('INSERT INTO products(status,name,slug,sku,description,brand_id,category_id,base_price_cents,base_sale_price_cents,is_best_seller,kd_position) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id', [status, name, slug, `${slug.toUpperCase()}-P`, 'Description', brandId, categoryId, price, sale, best, kd])
  const variantId = await one("INSERT INTO product_variants(product_id,combination_key,stock,low_stock_threshold,is_active) VALUES($1,'',$2,$3,true) RETURNING id", [id, stock, threshold])
  return { id: String(id), variantId: String(variantId) }
}
async function photo(productId, key, position) {
  const fileId = await one("INSERT INTO media_files(storage_key,original_filename,content_type,byte_size) VALUES($1,$2,'image/png',10) RETURNING id", [key, `${key}.png`])
  return String(await one('INSERT INTO product_media(product_id,media_file_id,alt_text,position) VALUES($1,$2,$3,$4) RETURNING id', [productId, fileId, position === 1 ? null : `Alt ${key}`, position]))
}

before(async () => {
  const config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  const app = createApp({ db: pool, config, logger: silent })
  server = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  baseUrl = `http://127.0.0.1:${server.address().port}`
  // The frontend client calls same-origin paths ("/api/v1/…"), as it does behind Vite's proxy.
  globalThis.fetch = (url, options) => originalFetch(new URL(url, baseUrl), options)
})
beforeEach(async () => resetTestDatabase(pool))
after(async () => {
  globalThis.fetch = originalFetch
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  await pool.end()
})

test('an empty catalogue is an empty success, and private or unknown Products are a plain 404', async () => {
  assert.deepEqual(await getStorefrontProducts({}), { products: [] })
  await product({ name: 'Draft', slug: 'draft', status: 'draft' })
  await product({ name: 'Archived', slug: 'archived', status: 'archived' })
  assert.deepEqual(await getStorefrontProducts({}), { products: [] })
  for (const slug of ['draft', 'archived', 'missing']) {
    await assert.rejects(getStorefrontProductBySlug(slug), (error) =>
      error instanceof ApiError && error.status === 404 && error.message === 'Product not found.')
  }
  // Upper case is not a canonical API path (security sweep T-B08), so it is a plain 404 before validation.
  await assert.rejects(getStorefrontProductBySlug('Not-A-Slug'), (error) => error instanceof ApiError && error.status === 404)
  await assert.rejects(getStorefrontProductBySlug('not--a-slug-'), (error) => error instanceof ApiError && error.status === 422)
})

test('Shop params: parent Category includes descendants, Brand by slug, both price sorts, every-word search, zero results', async () => {
  const bags = await category('Bags', 'bags')
  const totes = await category('Totes', 'totes', bags)
  const shoes = await category('Shoes', 'shoes')
  const brandOne = await brand('Brand One', 'brand-one')
  const brandTwo = await brand('Brand Two', 'brand-two')
  await product({ name: 'Alpha Tote', slug: 'alpha', categoryId: totes, brandId: brandOne, price: 3000 })
  await product({ name: 'Beta Bag', slug: 'beta', categoryId: bags, brandId: brandTwo, price: 1000 })
  await product({ name: 'Gamma Heel', slug: 'gamma', categoryId: shoes, brandId: brandOne, price: 2000 })
  const slugs = async (query) => (await getStorefrontProducts(query)).products.map(({ slug }) => slug)
  assert.deepEqual(await slugs({ category: 'bags' }), ['alpha', 'beta'])
  assert.deepEqual(await slugs({ category: 'totes' }), ['alpha'])
  assert.deepEqual(await slugs({ brand: 'brand-one' }), ['alpha', 'gamma'])
  assert.deepEqual(await slugs({ category: 'bags', brand: 'brand-one' }), ['alpha'])
  assert.deepEqual(await slugs({ sort: 'price-asc' }), ['beta', 'gamma', 'alpha'])
  assert.deepEqual(await slugs({ sort: 'price-desc' }), ['alpha', 'gamma', 'beta'])
  assert.deepEqual(await slugs({ search: 'tote brand one' }), ['alpha'])
  assert.deepEqual(await slugs({ search: 'bags' }), ['alpha', 'beta'])
  assert.deepEqual(await slugs({ category: 'shoes', search: 'tote' }), [])
  // The scope request's cards carry what the Brand options are built from.
  const scope = (await getStorefrontProducts({ category: 'bags' })).products
  assert.deepEqual([...new Set(scope.map((card) => card.brand.slug))], ['brand-one', 'brand-two'])
})

test('Home and Cart KD come from one list: in stock, KD order, all on Home, first three in Cart; Best Sellers keep sold-out', async () => {
  await product({ name: 'Sold KD', slug: 'sold-kd', kd: 1, best: true, stock: 0 })
  for (const [slug, kd] of [['kd-four', 4], ['kd-two', 2], ['kd-five', 5], ['kd-three', 3]]) await product({ name: slug, slug, kd })
  await product({ name: 'Plain', slug: 'plain', best: true })
  const { products } = await getStorefrontProducts({})
  assert.deepEqual(kdRecommendations(products).map(({ slug }) => slug), ['kd-two', 'kd-three', 'kd-four', 'kd-five'])
  assert.deepEqual(kdRecommendations(products).slice(0, 3).map(({ slug }) => slug), ['kd-two', 'kd-three', 'kd-four'])
  assert.deepEqual(products.filter(({ isBestSeller }) => isBestSeller).map(({ slug }) => slug), ['sold-kd', 'plain'])
  assert.equal(products.find(({ slug }) => slug === 'sold-kd').stockState, 'out_of_stock')
})

test('simple Product: card and PDP feed the cart its real Product and default Variant ids, price and quantity ceiling', async () => {
  const item = await product({ name: 'Simple', slug: 'simple', price: 5000, sale: 4200, stock: 3, threshold: 3, best: true })
  await photo(item.id, 'simple-front', 1)
  const [card] = (await getStorefrontProducts({})).products
  assert.equal(card.slug, 'simple')
  assert.equal(card.primaryImage.url, '/media/simple-front')
  assert.deepEqual(card.price, { regularCents: 5000, saleCents: 4200, currentCents: 4200, from: false })
  assert.equal(card.stockState, 'low_stock')
  const detail = await getStorefrontProductBySlug(card.slug)
  assert.deepEqual(detail.options, [])
  const variant = findVariant(detail, initialSelection(detail))
  assert.equal(variant.id, item.variantId)
  assert.equal(variant.availableQuantity, 3)
  const [line] = cartReducer([], { type: 'add', line: cartSnapshot(detail, variant), quantity: 99 })
  assert.deepEqual([line.productId, line.variantId, line.quantity], [item.id, item.variantId, 3])
  assert.deepEqual(line.price, { regularCents: 5000, currentCents: 4200 })
  assert.deepEqual(line.image, { src: '/media/simple-front', alt: 'Simple' })
})

test('option Product: variants by value ids, server variant prices, variant Media, sold-out and incomplete choices', async () => {
  const item = await product({ name: 'Options', slug: 'options', price: 5000, stock: 0 })
  await pool.query('UPDATE product_variants SET is_active=false WHERE id=$1', [item.variantId])
  await photo(item.id, 'main', 1)
  const blackPhoto = await photo(item.id, 'black', 2)
  const color = await one("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Color',1,true) RETURNING id", [item.id])
  const size = await one("INSERT INTO product_options(product_id,name,position,is_active) VALUES($1,'Size',2,true) RETURNING id", [item.id])
  const value = (optionId, label, position, adjustment = 0) => one('INSERT INTO product_option_values(option_id,label,position,price_adjustment_cents,is_active) VALUES($1,$2,$3,$4,true) RETURNING id', [optionId, label, position, adjustment])
  const [black, white, small, medium] = [await value(color, 'Black', 1, 500), await value(color, 'White', 2), await value(size, 'S', 1), await value(size, 'M', 2, 100)]
  const ids = {}
  for (const [name, colorValue, sizeValue, stock, media] of [['blackS', black, small, 2, blackPhoto], ['blackM', black, medium, 0, null], ['whiteS', white, small, 4, null]]) {
    ids[name] = String(await one('INSERT INTO product_variants(product_id,combination_key,sku,stock,media_id,is_active) VALUES($1,$2,$3,$4,$5,true) RETURNING id', [item.id, `${colorValue}/${sizeValue}`, `OPT-${name}`, stock, media]))
    await pool.query('INSERT INTO variant_option_values(product_id,variant_id,option_id,option_value_id) VALUES($1,$2,$3,$4),($1,$2,$5,$6)', [item.id, ids[name], color, colorValue, size, sizeValue])
  }
  const detail = await getStorefrontProductBySlug('options')
  const [colorOption, sizeOption] = detail.options
  const pick = (colorLabel, sizeLabel) => ({
    [colorOption.id]: colorOption.values.find(({ label }) => label === colorLabel)?.id,
    [sizeOption.id]: sizeOption.values.find(({ label }) => label === sizeLabel)?.id,
  })
  assert.equal(findVariant(detail, { [colorOption.id]: String(black) }), undefined)
  const blackS = findVariant(detail, pick('Black', 'S'))
  assert.equal(blackS.id, ids.blackS)
  assert.deepEqual(blackS.price, { regularCents: 5500, saleCents: null, currentCents: 5500 })
  assert.equal(detail.media[variantImageIndex(detail, blackS)].id, blackPhoto)
  assert.equal(findVariant(detail, pick('Black', 'M')).availableQuantity, 0)
  assert.equal(findVariant(detail, pick('White', 'M')), undefined)
  assert.equal(optionValueState(detail, sizeOption.id, String(medium), {}), 'soldout')
  assert.equal(optionValueState(detail, colorOption.id, String(white), { [sizeOption.id]: String(medium) }), 'unavailable')
  assert.deepEqual(detail.price, { regularCents: 5000, saleCents: null, currentCents: 5000, from: true })
  const [line] = cartReducer([], { type: 'add', line: cartSnapshot(detail, blackS), quantity: 5 })
  assert.deepEqual([line.productId, line.variantId, line.quantity], [item.id, ids.blackS, 2])
  assert.deepEqual(line.options, [{ name: 'Color', value: 'Black' }, { name: 'Size', value: 'S' }])
})
