import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, test } from 'node:test'
import {
  createAdminProduct,
  commitProductSaveOperation,
  deleteAdminProduct,
  getAdminProduct,
  getAdminProductByCreationKey,
  getAdminProducts,
  getProductSaveOperation,
  loadPublicProducts,
  productForEditor,
  productPayload,
  openProductSaveOperation,
  resetPublicProductsForTests,
  saveAdminProduct,
  setAdminProductStatus,
  uploadProductSaveImage,
} from '../../src/api/products.js'

const originalFetch = globalThis.fetch
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
afterEach(() => { globalThis.fetch = originalFetch; resetPublicProductsForTests() })

const aggregate = {
  id: '1', status: 'draft', name: 'Test', slug: 'test', description: '', productSku: 'MASTER-1',
  category: null, brand: null, basePriceCents: 5000, salePriceCents: null,
  isBestSeller: true, isKdRecommendation: false, kdRecommendationOrder: null,
  media: [{ id: '11', key: 'media:11', mediaId: '21', src: '/media/a.webp', fileName: 'a.webp', description: 'A', position: 1, isActive: true }],
  options: [{ id: '31', key: 'option:31', name: 'Color', position: 1, isActive: true, values: [{ id: '41', key: 'value:41', label: 'Black', position: 1, isActive: true, priceAdjustmentCents: 500 }]}],
  variants: [{ id: '51', key: '41', valueIds: ['41'], sku: 'BLACK-1', priceOverrideCents: null, salePriceOverrideCents: null, onHand: 4, reserved: 1, available: 3, threshold: 2, stockState: 'in_stock', mediaId: '11', media: { id: '11', key: 'media:11' }, isActive: true }],
}

test('Product API functions use list, detail, create, aggregate save, lifecycle, and delete contracts', async () => {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? 'GET', headers: options.headers, body: options.body && JSON.parse(options.body) })
    if ((options.method ?? 'GET') === 'DELETE') return new Response(null, { status: 204 })
    if (url.includes('?')) return json({ items: [], pagination: { page: 1, pageSize: 10, total: 0, pages: 1 }, counts: {} })
    return json({ product: aggregate }, options.method === 'POST' ? 201 : 200)
  }
  await getAdminProducts({ page: 1, pageSize: 10, search: '', status: '', category: '', brand: '' })
  const loaded = await getAdminProduct('1')
  const recovered = await getAdminProductByCreationKey('d61b6795-1e72-47cc-b48f-b2f5e2c89017')
  const created = await createAdminProduct({ brandId: '2', categoryId: '3' }, 'd61b6795-1e72-47cc-b48f-b2f5e2c89017')
  await saveAdminProduct('1', { name: null })
  await setAdminProductStatus('1', 'archived')
  await deleteAdminProduct('1')
  assert.deepEqual(calls.map(({ method }) => method), ['GET','GET','GET','POST','PUT','PATCH','DELETE'])
  assert.equal(calls[1].url, '/api/v1/admin/products/1')
  assert.equal(calls[2].url, '/api/v1/admin/products/creation/d61b6795-1e72-47cc-b48f-b2f5e2c89017')
  assert.deepEqual(calls[3].body, { brandId: '2', categoryId: '3' })
  assert.equal(calls[3].headers['Idempotency-Key'], 'd61b6795-1e72-47cc-b48f-b2f5e2c89017')
  assert.deepEqual(calls[5].body, { status: 'archived' })
  assert.deepEqual(loaded, aggregate)
  assert.deepEqual(recovered, aggregate)
  assert.deepEqual(created, aggregate)
})

test('successful Admin Product changes invalidate the shared Home and Cart catalogue', async () => {
  let publicReads = 0
  globalThis.fetch = async (url, options = {}) => {
    if (url === '/api/v1/storefront/products') return json({ products: [{ id: String(++publicReads) }] })
    assert.equal(options.method, 'PUT')
    return json({ product: aggregate })
  }
  assert.deepEqual(await loadPublicProducts(), { products: [{ id: '1' }] })
  await saveAdminProduct('1', { name: 'Changed merchandising' })
  assert.deepEqual(await loadPublicProducts(), { products: [{ id: '2' }] })
  assert.equal(publicReads, 2)
})

test('Product editor adapter preserves stable Media, Option, Value, Variant, stock, and pricing identities', () => {
  const editor = productForEditor(aggregate)
  assert.equal(editor.images[0].associationId, '11')
  assert.equal(editor.optionSetup[0].databaseId, '31')
  assert.equal(editor.optionSetup[0].values[0].databaseId, '41')
  assert.equal(editor.variants[0].databaseId, '51')
  assert.equal(editor.variants[0].reserved, 1)
  const payload = productPayload(editor, { categories: [], brands: [] })
  assert.equal(payload.media[0].id, '11')
  assert.equal(payload.media[0].description, 'A')
  assert.equal(payload.options[0].values[0].id, '41')
  assert.equal(payload.variants[0].id, '51')
  assert.equal(payload.variants[0].mediaKey, 'media:11')
})

test('staged product media keeps stable temporary references through upload and commit', async () => {
  const key = 'd61b6795-1e72-47cc-b48f-b2f5e2c89017'
  const imageKey = 'f61b6795-1e72-47cc-b48f-b2f5e2c89017'
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method ?? 'GET', headers: options.headers, body: options.body })
    if (url.endsWith('/commit')) return json({ operation: { key, state: 'completed' }, product: aggregate })
    if (url.includes('/media/')) return json({ image: { key: imageKey, state: 'staged' } })
    return json({ operation: { key, state: 'open', images: [] } })
  }
  await getProductSaveOperation(key)
  await openProductSaveOperation(key, { productId: null })
  const file = new Blob(['image-bytes'], { type: 'image/png' })
  await uploadProductSaveImage(key, { clientImageKey: imageKey, file: Object.assign(file, { name: 'test.png' }) })
  await commitProductSaveOperation(key, { media: [{ key: imageKey, mediaId: null, stagedImageKey: imageKey }] })
  assert.deepEqual(calls.map(({ method }) => method), ['GET', 'PUT', 'PUT', 'POST'])
  assert.equal(calls[1].url, `/api/v1/admin/product-save-operations/${key}`)
  assert.equal(calls[2].url, `/api/v1/admin/product-save-operations/${key}/media/${imageKey}`)
  assert.equal(calls[2].headers['Content-Type'], 'image/png')
  assert.equal(calls[2].headers['X-File-Name'], 'test.png')
  assert.equal(calls[3].url, `/api/v1/admin/product-save-operations/${key}/commit`)

  const editor = productForEditor(aggregate)
  editor.images.push({ id: imageKey, stagedImageKey: imageKey, src: 'blob:local-preview', alt: 'Preview' })
  editor.variants[0].imageId = imageKey
  const payload = productPayload(editor, { categories: [], brands: [] })
  assert.deepEqual(payload.media[1], { id: null, key: imageKey, mediaId: null, stagedImageKey: imageKey, position: 2, isActive: true, description: 'Preview' })
  assert.equal(payload.variants[0].mediaKey, imageKey)
})

test('Admin Product pages are API-backed; the mock seed remains only for Admin mock pages (storefront: frontend-storefront-products)', async () => {
  const [list, editor, store, seed] = await Promise.all([
    readFile(new URL('../../src/pages/admin/CatalogPages.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/data/mock-store.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/data/mock-storefront.js', import.meta.url), 'utf8'),
  ])
  assert.match(list, /getAdminProducts/)
  assert.match(editor, /getAdminProduct/)
  assert.match(editor, /commitProductSaveOperation/)
  assert.match(editor, /openProductSaveOperation/)
  assert.match(editor, /uploadProductSaveImage/)
  assert.match(editor, /getProductSaveOperation/)
  assert.match(editor, /setAdminProductStatus/)
  assert.match(editor, /deleteAdminProduct/)
  // Order history no longer blocks Delete: one destructive confirmation, no blocking modal.
  assert.match(editor, /onSelect: \(\) => setConfirming\(true\)/)
  assert.match(editor, /message="Only a product that was never ordered can be deleted\. Historical orders will remain unchanged\."/)
  // Archive-only once ordered (D26): a refused delete offers Archive.
  assert.match(editor, /error\.code === 'product_ordered'[\s\S]*setArchiveOffer\(true\)/)
  assert.match(editor, /confirmLabel="Archive product"/)
  assert.doesNotMatch(editor, /deleteBlocked|hasOrderHistory|product_has_orders|Archive it instead/)
  // A configurable product (live options) has no Product SKU field, check or payload value; variants own theirs.
  assert.match(editor, /const configurable = liveGroups\(form\.groups\)\.length > 0/)
  assert.match(editor, /\{!configurable && <Input \{\.\.\.field\('sku', 'sku'\)\} label="SKU" maxLength=\{24\} required \/>\}/)
  assert.match(editor, /if \(!liveGroups\(form\.groups\)\.length && !form\.sku\.trim\(\)\) errors\['product-sku'\]/)
  assert.match(editor, /sku: liveGroups\(form\.groups\)\.length \? '' : form\.sku\.trim\(\),/)
  assert.doesNotMatch(editor, /Variant SKUs start from this SKU/)
  // A variant waiting on an archived option still names its values: productPayload reads variant.options
  // (it threw on undefined, so archiving a saved product's last option could never be saved).
  assert.match(editor, /optionSetup\.flatMap\(\(option\) =>\s*option\.values\.map\(\(value\) => \[value\.key, \{ option: option\.id,/)
  assert.match(editor, /options: Object\.fromEntries\(values\.map\(\(value\) => \[value\.option, value\.label\]\)\),/)
  assert.doesNotMatch(editor, /saveProduct|setProductStatus|deleteProduct|setVariantStock/)
  assert.doesNotMatch(`${list}\n${editor}`, /localStorage/)
  assert.match(editor, /readProductDraft\(draftScope\)/)
  assert.match(editor, /IndexedDB|product-save-drafts/)
  assert.match(seed, /export const MOCK_PRODUCTS/)
  assert.match(store, /useStorefrontCatalog/)
})
