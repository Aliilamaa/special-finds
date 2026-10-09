import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const pageUrl = new URL('../../src/pages/admin/CatalogPages.jsx', import.meta.url)
const adminUiUrl = new URL('../../src/components/admin/AdminUI.jsx', import.meta.url)
const adminCssUrl = new URL('../../src/components/admin/admin.css', import.meta.url)
const homeUrl = new URL('../../src/pages/storefront/HomePage.jsx', import.meta.url)

test('Brand loading, failure, and true-empty states are distinct and recoverable', async () => {
  const source = await readFile(pageUrl, 'utf8')
  assert.match(source, /function BrandsSkeleton\(\)/)
  assert.match(source, /brand-grid brand-grid--loading/)
  assert.match(source, /Brands couldn’t be loaded\. Check your connection, then try again\./)
  assert.match(source, /No brands yet\.[\s\S]*Add brand/)
})

test('Brand form keeps one-logo upload recovery and precise save feedback', async () => {
  const source = await readFile(pageUrl, 'utf8')
  assert.match(source, /label="Brand name"/)
  assert.match(source, /A brand with this name already exists\./)
  assert.match(source, /Retry upload/)
  assert.match(source, /Wait for the logo upload to finish\./)
  assert.match(source, /Your changes are still here; try again\./)
  assert.doesNotMatch(source, /Mock Products keep matching/)
})

test('Brand lifecycle confirms archive, keeps reactivate direct, and blocks referenced deletes', async () => {
  const source = await readFile(pageUrl, 'utf8')
  assert.match(source, /function ArchiveBrandDialog/)
  assert.match(source, /This hides the brand from the storefront\. Products and the logo will not be changed\./)
  assert.match(source, /Brand was not archived\. Nothing changed; try again\./)
  assert.match(source, /setAdminBrandStatus\(brand\.id, 'active'\)/)
  assert.match(source, /deleting\?\.productCount \? \[brandBlocker/)
  assert.doesNotMatch(source, /deleteAdminBrand\(deleting\.id\)[\s\S]{0,80}setDeleting\(null\)[\s\S]{0,80}await/)
})

test('Brand tabs and shared overlays expose keyboard and focus semantics', async () => {
  const [page, adminUi] = await Promise.all([
    readFile(pageUrl, 'utf8'),
    readFile(adminUiUrl, 'utf8'),
  ])
  assert.match(page, /role="tablist"/)
  assert.match(page, /role="tab"/)
  assert.match(page, /aria-selected=\{tab === item\.value\}/)
  assert.match(page, /ArrowRight:[\s\S]*ArrowLeft:/)
  assert.match(page, /role="tabpanel"/)
  assert.match(adminUi, /aria-haspopup="menu"/)
  assert.match(adminUi, /triggerRef\.current\.focus\(\)/)
})

test('Admin and storefront Brand logos use contained sizing and safe failure fallbacks', async () => {
  const [page, css, home] = await Promise.all([
    readFile(pageUrl, 'utf8'),
    readFile(adminCssUrl, 'utf8'),
    readFile(homeUrl, 'utf8'),
  ])
  assert.match(page, /function BrandCardLogo/)
  assert.match(page, /Preview unavailable/)
  assert.match(page, /onError=\{\(\) => setFailed\(true\)\}/)
  assert.match(css, /\.brand-card__logo img[\s\S]*object-fit: contain/)
  assert.match(home, /function StorefrontBrandLogo/)
  assert.match(home, /home-brand__placeholder/)
})
