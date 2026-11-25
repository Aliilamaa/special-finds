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

test('the storefront Brands row is a centred serif label over an open logo-only grid that still links to Shop', async () => {
  const [home, css, copy] = await Promise.all([
    readFile(homeUrl, 'utf8'),
    readFile(new URL('../../src/pages/storefront/home.css', import.meta.url), 'utf8'),
    readFile(new URL('../../src/data/mock-store.js', import.meta.url), 'utf8'),
  ])
  assert.match(copy, /brandsTitle: 'Brands',/)
  assert.doesNotMatch(copy, /Shop by brand/)
  assert.match(home, /<h2 className="home-brands__title" id="home-brands-title">/)
  assert.doesNotMatch(home, /<SignatureHeading id="home-brands-title">/)
  assert.match(home, /home-brands\$\{shownBrands\.length <= 4 \? ' is-compact-row' : ''\}/)
  // Only brands Shop can filter by (carried by a public product): Shop drops any other ?brand=.
  assert.match(home, /brands\.filter\(\(brand\) => products\.some\(\(product\) => product\.brand\?\.slug === brand\.slug\)\)/)
  assert.match(home, /productList\.status === 'error' \? brands : \[\]/)
  assert.match(home, /\{shownBrands\.length > 0 && \(/)
  assert.match(home, /<Link className="home-brand" to=\{`\/shop\?brand=\$\{brand\.slug\}`\}>/)
  const title = /\.home-brands__title \{[^}]*\}/.exec(css)[0]
  assert.match(title, /font-family: var\(--font-heading\)/); assert.match(title, /text-transform: uppercase/); assert.match(title, /text-align: center/)
  assert.match(/\.home-brands__title::after \{[^}]*\}/.exec(css)[0], /width: 44px;[\s\S]*height: 3px/)
  // No cells, borders, plates or hover fills: the marks carry the row.
  for (const rule of css.match(/\.home-brands?(?![\w-])[^{]*\{[^}]*\}/g)) assert.doesNotMatch(rule, /border(?!-radius)|background|aspect-ratio/, rule)
  assert.match(/\.home-brand img \{[^}]*\}/.exec(css)[0], /width: auto;[\s\S]*max-width: min\(100%, calc\(var\(--brand-logo-height\) \* 4\)\);[\s\S]*height: var\(--brand-logo-height\);[\s\S]*object-fit: contain;[\s\S]*mix-blend-mode: multiply/)
  // Logo height per breakpoint: phone 36, tablet 42, desktop 48.
  assert.deepEqual(css.match(/--brand-logo-height: \d+px/g), ['--brand-logo-height: 36px', '--brand-logo-height: 42px', '--brand-logo-height: 48px'])
  assert.match(css, /grid-template-columns: repeat\(5, minmax\(0, 1fr\)\)/)
  assert.match(css, /\.home-brands > li \{\s*min-width: 0;/)
  assert.match(css, /\.home-brand__placeholder \{[^}]*max-width: 100%;[^}]*overflow: hidden;[^}]*text-overflow: ellipsis;/)
})
