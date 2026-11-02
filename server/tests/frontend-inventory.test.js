import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, test } from 'node:test'
import { ApiError, setUnauthorizedHandler } from '../../src/api/client.js'
import { adjustInventory, getInventory, getInventorySummary, getStockMovements, setInventoryThreshold } from '../../src/api/inventory.js'
import { stockStatus } from '../../src/components/admin/admin-helpers.js'

// Step 4F Gate 2: Admin Inventory reads and writes only the Inventory API.
const originalFetch = globalThis.fetch
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
const source = (path) => readFile(new URL(`../../src/${path}`, import.meta.url), 'utf8')
afterEach(() => { globalThis.fetch = originalFetch; setUnauthorizedHandler(null) })

test('Inventory API helpers use the Admin Inventory routes with exact bodies', async () => {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? 'GET', body: options.body && JSON.parse(options.body) })
    if (url.endsWith('/summary')) return json({ summary: { restockNeeded: 3 } })
    if (url.includes('/movements')) return json({ items: [], pagination: { page: 1, pageSize: 50, total: 0, pages: 1 } })
    if ((options.method ?? 'GET') === 'GET') return json({ items: [], pagination: {}, counts: {} })
    return json({ item: { variantId: '7' } }, options.method === 'POST' ? 201 : 200)
  }
  await getInventory({ page: 2, pageSize: 10, search: 'rose 38', category: '', status: 'alerts' })
  assert.deepEqual(await getInventorySummary(), { restockNeeded: 3 })
  await getStockMovements('7')
  assert.deepEqual(await adjustInventory('7', { delta: -2, reason: 'damaged', note: null, acknowledgeStockBelowReserved: false }), { variantId: '7' })
  await setInventoryThreshold('7', null)
  await setInventoryThreshold('7', 0)
  assert.deepEqual(calls.map(({ url, method }) => `${method} ${url}`), [
    'GET /api/v1/admin/inventory?page=2&pageSize=10&search=rose+38&status=alerts',
    'GET /api/v1/admin/inventory/summary',
    'GET /api/v1/admin/inventory/7/movements?page=1&pageSize=50',
    'POST /api/v1/admin/inventory/7/adjustments',
    'PATCH /api/v1/admin/inventory/7/threshold',
    'PATCH /api/v1/admin/inventory/7/threshold',
  ])
  assert.deepEqual(calls[3].body, { delta: -2, reason: 'damaged', note: null, acknowledgeStockBelowReserved: false })
  assert.deepEqual([calls[4].body, calls[5].body], [{ threshold: null }, { threshold: 0 }])
})

test('below-Reserved and below-zero conflicts reach the UI with their safe details; 401 uses Admin auth handling', async () => {
  let unauthorized = 0
  setUnauthorizedHandler(() => { unauthorized += 1 })
  globalThis.fetch = async (url) => url.includes('/7/')
    ? json({ error: { code: 'stock_below_reserved', message: 'On hand would be below the quantity reserved by orders.', details: { onHand: 5, requestedOnHand: 3, reserved: 4 } } }, 409)
    : json({ error: { code: 'unauthorized', message: 'Sign in.' } }, 401)
  await assert.rejects(adjustInventory('7', { delta: -2, reason: 'damaged' }), (error) =>
    error instanceof ApiError && error.code === 'stock_below_reserved' && error.details.requestedOnHand === 3 && error.details.reserved === 4)
  await assert.rejects(getInventory({}), (error) => error.status === 401)
  assert.equal(unauthorized, 1)
})

test('the threshold preview follows the server rule on Available, with no default threshold', () => {
  assert.deepEqual([0, 1, 2, 3].map((available) => stockStatus(available, 2)), ['out_of_stock', 'low_stock', 'low_stock', 'in_stock'])
  assert.deepEqual([stockStatus(2, null), stockStatus(1, 0), stockStatus(0, null)], ['in_stock', 'in_stock', 'out_of_stock'])
})

test('Inventory page: server list, filters, adjust with explicit below-Reserved confirmation, threshold, history', async () => {
  const page = await source('pages/admin/CatalogPages.jsx')
  const inventory = page.slice(page.indexOf('// Inventory ----'))
  assert.match(inventory, /getInventory\(\{ page, pageSize: 10, search: query, category, status \}, \{ signal: controller\.signal \}\)/)
  assert.match(inventory, /stockOptions\(result\.counts\)/)
  for (const column of ['On hand', 'Reserved', 'Available', 'Threshold', 'State']) assert.match(inventory, new RegExp(`<th scope="col"[^>]*>${column}</th>`))
  assert.match(inventory, /<td className="is-num">\{item\.reserved\}<\/td>/)
  assert.match(inventory, /<td className="is-num">\{item\.available\}<\/td>/)
  assert.doesNotMatch(inventory, /id="(adjust|threshold)-(reserved|available)"|label="(Reserved|Available)"/)
  assert.match(inventory, /adjustInventory\(row\.variantId, \{ delta: parsed, reason, note: note\.trim\(\) \|\| null, acknowledgeStockBelowReserved \}\)/)
  assert.match(inventory, /failure\.code === 'stock_below_reserved'\) setShortage/)
  assert.match(inventory, /<ConfirmDialog[\s\S]*onConfirm=\{\(\) => apply\(true\)\}[\s\S]*Orders will not be cancelled or changed/)
  assert.match(inventory, /apply\(false\)/)
  assert.equal(inventory.match(/apply\(true\)/g).length, 1)
  assert.match(inventory, /failure\.code === 'stock_below_zero'/)
  assert.match(inventory, /const ADJUST_REASONS = \[\s*\{ value: 'received', label: 'New stock received' \},\s*\{ value: 'damaged', label: 'Damaged item' \},\s*\{ value: 'lost', label: 'Lost item' \},\s*\{ value: 'correction', label: 'Inventory correction' \},\s*\{ value: 'other', label: 'Other' \},\s*\]/)
  assert.match(inventory, /setInventoryThreshold\(row\.variantId, threshold\)/)
  assert.match(inventory, /text === '' \|\| \(WHOLE\.test\(text\) && Number\(text\) <= LOW_STOCK_THRESHOLD_MAX\)/)
  assert.match(inventory, /getStockMovements\(row\.variantId\)/)
  assert.match(inventory, /setRetry\(\(value\) => value \+ 1\)/)
})

test('Overview Restock needed and Inventory alerts read the Inventory API (variants, not products)', async () => {
  const overview = await source('pages/admin/OverviewPage.jsx')
  assert.match(overview, /getInventorySummary\(\{ signal \}\), getInventory\(\{ status: 'alerts', pageSize: 5 \}, \{ signal \}\)/)
  assert.match(overview, /label="Restock needed" value=\{inventory\.summary\?\.restockNeeded \?\? '—'\}/)
  assert.match(overview, /Out-of-stock variants/)
  assert.doesNotMatch(overview, /inventoryRows|useCatalog|inventoryLink/)
})

test('no Inventory mock ownership or browser persistence remains', async () => {
  const files = await Promise.all(['data/mock-store.js', 'pages/admin/CatalogPages.jsx', 'pages/admin/OverviewPage.jsx', 'pages/admin/ProductEditorPage.jsx', 'api/inventory.js'].map(source))
  const all = files.join('\n')
  assert.doesNotMatch(all, /\b(adjustStock|setVariantStock|setStockThreshold|stockLog|inventoryRows|stockHistory|reservedUnits|SAMPLE_HISTORY|SEED_STOCK|inventoryLink)\b/)
  assert.doesNotMatch(files.filter((_, index) => index !== 3).join('\n'), /localStorage|sessionStorage/)
  assert.doesNotMatch(files[3], /localStorage|sessionStorage.*(?:stock|inventory)/i)
  assert.doesNotMatch(files[0], /stock:|\.stock \+|stockUnset: undefined/)
})

// Step 4F Gate 3/4: UX polish and the editor's side of one-stock consistency.
test('editor Save sends the stock it loaded for saved variants and leaves thresholds to Inventory', async () => {
  const { productPayload } = await import('../../src/api/products.js')
  const base = { images: [], archivedImages: [], optionSetup: [], archivedVariants: [], name: 'Tote', sku: 'TOTE-1', basePriceCents: 1000, baseSaleCents: null, isBestSeller: false, isKdRecommendation: false }
  const saved = { databaseId: '7', expectedOnHand: 5, id: 'default', options: {}, stock: 5, lowStockThreshold: 3 }
  const fresh = { id: 'default', options: {}, stock: 2, lowStockThreshold: 1 }
  const [one] = productPayload({ ...base, variants: [saved] }, { categories: [], brands: [] }).variants
  assert.deepEqual([one.id, one.onHand, one.expectedOnHand, 'threshold' in one], ['7', 5, 5, false])
  const [two] = productPayload({ ...base, variants: [fresh] }, { categories: [], brands: [] }).variants
  assert.deepEqual([two.id, two.onHand, 'expectedOnHand' in two, two.threshold], [null, 2, false, 1])
  const unset = productPayload({ ...base, variants: [{ ...saved, expectedOnHand: null, stockUnset: true }] }, { categories: [], brands: [] }).variants[0]
  assert.deepEqual([unset.onHand, unset.expectedOnHand], [null, null])
  const editor = await source('pages/admin/ProductEditorPage.jsx')
  assert.equal(editor.match(/\.\.\.loadedStock\(product, row\.databaseId\)/g).length, 2) // live and archived variants
})

test('Inventory panels: focus returns to the row without state set in an effect; pending and states are explicit', async () => {
  const page = await source('pages/admin/CatalogPages.jsx')
  const inventory = page.slice(page.indexOf('// Inventory ----'))
  assert.match(inventory, /const returnFocus = useRef\(null\)/)
  assert.match(inventory, /if \(panel \|\| !returnFocus\.current \|\| loadState !== 'ready'\) return/)
  assert.match(inventory, /tr\[data-variant="\$\{returnFocus\.current\}"\] \.is-action button`\) \?\? document\.querySelector\('\.admin-table-scroll'\)/)
  assert.match(inventory, /\}, \[panel, loadState\]\)/)
  assert.doesNotMatch(inventory, /setReturnFocus/)
  assert.match(inventory, /returnFocus\.current = panel\?\.row\.variantId \?\? null/)
  assert.match(inventory, /disabled=\{busy\} onClick=\{\(\) => save\(null\)\}/) // Remove threshold waits for the save
  assert.match(inventory, /if \(busy\) return/)
  assert.match(inventory, /loadingText="Saving…"/)
  assert.match(inventory, /'Loading inventory…'/)
  assert.match(inventory, /Inventory couldn’t be loaded\.[\s\S]*Try again/)
  assert.match(inventory, /Stock history couldn’t be loaded\.[\s\S]*Try again/)
  assert.match(inventory, /No stock matches these filters\./)
  assert.match(inventory, /if \(source === 'product_editor'\) return 'Product editor'|movement\.source === 'product_editor'\) return 'Product editor'/)
  assert.match(inventory, /return REASON_LABELS\[movement\.reason\] \?\? 'Stock change'/)
  assert.doesNotMatch(inventory, /dangerouslySetInnerHTML|innerHTML/)
})
