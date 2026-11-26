import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'

const baseUrl = process.env.SF_QA_BASE_URL ?? 'http://localhost:5173'
const base = new URL(baseUrl)
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'Shop navigation QA is restricted to localhost or loopback.')
const output = path.resolve('work/shop-navigation-qa')
await mkdir(output, { recursive: true })

const browser = await chromium.launch({ headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
const page = await context.newPage()
const consoleErrors = []
const pageErrors = []
const failedProductRequests = []
const productResponses = []
const records = []

page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
page.on('pageerror', (error) => pageErrors.push(error.message))
page.on('requestfailed', (request) => {
  if (new URL(request.url()).pathname === '/api/v1/storefront/products') {
    failedProductRequests.push({ url: request.url(), failure: request.failure()?.errorText })
  }
})
page.on('response', (response) => {
  const url = new URL(response.url())
  if (url.pathname === '/api/v1/storefront/products') productResponses.push({ query: url.search, status: response.status() })
})

function record(name, details = '') {
  records.push(name)
  console.log(`PASS ${name}${details ? ` — ${details}` : ''}`)
}

function waitForProducts(search) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/v1/storefront/products' && url.search === search
  }, { timeout: 10000 }).catch((error) => {
    throw new Error(`${error.message}; observed product API responses: ${JSON.stringify(productResponses)}`)
  })
}

function waitForSearch(search) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url())
    return url.pathname === '/api/v1/storefront/products'
      && url.searchParams.get('search')?.toLowerCase() === search.toLowerCase()
      && !url.searchParams.has('limit')
  }, { timeout: 10000 })
}

async function waitForShop(name) {
  await page.waitForURL((url) => url.pathname === '/shop', { timeout: 10000 })
  await page.waitForFunction(() => {
    const count = document.querySelector('.shop-count')?.textContent ?? ''
    const query = new URLSearchParams(location.search).get('q')
    if (query && !count.includes(`for “${query}”`)) return false
    if (!query && count.includes(' for “')) return false
    return !count.includes('Loading products…') && Boolean(document.querySelector('.shop-grid .product-card__link') || document.querySelector('.shop-results .empty-state'))
  }, null, { timeout: 10000 })
  const state = await page.locator('.shop-results').evaluate((section) => {
    const first = section.querySelector('.shop-grid .product-card__link')?.closest('.product-card')
    const rect = first?.getBoundingClientRect()
    return {
      opacity: getComputedStyle(section).opacity,
      className: section.className,
      count: section.querySelectorAll('.shop-grid .product-card__link').length,
      label: section.querySelector('.shop-count')?.textContent?.trim() ?? '',
      firstCardVisibleInViewport: Boolean(rect && rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0),
    }
  })
  assert.equal(state.opacity, '1', `${name}: Shop results are still transparent (${state.className}).`)
  assert.ok(state.count > 0, `${name}: the expected product cards did not render (${state.label}).`)
  assert.ok(state.firstCardVisibleInViewport, `${name}: the first product card is outside the viewport.`)
  record(name, `${state.count} cards; ${state.label}`)
  return state
}

async function goHome() {
  if (await page.locator('nav[aria-label="Primary"] a[href="/"]:visible').count()) {
    await page.locator('nav[aria-label="Primary"] a[href="/"]:visible').click()
  } else {
    await page.getByRole('button', { name: 'Open menu' }).click()
    await page.locator('nav[aria-label="Mobile"] a[href="/"]').click()
  }
  await page.waitForURL((url) => url.pathname === '/', { timeout: 10000 })
}

async function goToShopFromNavigation() {
  if (await page.locator('nav[aria-label="Primary"] a[href="/shop"]:visible').count()) {
    await page.locator('nav[aria-label="Primary"] a[href="/shop"]:visible').click()
  } else {
    await page.getByRole('button', { name: 'Open menu' }).click()
    await page.locator('nav[aria-label="Mobile"] a[href="/shop"]').click()
  }
}

try {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
  const seed = await page.evaluate(async () => {
    const [productsResponse, storefrontResponse] = await Promise.all([
      fetch('/api/v1/storefront/products'),
      fetch('/api/v1/storefront'),
    ])
    if (!productsResponse.ok || !storefrontResponse.ok) throw new Error('Local public catalogue endpoints did not respond successfully.')
    return { products: await productsResponse.json(), storefront: await storefrontResponse.json() }
  })
  assert.ok(seed.products.products.length > 0, 'Local public catalogue has no products for navigation QA.')
  const product = seed.products.products.find((item) => item.slug && item.category?.name && item.brand?.name && item.name)
  assert.ok(product, 'The local public catalogue lacks a product with category, brand, and name for filter scenarios.')

  // Expand the local public catalogue in-memory to reproduce production's tall result section.
  const tallCatalog = {
    ...seed.products,
    products: Array.from({ length: 66 }, (_, index) => {
      const item = seed.products.products[index % seed.products.products.length]
      return index < seed.products.products.length ? item : {
        ...item,
        id: `${item.id}-qa-${index}`,
        slug: `${item.slug}-qa-${index}`,
      }
    }),
  }
  await page.route('**/api/v1/storefront/products*', (route) => {
    const url = new URL(route.request().url())
    if (route.request().method() === 'GET' && url.pathname === '/api/v1/storefront/products' && !url.search) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(tallCatalog) })
    }
    return route.continue()
  })
  await page.reload({ waitUntil: 'domcontentloaded' })

  await goToShopFromNavigation()
  await waitForShop('Home → Shop')
  await page.screenshot({ path: path.join(output, 'desktop-home-to-shop.png') })

  await goHome()
  await goToShopFromNavigation()
  await waitForShop('Repeated Home ↔ Shop navigation')

  await page.locator('.shop-grid a[href^="/product/"]').first().click()
  await page.waitForURL((url) => url.pathname.startsWith('/product/'), { timeout: 10000 })
  await page.locator('.pdp').waitFor({ state: 'visible', timeout: 10000 })
  await page.locator('.pdp .back-button').click()
  await waitForShop('Product page → Shop')

  await page.locator('.shop-grid a[href^="/product/"]').first().click()
  await page.waitForURL((url) => url.pathname.startsWith('/product/'), { timeout: 10000 })
  await page.locator('.pdp').waitFor({ state: 'visible', timeout: 10000 })
  await page.goBack()
  await waitForShop('Browser Back → Shop')
  await page.goForward()
  await page.waitForURL((url) => url.pathname.startsWith('/product/'), { timeout: 10000 })
  await page.locator('.pdp').waitFor({ state: 'visible', timeout: 10000 })
  record('Browser back/forward navigation')

  await goHome()
  await page.getByRole('button', { name: /^Cart,/ }).click()
  await page.locator('dialog.sf-drawer--cart[open]').waitFor({ state: 'visible' })
  await page.locator('dialog.sf-drawer--cart a.cart-more').click()
  await waitForShop('Cart → Shop')

  await goHome()
  const categoryHref = await page.locator('a.home-cat[href^="/shop?category="]').first().getAttribute('href')
  assert.ok(categoryHref, 'Homepage has no Category link to Shop.')
  const usefulCategory = await page.evaluate(async (href) => {
    const url = new URL(href, location.origin)
    const query = new URLSearchParams(url.search)
    const result = await fetch(`/api/v1/storefront/products?${query}`).then((response) => response.json())
    return result.products?.length > 0
  }, categoryHref)
  if (usefulCategory) {
    await page.locator(`a.home-cat[href="${categoryHref}"]`).click()
    await waitForShop('Category navigation → Shop')
  } else {
    const links = await page.locator('a.home-cat[href^="/shop?category="]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('href')))
    const candidate = await page.evaluate(async (hrefs) => {
      for (const href of hrefs) {
        const url = new URL(href, location.origin)
        const result = await fetch(`/api/v1/storefront/products${url.search}`).then((response) => response.json())
        if (result.products?.length) return href
      }
      return null
    }, links)
    assert.ok(candidate, 'No homepage Category has products in the local catalogue.')
    await page.locator(`a.home-cat[href="${candidate}"]`).click()
    await waitForShop('Category navigation → Shop')
  }

  await page.goto(new URL(`/product/${product.slug}`, baseUrl).href, { waitUntil: 'domcontentloaded' })
  await page.locator('.pdp-brand a[href^="/shop?brand="]').click()
  await waitForShop('Brand navigation → Shop')
  assert.ok(new URL(page.url()).searchParams.has('brand'), 'Expected product brand navigation to apply a Shop brand filter.')

  await page.goto(new URL('/shop', baseUrl).href, { waitUntil: 'domcontentloaded' })
  await waitForShop('Direct Shop URL')

  const categoryLabel = page.locator('.shop-sidebar .shop-filter').nth(0).locator('label.shop-option').filter({ hasText: product.category.name }).first()
  const categoryResponse = waitForProducts(`?category=${product.category.slug}`)
  await categoryLabel.click()
  await page.waitForURL((url) => url.pathname === '/shop' && url.searchParams.has('category'), { timeout: 10000 })
  assert.equal((await categoryResponse).status(), 200)
  await waitForShop('Apply Category filter')

  const brandLabel = page.locator('.shop-sidebar .shop-filter').nth(1).locator('label.shop-option').filter({ hasText: product.brand.name }).first()
  const brandResponse = waitForProducts(`?category=${product.category.slug}&brand=${product.brand.slug}`)
  await brandLabel.click()
  await page.waitForURL((url) => url.searchParams.has('brand'), { timeout: 10000 })
  assert.equal((await brandResponse).status(), 200)
  await waitForShop('Apply Brand filter')

  const sort = page.locator('.shop-sort select')
  const sortValue = await sort.locator('option').nth(1).getAttribute('value')
  assert.ok(sortValue, 'Shop has no non-default sort option.')
  const sortResponse = waitForProducts(`?category=${product.category.slug}&brand=${product.brand.slug}&sort=${sortValue}`)
  await sort.selectOption(sortValue)
  await page.waitForURL((url) => url.searchParams.has('sort'), { timeout: 10000 })
  assert.equal((await sortResponse).status(), 200)
  await waitForShop('Apply sort')

  await goHome()
  const search = page.getByLabel('Search products')
  await search.fill(product.name)
  const searchResponse = waitForSearch(product.name)
  await page.locator('.sf-search__all').click()
  await page.waitForURL((url) => url.pathname === '/shop' && url.searchParams.has('q'), { timeout: 10000 })
  assert.equal((await searchResponse).status(), 200)
  await waitForShop('Search → Shop')

  await page.locator('.shop-sidebar .shop-clear').click()
  await page.waitForURL((url) => url.pathname === '/shop' && !url.searchParams.has('q') && !url.searchParams.has('category') && !url.searchParams.has('brand'), { timeout: 10000 })
  await waitForShop('Clear filters')
  await sort.selectOption('')
  await page.waitForURL((url) => !url.searchParams.has('sort'), { timeout: 10000 })
  record('Clear sort')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' })
  await goToShopFromNavigation()
  await waitForShop('Mobile menu → Shop')
  await page.screenshot({ path: path.join(output, 'mobile-menu-to-shop.png'), fullPage: false })

  await page.getByRole('button', { name: /Filters/ }).click()
  const mobileDrawer = page.locator('dialog.sf-drawer[open]')
  await mobileDrawer.waitFor({ state: 'visible' })
  const mobileCategoryResponse = waitForProducts(`?category=${product.category.slug}`)
  await mobileDrawer.locator('.shop-filter').nth(0).locator('label.shop-option').filter({ hasText: product.category.name }).first().click()
  await page.waitForURL((url) => url.searchParams.has('category'), { timeout: 10000 })
  assert.equal((await mobileCategoryResponse).status(), 200)
  await waitForShop('Mobile Category filter')
  await mobileDrawer.getByRole('button', { name: 'Clear filters' }).click()
  await page.waitForURL((url) => !url.searchParams.has('category'), { timeout: 10000 })
  await waitForShop('Mobile clear filters')
  await mobileDrawer.locator('button.dialog__close').click()
  record('Mobile filter drawer and responsive Shop layout')
  await page.screenshot({ path: path.join(output, 'mobile-shop.png'), fullPage: false })

  assert.deepEqual(consoleErrors, [], 'Browser console errors occurred.')
  assert.deepEqual(pageErrors, [], 'Uncaught browser errors occurred.')
  assert.ok(productResponses.every(({ status }) => status === 200), 'A storefront product response was not HTTP 200.')
  const unexpectedProductFailures = failedProductRequests.filter(({ failure }) => failure !== 'net::ERR_ABORTED')
  assert.deepEqual(unexpectedProductFailures, [], 'A storefront product request failed.')
  console.log(`Product API responses: ${JSON.stringify(productResponses)}`)
  console.log(`Console errors captured: ${consoleErrors.length}${consoleErrors.length ? ` ${JSON.stringify(consoleErrors)}` : ''}`)
  console.log(`Browser page errors: ${pageErrors.length}; failed product requests: ${unexpectedProductFailures.length}; canceled requests: ${JSON.stringify(failedProductRequests.filter(({ failure }) => failure === 'net::ERR_ABORTED'))}`)
  console.log(`Scenarios passed: ${records.length}`)
} finally {
  await context.close()
  await browser.close()
}
