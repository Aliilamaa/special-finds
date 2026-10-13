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

test('new Product creation survives effect replay and replaces /new with the returned Product route', async () => {
  const source = await readFile(editorUrl, 'utf8')
  assert.match(source, /const createRequest = useRef\(null\)/)
  assert.match(source, /createAdminProductOnce\(createRequest\)/)
  assert.match(source, /navigate\(`\/admin\/products\/\$\{created\.id\}`,[\s\S]*replace: true/)
  // The editor always loads the saved Product: a copy kept in history state went stale after Save + reload.
  assert.doesNotMatch(source, /createdProduct/)
  assert.match(source, /getAdminProduct\(id\)[\s\S]*setLoadState\('ready'\)/)
  assert.match(source, /catch\(\(\) => active && setLoadState\('error'\)\)/)
  assert.match(source, /Product couldn/)
  assert.match(source, /Try again/)
  assert.doesNotMatch(source, /createStarted/)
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
  assert.match(source, /Reserved \$\{saved\.reserved/)
  assert.match(source, /label=\{named\('On hand'\)\}/)
  assert.match(css, /@media \(max-width: 47\.9375rem\)/)
  assert.match(css, /@media \(max-width: 30rem\)/)
})
