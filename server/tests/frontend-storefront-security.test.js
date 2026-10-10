import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { CART_STORAGE_KEY, cartItems, cartReducer, cartSnapshot, readStoredCart, writeStoredCart } from '../../src/cart/cart.js'
import { findVariant, initialSelection, kdRecommendations, optionValueState } from '../../src/utils/catalog.js'

// Step 4E Gate 4: client-side manipulation, identity and source-of-truth checks.
// Client clamps are convenience only: the future Checkout backend revalidates.
const SRC = new URL('../../src/', import.meta.url)
const source = (file) => readFile(new URL(file, SRC), 'utf8')
function memoryStorage() {
  const items = new Map()
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) }
}

const heels = {
  id: '2', slug: 'heels', name: 'Heels', description: '', brand: null, category: null,
  media: [{ id: '41', url: '/media/a', alt: '' }],
  price: { regularCents: 5000, saleCents: null, currentCents: 5000, from: true },
  options: [
    { id: '61', name: 'Color', values: [{ id: '71', label: 'Black' }, { id: '72', label: 'White' }] },
    { id: '62', name: 'Size', values: [{ id: '73', label: 'S' }, { id: '74', label: 'M' }] },
  ],
  variants: [
    { id: '81', optionValueIds: ['71', '73'], price: { regularCents: 6000, saleCents: 5500, currentCents: 5500 }, mediaId: null, availableQuantity: 2, stockState: 'in_stock', isAvailable: true },
    { id: '82', optionValueIds: ['71', '74'], price: { regularCents: 5600, saleCents: null, currentCents: 5600 }, mediaId: null, availableQuantity: 0, stockState: 'out_of_stock', isAvailable: false },
    { id: '83', optionValueIds: ['72', '73'], price: { regularCents: 5000, saleCents: null, currentCents: 5000 }, mediaId: null, availableQuantity: 4, stockState: 'in_stock', isAvailable: true },
  ],
  isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, stockState: 'in_stock', availableQuantity: 6, sellableVariantId: null,
}
const boots = { ...heels, id: '3', slug: 'boots', name: 'Heels', variants: [{ ...heels.variants[0], id: '91' }] }

test('quantity manipulation is clamped to 1..latest known availableQuantity on every path', () => {
  const line = cartSnapshot(heels, heels.variants[0])
  for (const quantity of [999, -5, 0, 2.5, Number.NaN, Infinity, '2', null, undefined]) {
    const [added] = cartReducer([], { type: 'add', line, quantity })
    assert.ok(Number.isInteger(added.quantity) && added.quantity >= 1 && added.quantity <= 2, `add ${quantity}: ${added.quantity}`)
  }
  let lines = cartReducer([], { type: 'add', line, quantity: 2 })
  for (const quantity of [-5, -1, 999, 1.5, Number.NaN]) {
    lines = cartReducer(lines, { type: 'add', line, quantity })
    assert.ok(lines[0].quantity >= 1 && lines[0].quantity <= 2, `merge ${quantity}: ${lines[0].quantity}`)
    const [set] = cartReducer(lines, { type: 'setQuantity', id: lines[0].id, quantity })
    assert.ok(Number.isInteger(set.quantity) && set.quantity >= 1 && set.quantity <= 2, `set ${quantity}: ${set.quantity}`)
  }
})

test('option manipulation never yields a purchasable variant: incomplete, impossible, sold out, fake or foreign ids', () => {
  assert.equal(findVariant(heels, {}), undefined)
  assert.equal(findVariant(heels, { 61: '71' }), undefined)
  assert.equal(findVariant(heels, { 61: '72', 62: '74' }), undefined) // impossible combination
  assert.equal(findVariant(heels, { 61: '999', 62: '73' }), undefined) // fake value id
  assert.equal(findVariant(heels, { 61: '73', 62: '73' }), undefined) // a Size value placed under Color
  assert.equal(findVariant(heels, { 61: '71', 62: '73', 63: '75' }).id, '81') // extra keys are ignored
  assert.equal(findVariant(heels, JSON.parse('{"__proto__":{"61":"71"},"62":"73"}')), undefined)
  const soldOut = findVariant(heels, { 61: '71', 62: '74' })
  assert.equal(soldOut.availableQuantity > 0, false)
  assert.equal(optionValueState(heels, '62', '74', { 61: '71' }), 'soldout')
  assert.equal(findVariant({ ...heels, options: [], sellableVariantId: '999' }, {}), undefined) // fake variant id
  assert.ok(!heels.variants.includes(findVariant(boots, { 61: '71', 62: '73' })), 'variant from another product')
  assert.deepEqual(initialSelection({ ...heels, variants: [] }), {})
})

test('Cart identity is productId::variantId; same names never merge different variants or products', () => {
  let lines = cartReducer([], { type: 'add', line: cartSnapshot(heels, heels.variants[0]), quantity: 1 })
  lines = cartReducer(lines, { type: 'add', line: cartSnapshot(heels, heels.variants[2]), quantity: 1 })
  lines = cartReducer(lines, { type: 'add', line: cartSnapshot(boots, boots.variants[0]), quantity: 1 })
  lines = cartReducer(lines, { type: 'add', line: { ...cartSnapshot(heels, heels.variants[0]), name: 'Renamed' }, quantity: 1 })
  assert.deepEqual(lines.map(({ id, quantity }) => [id, quantity]), [['2::81', 2], ['2::83', 1], ['3::91', 1]])
  assert.equal(lines[0].name, 'Renamed') // a snapshot, refreshed; identity unchanged
})

test('hostile or legacy sessionStorage cart data is discarded and normalised, never trusted as identity', () => {
  const storage = memoryStorage()
  const good = cartReducer([], { type: 'add', line: cartSnapshot(heels, heels.variants[0]), quantity: 2 })[0]
  const hostile = [
    { productId: 'mock-luna-shoulder-bag', variantId: 'Rose', quantity: 2 },
    { ...good, productId: '1 OR 1=1' }, { ...good, variantId: '-4' }, { ...good, productId: '01' },
    { ...good, slug: 'javascript:alert(1)' }, { ...good, slug: '../../admin' },
    { ...good, name: { toString: 'x' } }, { ...good, options: 'Color: Black' }, { ...good, options: [{ name: 'Color', value: 7 }] },
    { ...good, image: { src: 1 } }, { ...good, image: undefined },
    { ...good, price: { regularCents: -1, currentCents: 5 } }, { ...good, price: { regularCents: 1.5, currentCents: 1 } },
    { ...good, availableQuantity: 0 }, { ...good, availableQuantity: -3 }, { ...good, quantity: '2' },
    JSON.parse(`{"__proto__":{"polluted":true},"productId":"2","variantId":"81"}`),
    'string', 42, null, [], { ...good, quantity: 50, extra: '<script>' },
  ]
  storage.setItem(CART_STORAGE_KEY, JSON.stringify(hostile))
  const kept = readStoredCart(storage)
  assert.equal(kept.length, 1)
  assert.equal(kept[0].quantity, 2)
  assert.equal(kept[0].extra, undefined)
  assert.equal({}.polluted, undefined)
  for (const raw of ['{', '"text"', '{"a":1}', 'null', '[[[]]]']) {
    storage.setItem(CART_STORAGE_KEY, raw)
    assert.deepEqual(readStoredCart(storage), [], raw)
  }
  writeStoredCart(storage, kept)
  assert.deepEqual(JSON.parse(storage.getItem(CART_STORAGE_KEY)).map(({ id }) => id), ['2::81'])
  assert.equal(cartItems(kept)[0].lineCents, 11000)
})

test('the cart describes its prices and stock as a display snapshot that checkout must revalidate', async () => {
  const cart = await source('cart/cart.js')
  assert.match(cart, /display snapshot/)
  assert.match(cart, /checkout will revalidate price and stock/)
  assert.doesNotMatch(cart, /authoritative (price|total)|final (price|total)/i)
})

test('KD for Home and Cart: in stock only, one list, Cart excludes what it already holds', async () => {
  const products = [
    { id: '1', isKdRecommendation: true, kdRecommendationOrder: 1, availableQuantity: 0 },
    { id: '2', isKdRecommendation: true, kdRecommendationOrder: 3, availableQuantity: 1 },
    { id: '3', isKdRecommendation: true, kdRecommendationOrder: 2, availableQuantity: 5 },
    { id: '4', isKdRecommendation: false, kdRecommendationOrder: null, availableQuantity: 9, isBestSeller: true },
  ]
  assert.deepEqual(kdRecommendations(products).map(({ id }) => id), ['3', '2'])
  assert.deepEqual(kdRecommendations(products, new Set(['3'])).slice(0, 3).map(({ id }) => id), ['2'])
  assert.deepEqual(kdRecommendations(products, new Set([3])).slice(0, 3).map(({ id }) => id), ['2'])
  const [home, cartPanel, layout, api] = await Promise.all(['pages/storefront/HomePage.jsx', 'components/storefront/CartPanel.jsx', 'layouts/StorefrontLayout.jsx', 'api/products.js'].map(source))
  for (const file of [home, cartPanel]) {
    assert.match(file, /usePublicProducts\(\)/)
    assert.doesNotMatch(file, /getStorefrontProductBySlug|useStorefrontProduct\b|getStorefrontProducts\(/)
  }
  assert.match(layout, /loadPublicProducts\(\{ force: true \}\)/)
  assert.equal(api.match(/const request = getStorefrontProducts\(\)/g).length, 1)
})

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  return (await Promise.all(entries.map((entry) => entry.isDirectory() ? walk(path.join(directory, entry.name)) : [path.join(directory, entry.name)]))).flat()
}

test('mock audit: no storefront Product surface reads the mock catalogue; no raw HTML sinks anywhere in the storefront', async () => {
  const root = new URL('../../src/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
  const files = (await walk(root)).filter((file) => /\.(jsx?|css)$/.test(file))
  const storefront = files.filter((file) => /[\\/](pages[\\/]storefront|components[\\/]storefront|cart|layouts[\\/]StorefrontLayout|api[\\/]products|orders)[\\/.]/.test(file))
  assert.ok(storefront.length >= 20, `storefront files: ${storefront.length}`)
  for (const file of storefront) {
    const text = await readFile(file, 'utf8')
    assert.doesNotMatch(text, /mock-storefront|MOCK_PRODUCTS|useCatalog\b|productsWithBrands/, file)
    assert.doesNotMatch(text, /dangerouslySetInnerHTML|\.innerHTML\s*=|insertAdjacentHTML|document\.write|new Function|eval\(/, file)
  }
  const importers = []
  for (const file of files) if (/mock-storefront\.js'/.test(await readFile(file, 'utf8'))) importers.push(path.basename(file))
  assert.deepEqual(importers.sort(), [], 'the mock catalogue is never bundled')
})
