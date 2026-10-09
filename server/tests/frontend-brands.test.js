import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, test } from 'node:test'
import {
  createAdminBrand,
  deleteAdminBrand,
  getAdminBrands,
  productsWithBrands,
  publicBrandsForCatalog,
  resetAdminBrandsForTests,
  setAdminBrandStatus,
  updateAdminBrand,
} from '../../src/api/brands.js'

const originalFetch = globalThis.fetch
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })

const brand = {
  id: '10',
  name: 'Test Brand',
  slug: 'test-brand',
  position: 1,
  isActive: true,
  logo: {
    id: '90',
    url: '/media/brand.webp',
    fileName: 'brand.webp',
    contentType: 'image/webp',
    byteSize: 123,
  },
  productCount: 4,
}

afterEach(() => {
  globalThis.fetch = originalFetch
  resetAdminBrandsForTests()
})

test('Admin Brand load maps backend logos and preserves authoritative counts and lifecycle', async () => {
  globalThis.fetch = async () => json({ brands: [brand], counts: { all: 1, active: 1, archived: 0 } })
  const result = await getAdminBrands()
  assert.equal(result.brands[0].logo.src, '/media/brand.webp')
  assert.equal(result.brands[0].productCount, 4)
  assert.equal(result.brands[0].isActive, true)
  assert.deepEqual(result.counts, { all: 1, active: 1, archived: 0 })
})

test('Brand create, edit, archive, reactivate, and delete use the real API contracts', async () => {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method ?? 'GET'
    const body = options.body && JSON.parse(options.body)
    calls.push({ url, method, body })
    if (method === 'POST') return json({ brand }, 201)
    if (method === 'PUT') return json({ brand: { ...brand, name: body.name } })
    if (method === 'PATCH') return json({ brand: { ...brand, isActive: body.status === 'active' } })
    if (method === 'DELETE') return new Response(null, { status: 204 })
    return json({ brands: [brand], counts: { all: 1, active: 1, archived: 0 } })
  }

  const values = { name: 'Test Brand', logoMediaId: '90', position: 1 }
  await createAdminBrand(values)
  await updateAdminBrand('10', { ...values, name: 'Edited Brand' })
  await setAdminBrandStatus('10', 'archived')
  await setAdminBrandStatus('10', 'active')
  await deleteAdminBrand('10')

  const mutations = calls.filter(({ method }) => method !== 'GET')
  assert.deepEqual(mutations.map(({ method }) => method), ['POST', 'PUT', 'PATCH', 'PATCH', 'DELETE'])
  assert.deepEqual(mutations[0].body, values)
  assert.equal(mutations[1].url, '/api/v1/admin/brands/10')
  assert.deepEqual(mutations.slice(2, 4).map(({ body }) => body.status), ['archived', 'active'])
  assert.equal(mutations[4].url, '/api/v1/admin/brands/10')
})

test('blocked Brand delete preserves the backend-safe Product dependency reason', async () => {
  globalThis.fetch = async () => json({
    error: { code: 'brand_has_products', message: 'Brand cannot be deleted while products use it.' },
  }, 409)
  await assert.rejects(
    () => deleteAdminBrand('10'),
    (error) => error.status === 409 && error.message === 'Brand cannot be deleted while products use it.',
  )
})

test('public Brand adapter maps only the active backend response and supports no-logo Brands', () => {
  const publicBrands = [
    { id: '10', name: 'Visible', slug: 'visible', logo: { url: '/media/visible.webp', alt: 'Visible' } },
    { id: '11', name: 'Plain', slug: 'plain', logo: null },
  ]
  const brands = publicBrandsForCatalog({ brands: publicBrands })
  assert.equal(brands[0].logo.src, '/media/visible.webp')
  assert.equal(brands[1].logo, null)
  assert.deepEqual(brands.map(({ slug }) => slug), ['visible', 'plain'])
  assert.deepEqual(publicBrandsForCatalog({ brands: [] }), [])
})

test('temporary Product compatibility reads real Brand names without mutating either source', () => {
  const products = [{ id: 'p1', brand: 'Old Name', brandSlug: 'stable-brand' }]
  const brands = [{ id: 'b1', name: 'Current Name', slug: 'stable-brand' }]
  const productBefore = structuredClone(products)
  const brandBefore = structuredClone(brands)
  const result = productsWithBrands(products, brands)
  assert.equal(result[0].brand, 'Current Name')
  assert.deepEqual(products, productBefore)
  assert.deepEqual(brands, brandBefore)
})

test('Brand UI uses real APIs, backend counts, Media IDs, retryable uploads, and no mock ownership', async () => {
  const [page, store, seed, api, media, home, editor] = await Promise.all([
    readFile(new URL('../../src/pages/admin/CatalogPages.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/data/mock-store.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/data/mock-storefront.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/api/brands.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/api/media.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/pages/storefront/HomePage.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8'),
  ])
  assert.match(page, /logoMediaId: values\.logo\?\.id \?\? null/)
  assert.match(page, /uploadMedia\(file\)/)
  assert.match(page, /URL\.revokeObjectURL/)
  assert.match(page, /Retry upload/)
  assert.match(page, /brand\.productCount/)
  assert.match(page, /setAdminBrandStatus\(brand\.id/)
  assert.match(page, /deleteAdminBrand\(deleting\.id\)/)
  assert.match(page, /Brands couldn’t be loaded[\s\S]*Try again/)
  assert.doesNotMatch(page, /brandProductCount|saveBrand|setBrandActive\(|deleteBrand\(/)
  assert.doesNotMatch(store, /MOCK_BRANDS|saveBrand|setBrandActive|deleteBrand|brands: MOCK/)
  assert.doesNotMatch(seed, /MOCK_BRANDS/)
  assert.match(store, /publicBrandsForCatalog\(publicStorefront\.data\)/)
  assert.match(api, /apiRequest\('\/admin\/brands'/)
  assert.match(api, /invalidatePublicStorefront\(\)/)
  assert.match(media, /export const IMAGE_TYPES/)
  assert.match(home, /brand\.logo\.src/)
  assert.match(editor, /catalog\.brands\.map/)
  assert.doesNotMatch(`${store}\n${api}`, /localStorage|sessionStorage/)
  assert.doesNotMatch(`${page}\n${home}`, /dangerouslySetInnerHTML|\.innerHTML\s*=/)
})
