import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, test } from 'node:test'
import {
  categoryTreeForUi,
  createAdminCategory,
  deleteAdminCategory,
  getAdminCategories,
  publicCategoriesForCatalog,
  resetAdminCategoriesForTests,
  setAdminCategoryStatus,
  updateAdminCategory,
} from '../../src/api/categories.js'

const originalFetch = globalThis.fetch
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })

const root = {
  id: '10',
  name: 'Bags',
  slug: 'bags',
  parentId: null,
  position: 1,
  isActive: true,
  image: {
    id: '90',
    url: '/media/category.webp',
    fileName: 'category.webp',
    contentType: 'image/webp',
    byteSize: 123,
  },
  directProductCount: 2,
  childCount: 1,
  productCount: 5,
  children: [{
    id: '11', name: 'Totes', slug: 'totes', parentId: '10', position: 1,
    isActive: true, image: null, directProductCount: 3, childCount: 0,
    productCount: 3, children: [],
  }],
}

afterEach(() => {
  globalThis.fetch = originalFetch
  resetAdminCategoriesForTests()
})

test('Admin Category load maps backend media URLs and preserves authoritative counts and hierarchy', async () => {
  globalThis.fetch = async () => json({ categories: [root], counts: { active: 2, archived: 0, total: 2 } })
  const result = await getAdminCategories()
  assert.equal(result.categories[0].image.src, '/media/category.webp')
  assert.equal(result.categories[0].productCount, 5)
  assert.equal(result.categories[0].children[0].parentId, '10')
})

test('Category create, subcategory, edit, archive, reactivate, and delete use the real API contracts', async () => {
  const calls = []
  globalThis.fetch = async (url, options) => {
    const body = options.body && JSON.parse(options.body)
    calls.push({ url, method: options.method, body })
    if (options.method === 'POST') return json({ category: root }, 201)
    if (options.method === 'PUT') return json({ category: { ...root, name: body.name } })
    if (options.method === 'PATCH') return json({ category: { ...root, isActive: body.status === 'active' } })
    if (options.method === 'DELETE') return new Response(null, { status: 204 })
    return json({ categories: [root], counts: { active: 2, archived: 0, total: 2 } })
  }

  const top = { name: 'Test', parentId: null, imageMediaId: '90', position: 1 }
  const child = { name: 'Child', parentId: '10', imageMediaId: null, position: 1 }
  await createAdminCategory(top)
  await createAdminCategory(child)
  await updateAdminCategory('10', { ...top, name: 'Edited' })
  await setAdminCategoryStatus('10', 'archived')
  await setAdminCategoryStatus('10', 'active')
  await deleteAdminCategory('10')

  const mutations = calls.filter(({ method }) => method !== 'GET')
  assert.deepEqual(mutations.map(({ method }) => method), ['POST', 'POST', 'PUT', 'PATCH', 'PATCH', 'DELETE'])
  assert.deepEqual(mutations[0].body, top)
  assert.equal(mutations[1].body.parentId, '10')
  assert.equal(mutations[2].url, '/api/v1/admin/categories/10')
  assert.deepEqual(mutations.slice(3, 5).map(({ body }) => body.status), ['archived', 'active'])
  assert.equal(mutations[5].url, '/api/v1/admin/categories/10')
})

test('blocked Category delete preserves and exposes the backend-safe reason', async () => {
  globalThis.fetch = async () => json({
    error: {
      code: 'category_has_children',
      message: 'Category cannot be deleted while it contains subcategories.',
    },
  }, 409)
  await assert.rejects(
    () => deleteAdminCategory('10'),
    (error) => error.status === 409 && error.message === 'Category cannot be deleted while it contains subcategories.',
  )
})

test('public Category adapter maps the backend tree without restoring omitted archived subtrees', () => {
  const publicTree = [{
    id: '10', name: 'Bags', slug: 'bags', image: { url: '/media/category.webp', alt: 'Bags' },
    children: [{ id: '11', name: 'Totes', slug: 'totes', image: null, children: [] }],
  }]
  const categories = publicCategoriesForCatalog({ categories: publicTree })
  assert.equal(categories[0].image.src, '/media/category.webp')
  assert.deepEqual(categories.map(({ slug }) => slug), ['bags'])
  assert.deepEqual(publicCategoriesForCatalog({ categories: [] }), [])
  assert.deepEqual(categoryTreeForUi(), [])
})

test('Category UI uses media IDs, backend counts, API lifecycle calls, and no Category mock ownership', async () => {
  const [page, store, seed, api, header, home, tree] = await Promise.all([
    readFile(new URL('../../src/pages/admin/CatalogPages.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/data/mock-store.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/data/mock-storefront.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/api/categories.js', import.meta.url), 'utf8'),
    readFile(new URL('../../src/components/storefront/SiteHeader.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/pages/storefront/HomePage.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/components/storefront/CategoryTree.jsx', import.meta.url), 'utf8'),
  ])
  assert.match(page, /imageMediaId: values\.image\?\.id \?\? null/)
  assert.match(page, /uploadMedia\(file\)/)
  assert.match(page, /plural\(node\.productCount, 'product'\)/)
  assert.match(page, /setAdminCategoryStatus\(node\.id/)
  assert.match(page, /deleteAdminCategory\(deleting\.id\)/)
  assert.doesNotMatch(page, /categoryProductCount|saveCategory|setCategoryActive/)
  assert.doesNotMatch(store, /MOCK_CATEGORIES|saveCategory|setCategoryActive|deleteCategory|categories: MOCK/)
  assert.doesNotMatch(seed, /MOCK_CATEGORIES|mock\/categories/)
  assert.match(store, /publicCategoriesForCatalog\(publicStorefront\.data\)/)
  assert.match(api, /apiRequest\('\/admin\/categories'/)
  assert.match(api, /invalidatePublicStorefront\(\)/)
  assert.doesNotMatch(`${page}\n${header}\n${home}\n${tree}`, /dangerouslySetInnerHTML|\.innerHTML\s*=/)
  assert.doesNotMatch(`${store}\n${api}`, /localStorage|sessionStorage/)
})
