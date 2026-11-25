import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, test } from 'node:test'
import { ApiError, setUnauthorizedHandler } from '../../src/api/client.js'
import {
  getStorefrontProductBySlug,
  getStorefrontProducts,
  loadPublicProducts,
  resetPublicProductsForTests,
  startLatest,
} from '../../src/api/products.js'
import {
  CART_STORAGE_KEY,
  cartItems,
  cartReducer,
  cartSnapshot,
  readStoredCart,
  subtotalCents,
  writeStoredCart,
} from '../../src/cart/cart.js'
import { orderLineFrom } from '../../src/orders/orders.js'
import {
  findVariant,
  initialSelection,
  kdRecommendations,
  maxVariantStock,
  missingGroups,
  optionValueState,
  selectedOptionImageIndex,
  variantImageIndex,
} from '../../src/utils/catalog.js'

const originalFetch = globalThis.fetch
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const source = (path) => readFile(new URL(`../../src/${path}`, import.meta.url), 'utf8')
const tick = () => new Promise((resolve) => setImmediate(resolve))
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function memoryStorage() {
  const items = new Map()
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) }
}

beforeEach(() => resetPublicProductsForTests())
afterEach(() => {
  globalThis.fetch = originalFetch
  setUnauthorizedHandler(null)
})

// Fixtures shaped exactly like GET /api/v1/storefront/products(/:slug) (Step 4E Gate 1).
const card = (overrides = {}) => ({
  id: '1', slug: 'card', name: 'Card', brand: { id: '7', name: 'Brand One', slug: 'brand-one' },
  category: { id: '5', name: 'Totes', slug: 'totes' }, primaryImage: { id: '31', url: '/media/card.webp', alt: '' },
  price: { regularCents: 6800, saleCents: null, currentCents: 6800, from: false },
  isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null,
  stockState: 'in_stock', availableQuantity: 5, hasOptions: false, sellableVariantId: '11',
  ...overrides,
})

const simple = {
  id: '1', slug: 'simple-bag', name: 'Simple Bag', description: 'Soft leather.',
  brand: { id: '7', name: 'Brand One', slug: 'brand-one' }, category: { id: '5', name: 'Totes', slug: 'totes' },
  media: [{ id: '31', url: '/media/front.webp', alt: '' }, { id: '32', url: '/media/back.webp', alt: 'Back' }],
  price: { regularCents: 5000, saleCents: 4200, currentCents: 4200, from: false },
  options: [],
  variants: [{ id: '11', optionValueIds: [], price: { regularCents: 5000, saleCents: 4200, currentCents: 4200 }, mediaId: null, availableQuantity: 3, stockState: 'low_stock', isAvailable: true }],
  isBestSeller: true, isKdRecommendation: false, kdRecommendationOrder: null,
  stockState: 'low_stock', availableQuantity: 3, sellableVariantId: '11',
}

// Black/S on sale with its own image, Black/M sold out, White/S plain, no White/M variant at all.
const optioned = {
  id: '2', slug: 'option-heels', name: 'Option Heels', description: '', brand: null, category: null,
  media: [{ id: '41', url: '/media/main.webp', alt: 'Main' }, { id: '42', url: '/media/black.webp', alt: 'Black' }],
  price: { regularCents: 5000, saleCents: 5500, currentCents: 5000, from: true },
  options: [
    { id: '61', name: 'Color', values: [{ id: '71', label: 'Black', image: { id: '42', url: '/media/black.webp' } }, { id: '72', label: 'White' }] },
    { id: '62', name: 'Size', values: [{ id: '73', label: 'S' }, { id: '74', label: 'M' }] },
  ],
  variants: [
    { id: '81', optionValueIds: ['71', '73'], price: { regularCents: 6000, saleCents: 5500, currentCents: 5500 }, mediaId: '42', availableQuantity: 2, stockState: 'low_stock', isAvailable: true },
    { id: '82', optionValueIds: ['71', '74'], price: { regularCents: 5100, saleCents: null, currentCents: 5100 }, mediaId: null, availableQuantity: 0, stockState: 'out_of_stock', isAvailable: false },
    { id: '83', optionValueIds: ['72', '73'], price: { regularCents: 5000, saleCents: null, currentCents: 5000 }, mediaId: null, availableQuantity: 4, stockState: 'in_stock', isAvailable: true },
  ],
  isBestSeller: false, isKdRecommendation: true, kdRecommendationOrder: 1,
  stockState: 'low_stock', availableQuantity: 6, sellableVariantId: null,
}

test('public Product API helpers use only public routes, backend query params, abort signals, and never Admin auth handling', async () => {
  const calls = []
  let unauthorized = 0
  setUnauthorizedHandler(() => { unauthorized++ })
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options })
    if (url.endsWith('/denied')) return json({ error: { code: 'unauthorized', message: 'No.' } }, 401)
    if (url.includes('/storefront/products/')) return json({ product: simple })
    return json({ products: [card()] })
  }
  const controller = new AbortController()
  await getStorefrontProducts({ category: 'bags', brand: 'brand-one', sort: 'price-asc', search: 'tote bag' }, { signal: controller.signal })
  await getStorefrontProducts({ category: '', brand: '', sort: '', search: '' })
  await getStorefrontProducts({ search: 'bag', limit: 6 })
  assert.equal(calls[0].url, '/api/v1/storefront/products?category=bags&brand=brand-one&sort=price-asc&search=tote+bag')
  assert.equal(calls[0].options.signal, controller.signal)
  assert.equal(calls[1].url, '/api/v1/storefront/products')
  assert.equal(calls[2].url, '/api/v1/storefront/products?search=bag&limit=6')
  assert.deepEqual(await getStorefrontProductBySlug('simple-bag'), simple)
  assert.equal(calls[3].url, '/api/v1/storefront/products/simple-bag')
  await assert.rejects(getStorefrontProductBySlug('denied'), (error) => error instanceof ApiError && error.status === 401)
  assert.equal(unauthorized, 0)
  assert.ok(calls.every(({ url }) => url.startsWith('/api/v1/storefront/products') && !url.includes('/admin')))
})

test('PDP 404 keeps the safe public envelope and exposes nothing private', async () => {
  globalThis.fetch = async () => json({ error: { code: 'product_not_found', message: 'Product not found.' } }, 404)
  await assert.rejects(getStorefrontProductBySlug('draft-product'), (error) =>
    error instanceof ApiError && error.status === 404 && error.code === 'product_not_found' && !/draft|archived/i.test(error.message))
})

test('stale-request protection: an older response that lands after a newer one is ignored', async () => {
  const older = deferred()
  const newer = deferred()
  const settled = []
  let olderSignal
  const cancelOlder = startLatest((signal) => { olderSignal = signal; return older.promise }, (result) => settled.push(['A', result]))
  cancelOlder() // what the effect cleanup does when search B replaces search A
  startLatest(() => newer.promise, (result) => settled.push(['B', result]))
  newer.resolve({ products: [card({ slug: 'b' })] })
  await tick()
  older.resolve({ products: [card({ slug: 'a' })] })
  await tick()
  assert.equal(olderSignal.aborted, true)
  assert.deepEqual(settled.map(([name, result]) => [name, result.status, result.data.products[0].slug]), [['B', 'ready', 'b']])

  const late = deferred()
  const errors = []
  startLatest(() => late.promise, (result) => errors.push(result))()
  late.reject(new Error('aborted'))
  await tick()
  assert.deepEqual(errors, [])
  const failing = deferred()
  startLatest(() => failing.promise, (result) => errors.push(result))
  failing.reject(new TypeError('Failed to fetch'))
  await tick()
  assert.deepEqual(errors.map(({ status }) => status), ['error'])
})

test('the shared Home and Cart list treats an empty catalogue as success, separates failures, and dedupes', async () => {
  let requests = 0
  globalThis.fetch = async () => { requests++; return json({ products: [] }) }
  const [first, second] = await Promise.all([loadPublicProducts(), loadPublicProducts()])
  assert.deepEqual(first, { products: [] })
  assert.equal(second, first)
  assert.equal(requests, 1)
  await loadPublicProducts()
  assert.equal(requests, 1)
  await loadPublicProducts({ force: true })
  assert.equal(requests, 2)
  resetPublicProductsForTests()
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch') }
  await assert.rejects(loadPublicProducts(), TypeError)
})

test('Home sources: Best Sellers keep sold-out products; KD is in stock, in KD order, all on Home and the first three in Cart', () => {
  const products = [
    card({ id: '1', isBestSeller: true, stockState: 'out_of_stock', availableQuantity: 0, isKdRecommendation: true, kdRecommendationOrder: 1 }),
    card({ id: '2', isKdRecommendation: true, kdRecommendationOrder: 4 }),
    card({ id: '3', isBestSeller: true, isKdRecommendation: true, kdRecommendationOrder: 2 }),
    card({ id: '4', isKdRecommendation: true, kdRecommendationOrder: 5 }),
    card({ id: '5', isKdRecommendation: true, kdRecommendationOrder: 3 }),
    card({ id: '6' }),
  ]
  const before = structuredClone(products)
  assert.deepEqual(products.filter((product) => product.isBestSeller).map(({ id }) => id), ['1', '3'])
  assert.deepEqual(kdRecommendations(products).map(({ id }) => id), ['3', '5', '2', '4'])
  assert.deepEqual(kdRecommendations(products, new Set(['999'])).slice(0, 3).map(({ id }) => id), ['3', '5', '2'])
  assert.deepEqual(kdRecommendations(products, new Set([3])).slice(0, 3).map(({ id }) => id), ['5', '2', '4'])
  assert.deepEqual(kdRecommendations(products, new Set(['5'])).slice(0, 3).map(({ id }) => id), ['3', '2', '4'])
  assert.deepEqual(kdRecommendations([]), [])
  assert.deepEqual(products, before)
})

test('simple PDP: no options, the returned sellable variant, server price, stock state, and quantity ceiling', () => {
  const variant = findVariant(simple, initialSelection(simple))
  assert.equal(variant.id, simple.sellableVariantId)
  assert.deepEqual(missingGroups(simple, {}), [])
  assert.deepEqual(variant.price, { regularCents: 5000, saleCents: 4200, currentCents: 4200 })
  assert.equal(variant.availableQuantity, 3)
  assert.equal(maxVariantStock(simple), 3)
  assert.equal(variantImageIndex(simple, variant), 0)
  assert.equal(findVariant({ ...simple, sellableVariantId: null }, {}), undefined)
})

test('option PDP resolves variants by value ids, never labels, and reports sold-out and unavailable choices', () => {
  assert.equal(findVariant(optioned, {}), undefined)
  assert.equal(findVariant(optioned, { 61: '71' }), undefined)
  assert.deepEqual(missingGroups(optioned, { 61: '71' }).map(({ name }) => name), ['Size'])
  assert.equal(findVariant(optioned, { 61: '71', 62: '73' }).id, '81')
  assert.equal(findVariant(optioned, { 61: 'Black', 62: 'S' }), undefined)
  assert.equal(findVariant(optioned, { 61: '72', 62: '74' }), undefined)
  const soldOut = findVariant(optioned, { 61: '71', 62: '74' })
  assert.equal(soldOut.id, '82')
  assert.equal(soldOut.availableQuantity > 0, false)
  assert.equal(optionValueState(optioned, '62', '74', {}), 'soldout')
  assert.equal(selectedOptionImageIndex(optioned, { 61: '71' }), 1, 'image selection works for a color with only sold-out variants')
  assert.equal(variantImageIndex(optioned, findVariant(optioned, { 61: '71', 62: '73' })), 1, 'the selected variant image is authoritative even when legacy option images exist')
  assert.equal(findVariant(optioned, { 61: '71', 62: '74' }).availableQuantity, 0)
  assert.equal(optionValueState(optioned, '61', '72', { 62: '74' }), 'unavailable')
  assert.equal(optionValueState(optioned, '61', '71', { 62: '73' }), 'available')
  assert.deepEqual(initialSelection(optioned), {})
  const single = {
    ...optioned,
    options: [optioned.options[0], { id: '63', name: 'Strap', values: [{ id: '75', label: 'Long' }] }],
    variants: optioned.variants.map((variant) => ({ ...variant, optionValueIds: [variant.optionValueIds[0], '75'] })),
  }
  assert.deepEqual(initialSelection(single), { 63: '75' })
  const soldOutSingle = { ...single, variants: single.variants.map((variant) => ({ ...variant, availableQuantity: 0 })) }
  assert.deepEqual(initialSelection(soldOutSingle), {})
  assert.equal(maxVariantStock(optioned), 4)
})

test('variant price and Media come from the server variant, and variant Media selects that product image', () => {
  const variant = findVariant(optioned, { 61: '71', 62: '73' })
  assert.deepEqual(variant.price, { regularCents: 6000, saleCents: 5500, currentCents: 5500 })
  assert.equal(variantImageIndex(optioned, variant), 1)
  assert.equal(variantImageIndex(optioned, findVariant(optioned, { 61: '72', 62: '73' })), 0)
})

test('PDP image selection uses the selected variant, with the normal gallery fallback while incomplete', async () => {
  const page = await readFile(new URL('../../src/pages/storefront/ProductPage.jsx', import.meta.url), 'utf8')
  assert.match(page, /show=\{purchase\.variant \? variantImageIndex\(product, purchase\.variant\) : 0\}/)
  assert.doesNotMatch(page, /selectedOptionImageIndex\(product, purchase\.selection\)/)
})

test('Cart lines hold real Product/Variant ids plus a display snapshot', () => {
  const plain = cartSnapshot(simple, simple.variants[0])
  assert.deepEqual(plain, {
    productId: '1', variantId: '11', slug: 'simple-bag', name: 'Simple Bag',
    image: { src: '/media/front.webp', alt: 'Simple Bag' }, options: [],
    price: { regularCents: 5000, currentCents: 4200 }, availableQuantity: 3,
  })
  const chosen = cartSnapshot(optioned, optioned.variants[0])
  assert.equal(chosen.productId, '2')
  assert.equal(chosen.variantId, '81')
  assert.deepEqual(chosen.options, [{ name: 'Color', value: 'Black' }, { name: 'Size', value: 'S' }])
  assert.deepEqual(chosen.price, { regularCents: 6000, currentCents: 5500 })
})

test('Cart quantity respects the latest known available quantity; subtotal uses the server price', () => {
  const line = cartSnapshot(simple, simple.variants[0])
  let lines = cartReducer([], { type: 'add', line, quantity: 9 })
  assert.equal(lines[0].id, '1::11')
  assert.equal(lines[0].quantity, 3)
  lines = cartReducer(lines, { type: 'setQuantity', id: '1::11', quantity: 0 })
  assert.equal(lines[0].quantity, 1)
  const fresher = { ...line, price: { regularCents: 5000, currentCents: 3900 }, availableQuantity: 2 }
  lines = cartReducer(lines, { type: 'add', line: fresher, quantity: 5 })
  assert.equal(lines.length, 1)
  assert.equal(lines[0].quantity, 2)
  assert.equal(lines[0].price.currentCents, 3900)
  lines = cartReducer(lines, { type: 'add', line: cartSnapshot(optioned, optioned.variants[2]), quantity: 1 })
  const items = cartItems(lines)
  assert.deepEqual(items.map(({ unitCents, lineCents }) => [unitCents, lineCents]), [[3900, 7800], [5000, 5000]])
  assert.equal(subtotalCents(items), 12800)
  assert.deepEqual(cartReducer(lines, { type: 'remove', id: '1::11' }).map(({ id }) => id), ['2::83'])
  assert.deepEqual(cartReducer(lines, { type: 'clear' }), [])
})

test('Cart session persistence keeps real lines and safely discards legacy mock lines', () => {
  const storage = memoryStorage()
  const lines = cartReducer([], { type: 'add', line: cartSnapshot(optioned, optioned.variants[0]), quantity: 2 })
  writeStoredCart(storage, lines)
  assert.deepEqual(readStoredCart(storage), lines)

  const stored = JSON.parse(storage.getItem(CART_STORAGE_KEY))
  storage.setItem(CART_STORAGE_KEY, JSON.stringify([
    { productId: 'mock-luna-shoulder-bag', variantId: 'Rose', quantity: 2 },
    { productId: '9', variantId: '10', quantity: 1 },
    { ...stored[0], productId: '<script>' },
    { ...stored[0], slug: '../admin' },
    { ...stored[0], quantity: 50 },
    null,
  ]))
  const kept = readStoredCart(storage)
  assert.equal(kept.length, 1)
  assert.equal(kept[0].quantity, 2)
  storage.setItem(CART_STORAGE_KEY, '{not json')
  assert.deepEqual(readStoredCart(storage), [])
  storage.setItem(CART_STORAGE_KEY, '{"productId":"1"}')
  assert.deepEqual(readStoredCart(storage), [])
  assert.deepEqual(readStoredCart(null), [])
})

test('checkout snapshots Cart lines without the mock catalogue', () => {
  const [item] = cartItems(cartReducer([], { type: 'add', line: cartSnapshot(optioned, optioned.variants[0]), quantity: 2 }))
  assert.deepEqual(orderLineFrom(item), {
    id: '2::81', productId: '2', name: 'Option Heels', image: { src: '/media/main.webp', alt: 'Main' },
    options: [{ name: 'Color', value: 'Black' }, { name: 'Size', value: 'S' }],
    quantity: 2, unitCents: 5500, priceCents: 6000, lineCents: 11000,
  })
})

test('storefront Product UI reads only the public API: no mock catalogue, no client search, no fallback', async () => {
  const files = {
    home: await source('pages/storefront/HomePage.jsx'),
    shop: await source('pages/storefront/ShopPage.jsx'),
    pdp: await source('pages/storefront/ProductPage.jsx'),
    card: await source('components/storefront/ProductCard.jsx'),
    cartPanel: await source('components/storefront/CartPanel.jsx'),
    cart: await source('cart/cart.js'),
    provider: await source('cart/CartProvider.jsx'),
    purchase: await source('cart/useVariantPurchase.js'),
    options: await source('components/storefront/VariantOptions.jsx'),
    layout: await source('layouts/StorefrontLayout.jsx'),
    header: await source('components/storefront/SiteHeader.jsx'),
    api: await source('api/products.js'),
    catalog: await source('utils/catalog.js'),
  }
  const store = await source('data/mock-store.js')
  const storefront = Object.values(files).join('\n')
  assert.doesNotMatch(storefront, /mock-storefront|MOCK_PRODUCTS|useCatalog\b|productsWithBrands/)
  assert.doesNotMatch(storefront, /matchesSearch|productsInCategory|sortByPrice/)
  assert.doesNotMatch(storefront, /error\??\.message/)
  const storefrontCatalog = store.slice(store.indexOf('export function useStorefrontCatalog'))
  assert.doesNotMatch(storefrontCatalog.slice(0, storefrontCatalog.indexOf('\n}\n')), /products/)

  assert.match(files.home, /usePublicProducts\(\)/)
  assert.match(files.home, /product\.isBestSeller/)
  assert.match(files.home, /kdRecommendations\(products\)/)
  assert.match(files.home, /Product catalogue couldn’t be loaded/)
  assert.match(files.cartPanel, /usePublicProducts\(\)/)
  assert.match(files.cartPanel, /kdRecommendations\(data\?\.products \?\? \[\], inCart\)\.slice\(0, 3\)/)
  assert.match(files.layout, /loadPublicProducts\(\{ force: true \}\)/)

  assert.match(files.shop, /useStorefrontProducts\(catalog\.ready \? \{ category \} : null\)/)
  assert.match(files.shop, /\{ category, brand, sort, search: query \}/)
  assert.match(files.shop, /params\.get\('q'\) \?\? ''\)\.slice\(0, SEARCH_LIMIT\)/)
  assert.match(files.shop, /No products found/)
  assert.match(files.shop, /Product catalogue couldn’t be loaded[\s\S]*results\.retry\(\)/)
  assert.match(files.api, /startLatest\(load/)
  assert.match(files.api, /return \(\) => controller\.abort\(\)/)
  assert.equal(files.api.match(/\{ signal, authFailure: false \}/g).length, 2)

  assert.equal(files.card.match(/to=\{`\/product\/\$\{slug\}`\}/g).length, 2)
  assert.doesNotMatch(files.card, /onClick|useCart|cart\.add|Modal|[Qq]uick/)
  assert.match(files.card, /primaryImage\.url/)
  assert.match(files.card, /price\.currentCents < price\.regularCents/)
  assert.match(files.card, /price\.from \? 'From ' : ''/)
  assert.match(files.card, /out_of_stock: 'Sold out'/)
  assert.match(files.card, /Best Seller/)

  assert.match(files.pdp, /useStorefrontProduct\(slug\)/)
  assert.match(files.pdp, /\[404, 422\]\.includes\(request\.error\?\.status\)[\s\S]*Product not found/)
  assert.match(files.pdp, /couldn’t be loaded[\s\S]*request\.retry/)
  assert.match(files.pdp, /disabled=\{!purchase\.canAdd\}/)
  assert.match(files.pdp, /Price price=\{purchase\.variant\.price\}/)
  assert.match(files.pdp, /product\.stockState === 'low_stock'/)
  assert.match(files.pdp, /show=\{purchase\.variant \? variantImageIndex\(product, purchase\.variant\) : 0\}/)
  assert.match(files.purchase, /const canAdd = variant\?\.availableQuantity > 0/)
  assert.match(files.purchase, /lineMax\(variant\.availableQuantity\) - inCart/)
  assert.doesNotMatch(`${files.purchase}\n${files.options}`, /\(required\)|is-missing|attempted|focus\(\)/)
  assert.match(files.options, /value=\{value\.id\}/)
  assert.match(files.options, /onSelect\(option\.id, value\.id\)/)
  assert.doesNotMatch(files.options, /disabled=\{state === 'soldout'\}/)

  assert.match(files.provider, /cartSnapshot\(product, variant\)/)
  assert.match(files.provider, /getStorefrontProductBySlug/)
  assert.doesNotMatch(files.provider, /MOCK_PRODUCTS|mock-storefront/)
  assert.match(files.cart, /sessionStorage/)
  assert.doesNotMatch(storefront, /localStorage/)
})
