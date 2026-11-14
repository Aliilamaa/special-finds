import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const editorUrl = new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url)
const listUrl = new URL('../../src/pages/admin/CatalogPages.jsx', import.meta.url)
const cssUrl = new URL('../../src/components/admin/admin.css', import.meta.url)

test('Product list separates loading, error, and empty states with server pagination', async () => {
  const source = await readFile(listUrl, 'utf8')
  assert.match(source, /Loading Products/)
  assert.match(source, /Products couldn’t be loaded/)
  assert.match(source, /No products match these filters/)
  assert.match(source, /result\.pagination/)
})

test('new products stay local until a valid save; create and edit share required association controls', async () => {
  const source = await readFile(editorUrl, 'utf8')
  assert.doesNotMatch(source, /createAdminProductOnce|createRequest/)
  assert.match(source, /formFor\(null, \{ products: \[\] \}\)/)
  assert.match(source, /createAdminProduct\(payload, creationKey\.current\)/)
  assert.match(source, /getAdminProductByCreationKey\(nextKey\)/)
  assert.match(source, /sessionStorage\.setItem\(CREATION_KEY_STORAGE, nextKey\)/)
  assert.match(source, /sessionStorage\.getItem\(CREATION_PENDING_STORAGE\) === 'true'/)
  assert.match(source, /sessionStorage\.setItem\(CREATION_PENDING_STORAGE, 'true'\)[\s\S]*createAdminProduct\(payload, creationKey\.current\)/)
  assert.match(source, /sessionStorage\.removeItem\(CREATION_KEY_STORAGE\)[\s\S]*sessionStorage\.removeItem\(CREATION_PENDING_STORAGE\)/)
  assert.match(source, /navigate\(`\/admin\/products\/\$\{stored\.id\}`,[\s\S]*replace: true/)
  assert.match(source, /getAdminProduct\(id\)/)
  assert.match(source, /field\('brand', 'brandSlug'\)\} label="Brand" required/)
  assert.match(source, /field\('category', 'category'\)\} label="Category" required/)
  assert.match(source, /errors\['product-brand'\] = 'Choose a brand.'/)
  assert.match(source, /errors\['product-category'\] = 'Choose a category.'/)
  assert.match(source, /brandId: 'product-brand', categoryId: 'product-category'/)
})

test('unsaved Product work blocks application and browser navigation, while successful adoption keeps deferred media', async () => {
  const [source, main] = await Promise.all([
    readFile(editorUrl, 'utf8'),
    readFile(new URL('../../src/main.jsx', import.meta.url), 'utf8'),
  ])
  assert.match(main, /createBrowserRouter/)
  assert.match(source, /useBlocker\([\s\S]*dirty/)
  assert.match(source, /useBeforeUnload/)
  assert.match(source, /title="Leave without saving\?"/)
  assert.match(source, /blocker\.reset/)
  assert.match(source, /blocker\.proceed/)
  assert.match(source, /if \(!product\) return \[\]/)
  assert.match(source, /Ready after the product is saved/)
  assert.match(source, /Selected files stay on this device until you save the Product/)
  assert.match(source, /id === 'new' \? undefined : id/)
  assert.match(source, /adopt\(stored\)[\s\S]*navigate\(`\/admin\/products\/\$\{stored\.id\}`[\s\S]*setAdminProductStatus\(stored\.id, status\)/)
  assert.doesNotMatch(source, /releaseProductMedia\(media\.pending\)/)
})

test('Draft editing stays permissive while activation exposes actionable requirements', async () => {
  const source = await readFile(editorUrl, 'utf8')
  assert.match(source, /unfinished Draft saves/)
  assert.match(source, /Add at least one product image/)
  assert.match(source, /At least one variant must have stock greater than 0/)
  assert.doesNotMatch(source, /Object\.assign\(errors, undescribed/)
})

test('save and below-reserved states preserve work and require narrow acknowledgement', async () => {
  const source = await readFile(editorUrl, 'utf8')
  assert.match(source, /loading=\{saving\}[\s\S]*loadingText="Saving…"/)
  assert.match(source, /stock_below_reserved/)
  assert.match(source, /acknowledged stock/)
  assert.match(source, /Orders will not be changed/)
  assert.match(source, /Your changes are still here/)
})

test('Product Media, options, variants, accessibility, and responsive structures remain wired', async () => {
  const [source, css] = await Promise.all([readFile(editorUrl, 'utf8'), readFile(cssUrl, 'utf8')])
  assert.match(source, /role="tablist"/)
  assert.match(source, /role="tabpanel"/)
  assert.match(source, /Manage product media/)
  assert.match(source, /Manage options/)
  assert.match(source, /Manage variants/)
  assert.match(source, /Add variant/)
  assert.match(source, /Only explicitly present variant rows/)
  assert.match(source, /setVariantOption\(key, group, event\.target\.value\)/)
  assert.match(source, /Each option combination can have only one variant/)
  assert.match(source, /title=\{key\.startsWith\('manual:'\)[\s\S]*'Remove variant' : 'Deactivate variant'/)
  assert.match(source, /Icon name=\{key\.startsWith\('manual:'\)[\s\S]*'trash' : 'archive'/)
  assert.match(source, /const removeVariant = \(key\)[\s\S]*delete variants\[key\][\s\S]*setVariant\(key, 'removed', true\)/)
  assert.match(source, /Reserved \$\{saved\.reserved/)
  assert.match(source, /label=\{named\('On hand'\)\}/)
  assert.match(css, /\.pe-icon-action:focus-visible/)
  assert.match(css, /\.pe-icon-action:disabled/)
  assert.match(css, /@media \(max-width: 47\.9375rem\)/)
  assert.match(css, /@media \(max-width: 30rem\)/)
})
