import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const pageUrl = new URL('../../src/pages/admin/CatalogPages.jsx', import.meta.url)
const adminUiUrl = new URL('../../src/components/admin/AdminUI.jsx', import.meta.url)
const adminCssUrl = new URL('../../src/components/admin/admin.css', import.meta.url)

test('Category loading, load failure, and empty states preserve structure and offer recovery', async () => {
  const source = await readFile(pageUrl, 'utf8')
  assert.match(source, /function CategoriesSkeleton\(\)/)
  assert.match(source, /cat-grid cat-grid--loading/)
  assert.match(source, /Categories couldn’t be loaded\. Check your connection, then try again\./)
  assert.doesNotMatch(source, /categoryError\?\.message/)
  assert.match(source, /No categories yet\.[\s\S]*Add category/)
})

test('Category form uses the custom accessible parent selector and precise pending/error states', async () => {
  const [page, adminUi] = await Promise.all([
    readFile(pageUrl, 'utf8'),
    readFile(adminUiUrl, 'utf8'),
  ])
  assert.match(page, /<SelectMenu[\s\S]*id="category-parent"/)
  assert.match(page, /parentOptions\(categories, node\?\.id\)/)
  assert.match(page, /A category named “\$\{name\}” already exists here\./)
  assert.match(page, /busyLabel=\{formPending === 'uploading' \? 'Uploading…' : 'Saving…'\}/)
  assert.match(page, /Your changes are still here; try again\./)
  assert.match(adminUi, /role="combobox"/)
  assert.match(adminUi, /role="listbox"/)
  assert.match(adminUi, /ArrowDown:[\s\S]*ArrowUp:[\s\S]*Home:[\s\S]*End:/)
  assert.match(adminUi, /event\.key === 'Escape'/)
})

test('single-image UX keeps a stable card aspect, announces upload, truncates filenames, and retries safely', async () => {
  const [page, css] = await Promise.all([
    readFile(pageUrl, 'utf8'),
    readFile(adminCssUrl, 'utf8'),
  ])
  assert.match(page, /Retry upload/)
  assert.match(page, /role="status">Uploading category image/)
  assert.match(page, /cat-image-filename/)
  assert.match(page, /URL\.revokeObjectURL/)
  assert.match(page, /mediaUploadMessage\(error\)/)
  assert.match(css, /\.cat-image-preview[\s\S]*aspect-ratio: 16 \/ 10/)
  assert.match(css, /\.cat-image-filename[\s\S]*text-overflow: ellipsis/)
})

test('Category lifecycle UX confirms archive, explains effective hiding, and preserves failed mutations', async () => {
  const source = await readFile(pageUrl, 'utf8')
  assert.match(source, /function ArchiveCategoryDialog/)
  assert.match(source, /Subcategory statuses will not change\./)
  assert.match(source, /Nothing changed; try again\./)
  assert.match(source, /It remains hidden while its parent is archived\./)
  assert.match(source, /Hidden with parent/)
  assert.match(source, /permanent/)
  assert.doesNotMatch(source, /deleteAdminCategory\(deleting\.id\)[\s\S]{0,80}setDeleting\(null\)[\s\S]{0,80}await/)
})

test('Category cards and controls retain responsive sizing, image fallback, and shared accessible menus', async () => {
  const [page, adminUi, css] = await Promise.all([
    readFile(pageUrl, 'utf8'),
    readFile(adminUiUrl, 'utf8'),
    readFile(adminCssUrl, 'utf8'),
  ])
  assert.match(page, /onError=\{\(\) => setFailed\(true\)\}/)
  assert.match(css, /grid-template-columns: repeat\(auto-fill, minmax\(min\(100%, 16\.5rem\), 1fr\)\)/)
  assert.match(css, /@media \(max-width: 24rem\)/)
  assert.match(adminUi, /aria-haspopup="menu"/)
  assert.match(adminUi, /triggerRef\.current\.focus\(\)/)
  assert.match(adminUi, /popup\.offsetHeight > below && above > below/)
})
