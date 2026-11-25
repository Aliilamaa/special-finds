import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { chromium } from 'playwright'

const baseUrl = process.env.SF_QA_BASE_URL ?? 'http://localhost:5173'
const profile = process.env.SF_QA_PROFILE_DIR ?? join(tmpdir(), 'special-finds-qa-chromium')
const output = process.env.SF_QA_OUTPUT_DIR ?? join(tmpdir(), 'special-finds-qa-results')
const fixtureDir = join(tmpdir(), 'special-finds-qa-images')
const target = new URL(baseUrl)
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(target.hostname), 'Browser QA is restricted to localhost or loopback URLs.')
await Promise.all([mkdir(output, { recursive: true }), mkdir(fixtureDir, { recursive: true })])

const suffix = Date.now().toString().slice(-8)
const records = []
const measurements = []
const consoleErrors = []
const apiResponses = []
const failedRequests = []
const products = []
let browser

async function makeImage(index) {
  const color = [
    { r: 151, g: 55, b: 70, alpha: 1 },
    { r: 50, g: 105, b: 130, alpha: 1 },
    { r: 184, g: 133, b: 71, alpha: 1 },
    { r: 94, g: 133, b: 91, alpha: 1 },
    { r: 105, g: 82, b: 137, alpha: 1 },
    { r: 155, g: 97, b: 123, alpha: 1 },
    { r: 112, g: 112, b: 112, alpha: 1 },
    { r: 68, g: 105, b: 82, alpha: 1 },
  ][index % 8]
  const path = join(fixtureDir, `sf-qa-${suffix}-${index + 1}.png`)
  await sharp({ create: { width: 96, height: 96, channels: 4, background: color } }).png().toFile(path)
  return path
}

const images = await Promise.all(Array.from({ length: 8 }, (_, index) => makeImage(index)))

function record(name, status, details = '') {
  records.push({ name, status, details })
  console.log(`${status}: ${name}${details ? ` — ${details}` : ''}`)
}

async function measure(page, name) {
  const value = await page.evaluate(() => {
    const rect = (selector) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    const form = document.querySelector('#product-form')
    const main = document.querySelector('.admin-editor__main')
    const side = document.querySelector('.admin-editor__side')
    const status = document.querySelector('.admin-editor__status')
    const modal = document.querySelector('.pe-dialog .dialog__panel')
    const card = (title) => {
      const heading = [...document.querySelectorAll('.admin-card h2')].find((element) => element.textContent.trim() === title)
      const element = heading?.closest('.admin-card')
      if (!element) return null
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    return {
      viewport: { width: innerWidth, height: innerHeight },
      document: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      editor: rect('#product-form'),
      basics: rect('.admin-editor__main'),
      side: rect('.admin-editor__side'),
      status: status ? rect('.admin-editor__status') : null,
      statusGridColumn: status ? getComputedStyle(status).gridColumn : '',
      modal: modal ? (() => { const { x, y, width, height } = modal.getBoundingClientRect(); return { x, y, width, height } })() : null,
      cards: {
        basics: card('Product basics'),
        description: card('Description and details'),
        media: card('Product media'),
        options: card('Product options'),
        variants: card('Product variants'),
      },
      gridTemplateColumns: form ? getComputedStyle(form).gridTemplateColumns : '',
      basicsBeforeSide: main && side ? main.getBoundingClientRect().right <= side.getBoundingClientRect().left : null,
      mediaCards: document.querySelectorAll('.pe-media-grid[aria-label^="Product images"] .pe-media-card').length,
      descriptionInputs: document.querySelectorAll('.pe-media-card input').length,
    }
  })
  measurements.push({ name, ...value })
  return value
}

async function screenshot(page, name, fullPage = false) {
  await page.screenshot({ path: join(output, `${name}.png`), fullPage })
}

async function authStatus(page) {
  return page.evaluate(async () => {
    const response = await fetch('/api/v1/auth/me', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    const body = response.status === 200 ? await response.json() : null
    return { status: response.status, authenticatedAdmin: Boolean(body?.admin?.id) }
  })
}

async function clearIsolatedQaDraft(page) {
  return page.evaluate(async () => {
    const request = indexedDB.open('special-finds-product-drafts', 1)
    const database = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction('drafts', 'readwrite')
        const store = transaction.objectStore('drafts')
        const read = store.get('new')
        let removed = ''
        read.onsuccess = () => {
          const name = read.result?.form?.name ?? ''
          if (/^SF QA\b/.test(name)) {
            removed = name
            store.delete('new')
          }
        }
        read.onerror = () => reject(read.error)
        transaction.oncomplete = () => resolve(removed)
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error)
      })
    } finally { database.close() }
  })
}

async function waitForAdminSession(page) {
  const deadline = Date.now() + 15 * 60 * 1000
  while (Date.now() < deadline) {
    const path = new URL(page.url()).pathname
    const adminRoute = path === '/admin' || (path.startsWith('/admin/') && !path.startsWith('/admin/login'))
    if (adminRoute) {
      const first = await authStatus(page)
      if (first.authenticatedAdmin) {
        await page.waitForTimeout(300)
        const confirmed = await authStatus(page)
        if (confirmed.authenticatedAdmin) return confirmed
      }
    }
    await page.waitForTimeout(250)
  }
  throw new Error('Timed out waiting for a confirmed Admin session on /admin or /admin/*.')
}

async function selectReference(select) {
  await select.waitFor({ state: 'visible' })
  const choices = await select.locator('option').evaluateAll((items) => items.map(({ value, textContent, disabled }) => ({ value, label: textContent.trim(), disabled })))
  const choice = choices.find(({ value, label, disabled }) => value && !disabled && !/\(archived\)/i.test(label))
  assert.ok(choice, `No active choice in ${await select.getAttribute('id')}`)
  await select.selectOption(choice.value)
  return choice.label
}

async function fillBasics(page, name, sku) {
  await page.locator('#product-name').fill(name)
  await page.locator('#product-sku').fill(sku)
  await page.locator('#product-price').fill('18.50')
  const brand = await selectReference(page.locator('#product-brand'))
  const category = await selectReference(page.locator('#product-category'))
  return { brand, category }
}

async function chooseImages(page, files) {
  await page.getByRole('button', { name: 'Manage media' }).click()
  const dialog = page.getByRole('dialog', { name: 'Manage product media' })
  await dialog.waitFor({ state: 'visible' })
  const existingCards = await dialog.locator('.pe-media-grid .pe-media-card').count()
  for (let index = existingCards - 1; index >= 0; index -= 1) {
    const card = dialog.locator('.pe-media-grid .pe-media-card').nth(index)
    const fileName = await card.locator('.pe-media-card__file').textContent()
    if (!fileName?.trim().startsWith('sf-qa-')) continue
    await dialog.getByRole('button', { name: `Actions for image ${index + 1}` }).click()
    await dialog.getByRole('menuitem', { name: 'Archive', exact: true }).click()
    await card.waitFor({ state: 'detached' })
  }
  await dialog.locator('input[type="file"]').setInputFiles(files)
  await dialog.locator('.pe-media-grid .pe-media-card').first().waitFor({ state: 'visible' })
  assert.equal(await dialog.locator('.pe-media-grid .pe-media-card').count(), files.length)
  assert.equal(await dialog.locator('.pe-media-card input').count(), 0, 'No inline image description inputs should be visible.')
  return dialog
}

async function upload(dialog) {
  const button = dialog.getByRole('button', { name: /Upload selected images/ })
  assert.equal(await button.isEnabled(), true, 'Upload should work before product save.')
  await button.click()
  await dialog.getByText('Uploaded securely', { exact: true }).first().waitFor({ state: 'visible', timeout: 30000 })
}

async function saveProduct(page, name, { delayCommit = false, injectCommitFailure = false, duplicateClick = false } = {}) {
  const button = page.locator('button[form="product-form"]')
  const creating = /\/admin\/products\/new\/?$/.test(new URL(page.url()).pathname)
  const expectedName = await page.locator('#product-name').inputValue()
  if (!creating) await page.locator('.admin-toast__message').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {})
  if (delayCommit || injectCommitFailure) {
    let failed = false
    await page.route('**/api/v1/admin/product-save-operations/*/commit', async (route) => {
      if (!failed && injectCommitFailure) {
        failed = true
        await page.waitForTimeout(100)
        await screenshot(page, `${name}-during-commit-attempt`, true)
        await page.waitForTimeout(400)
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'staging_storage_unavailable', message: 'Private image staging is not configured.' } }) })
        return
      }
      if (delayCommit) {
        try {
          await page.waitForTimeout(100)
          await screenshot(page, `${name}-during-commit`, true)
          await measure(page, `${name}-during-commit`)
          await page.waitForTimeout(600)
        } catch {
          await route.abort().catch(() => {})
          return
        }
      }
      await route.continue()
    })
  }
  const countBefore = apiResponses.filter((item) => item.path.endsWith('/commit') && item.method === 'POST' && item.status === 200).length
  await button.click()
  if (duplicateClick) {
    await page.locator('#product-form').getByText('Saving product and image assignments…', { exact: true }).waitFor({ state: 'visible', timeout: 10000 })
    await button.click({ force: true }).catch(() => {})
  }
  if (injectCommitFailure) {
    await page.getByText(/Couldn’t save the product|retry Save/i).first().waitFor({ state: 'visible', timeout: 15000 })
    await screenshot(page, `${name}-commit-failure`, true)
    await button.click()
  }
  if (creating) {
    try {
      await page.waitForURL(/\/admin\/products\/\d+$/, { timeout: 15000, waitUntil: 'commit' })
    } catch {
      const latestCommit = apiResponses.filter((item) => item.path.endsWith('/commit') && item.method === 'POST').at(-1)
      const feedback = await page.locator('[role="alert"], [role="status"]').allTextContents().catch(() => [])
      throw new Error(`Create commit did not navigate: ${JSON.stringify({ url: page.url(), latestCommit, feedback })}`)
    }
  }
  else await page.locator('.admin-toast__message').getByText('Product saved.', { exact: true }).waitFor({ state: 'visible', timeout: 120000 })
  if (injectCommitFailure) await page.unroute('**/api/v1/admin/product-save-operations/*/commit')
  await page.locator('#product-name').waitFor({ state: 'visible' })
  const productId = page.url().match(/\/admin\/products\/(\d+)$/)?.[1]
  assert.ok(productId, 'Save should leave the editor at the persisted product URL.')
  const persisted = await page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/admin/products/${id}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    return { status: response.status, body: response.ok ? await response.json() : null }
  }, productId)
  assert.equal(persisted.status, 200, 'The Admin API must return the saved Product aggregate.')
  assert.equal(persisted.body?.product?.name, expectedName, 'The database-backed Admin API must contain the saved name.')
  const countAfter = apiResponses.filter((item) => item.path.endsWith('/commit') && item.method === 'POST' && item.status === 200).length
  if (duplicateClick) assert.equal(countAfter - countBefore, 1, 'A repeated Save should commit only once.')
  await screenshot(page, `${name}-after-save`, true)
  await measure(page, `${name}-after-save`)
  return page.url()
}

async function archiveProduct(page) {
  const actions = page.getByRole('button', { name: /^Actions for / })
  if (!await actions.count()) return
  await actions.click()
  const archive = page.getByRole('menuitem', { name: 'Archive', exact: true })
  if (await archive.count()) {
    await archive.click()
    await page.locator('.admin-toast__message').getByText('Product archived.', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  }
}

try {
  browser = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1440, height: 1000 },
  })
  const page = browser.pages()[0] ?? await browser.newPage()
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', (error) => consoleErrors.push(error.message))
  page.on('requestfailed', (request) => failedRequests.push({ method: request.method(), url: request.url(), error: request.failure()?.errorText ?? '' }))
  page.on('response', async (response) => {
    const url = new URL(response.url())
    if (url.origin === baseUrl && url.pathname.startsWith('/api/v1/')) {
      const result = { method: response.request().method(), path: url.pathname, status: response.status() }
      if (response.status() >= 400 || (result.method === 'POST' && url.pathname.endsWith('/commit'))) result.body = await response.text().catch(() => '')
      apiResponses.push(result)
    }
  })
  await page.goto(`${baseUrl}/admin`, { waitUntil: 'domcontentloaded' })
  let session = await authStatus(page)
  if (!session.authenticatedAdmin) {
    await page.goto(`${baseUrl}/admin/login`, { waitUntil: 'domcontentloaded' })
    console.log('Sign in manually in this isolated Chromium window. The browser QA will continue after /api/v1/auth/me confirms the Admin session.')
    session = await waitForAdminSession(page)
  }
  assert.deepEqual(session, { status: 200, authenticatedAdmin: true }, 'The local app must confirm the Admin session through /auth/me.')
  const recoveredQaDraft = await clearIsolatedQaDraft(page)
  if (recoveredQaDraft) record('Discard prior isolated QA draft', 'PASS', recoveredQaDraft)
  await page.goto(`${baseUrl}/admin/products/new`, { waitUntil: 'domcontentloaded' })
  assert.deepEqual(await authStatus(page), { status: 200, authenticatedAdmin: true }, 'Authentication must remain valid in the product editor before QA data is created.')
  await page.locator('#product-name').waitFor({ state: 'visible', timeout: 30000 })

  // Validation error state and baseline geometry.
  await page.locator('#product-name').fill(`SF QA Validation ${suffix}`)
  await page.locator('#product-brand').selectOption('')
  await page.locator('#product-category').selectOption('')
  await page.locator('#product-sku').fill('')
  await page.locator('#product-price').fill('')
  await page.getByRole('button', { name: 'Save product', exact: false }).click()
  await page.getByText('Choose a brand.', { exact: true }).waitFor({ state: 'visible' })
  await screenshot(page, 'validation-error', true)
  const validationLayout = await measure(page, 'validation-error')
  assert.ok(validationLayout.cards.basics && validationLayout.cards.description && validationLayout.cards.media)
  assert.ok(validationLayout.cards.description.y > validationLayout.cards.basics.y)
  assert.ok(validationLayout.document.scrollWidth <= validationLayout.document.clientWidth, 'Validation errors must not create horizontal overflow.')
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('#product-name').waitFor({ state: 'visible' })
  record('Validation errors remain beside their fields without breaking editor layout', 'PASS')

  // Scenario A: explicit pre-save upload, recoverable upload and commit failures, idempotent final save.
  const simpleName = `SF QA Simple ${suffix}`
  const simpleSku = `QA-S-${suffix}`
  await fillBasics(page, simpleName, simpleSku)
  await screenshot(page, 'simple-before-save', true)
  const beforeSaveLayout = await measure(page, 'simple-before-save')
  assert.ok(beforeSaveLayout.cards.basics && beforeSaveLayout.cards.description && beforeSaveLayout.cards.media && beforeSaveLayout.cards.options && beforeSaveLayout.cards.variants)
  assert.equal(beforeSaveLayout.cards.basics.x, beforeSaveLayout.cards.description.x)
  assert.equal(beforeSaveLayout.cards.media.x, beforeSaveLayout.cards.options.x)
  assert.ok(beforeSaveLayout.cards.variants.x > beforeSaveLayout.cards.options.x)
  assert.equal(beforeSaveLayout.cards.options.y, beforeSaveLayout.cards.variants.y)
  const simpleMedia = await chooseImages(page, [images[0]])
  assert.equal(await simpleMedia.locator('.pe-media-grid .pe-media-card').count(), 1)
  await screenshot(page, 'media-one-image', true)
  let failUpload = true
  await page.route('**/api/v1/admin/product-save-operations/*/media/*', async (route) => {
    if (failUpload) {
      failUpload = false
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'staging_storage_unavailable', message: 'Private image staging is not configured.' } }) })
      return
    }
    await page.waitForTimeout(100)
    await screenshot(page, 'simple-during-upload', true)
    await measure(page, 'simple-during-upload')
    await page.waitForTimeout(600)
    await route.continue()
  })
  await simpleMedia.getByRole('button', { name: /Upload selected images/ }).click()
  await simpleMedia.getByText(/Upload failed/).first().waitFor({ state: 'visible' })
  await screenshot(page, 'simple-upload-failure', true)
  await page.unroute('**/api/v1/admin/product-save-operations/*/media/*')
  await upload(simpleMedia)
  await simpleMedia.getByRole('button', { name: 'Done', exact: true }).click()
  await saveProduct(page, 'simple', { delayCommit: true, injectCommitFailure: true, duplicateClick: true })
  products.push({ name: simpleName, sku: simpleSku, url: page.url(), kind: 'simple' })
  await page.locator('#product-name').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#product-name').inputValue(), simpleName)
  await page.getByRole('button', { name: 'Manage media' }).click()
  const savedMedia = page.getByRole('dialog', { name: 'Manage product media' })
  assert.equal(await savedMedia.locator('.pe-media-grid .pe-media-card').count(), 1, 'The saved image must persist on reopen.')
  assert.equal(await savedMedia.locator('.pe-media-card input').count(), 0, 'No image description input should appear.')
  await savedMedia.getByRole('button', { name: 'Done', exact: true }).click()
  const editedDescription = `Edited locally ${suffix}`
  await page.locator('#product-description').fill(editedDescription)
  await saveProduct(page, 'simple-existing-edit')
  const editedRecord = await page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/admin/products/${id}`, { credentials: 'same-origin' })
    return response.json()
  }, page.url().match(/\/admin\/products\/(\d+)$/)?.[1])
  assert.equal(editedRecord.product.description, editedDescription)
  record('Existing product editing persists through the Admin API', 'PASS')
  await page.getByRole('button', { name: 'Manage media' }).click()
  const mediaForEight = page.getByRole('dialog', { name: 'Manage product media' })

  // Scenario D: eight-card gallery, order, removal, modal bounds, and accessible Done.
  await mediaForEight.locator('input[type="file"]').setInputFiles(images.slice(1))
  assert.equal(await mediaForEight.locator('.pe-media-grid .pe-media-card').count(), 8)
  assert.equal(await mediaForEight.locator('.pe-media-card input').count(), 0)
  await screenshot(page, 'media-eight-images-desktop', true)
  const bounds = await measure(page, 'media-eight-images-desktop')
  assert.ok(bounds.modal && bounds.modal.x >= 0 && bounds.modal.x + bounds.modal.width <= bounds.viewport.width)
  assert.equal(await mediaForEight.getByRole('button', { name: 'Done', exact: true }).isVisible(), true)
  const initialOrder = await mediaForEight.locator('.pe-media-grid .pe-media-card').evaluateAll((cards) => cards.map((card) => card.dataset.image))
  const secondMenu = mediaForEight.locator('.pe-media-grid .pe-media-card').nth(1).getByRole('button', { name: 'Actions for image 2' })
  await secondMenu.click()
  await page.getByRole('menuitem', { name: 'Make primary' }).click()
  const reordered = await mediaForEight.locator('.pe-media-grid .pe-media-card').evaluateAll((cards) => cards.map((card) => card.dataset.image))
  assert.notDeepEqual(reordered, initialOrder)
  const primary = mediaForEight.locator('.pe-media-grid .pe-media-card.is-primary')
  await primary.getByRole('button', { name: /Actions for image/ }).click()
  await page.getByRole('menuitem', { name: 'Archive' }).click()
  assert.equal(await mediaForEight.locator('.pe-media-grid .pe-media-card').count(), 7)
  await mediaForEight.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Back to Products' }).click()
  const discardMedia = page.getByRole('dialog', { name: 'Leave without saving?' })
  await discardMedia.waitFor({ state: 'visible' })
  await discardMedia.getByRole('button', { name: 'Leave page', exact: true }).click()
  await page.waitForURL(/\/admin\/products(?:\?.*)?$/)
  await page.goto(`${baseUrl}/admin/products/new`, { waitUntil: 'domcontentloaded' })
  await page.locator('#product-name').waitFor({ state: 'visible' })
  record('One-image/eight-image media modal, primary reorder, removal, and Done', 'PASS')

  // Scenario C: refresh recovery, then Save stages pending media without an explicit Upload click.
  const directName = `SF QA Direct Save ${suffix}`
  const directSku = `QA-D-${suffix}`
  await fillBasics(page, directName, directSku)
  await chooseImages(page, [images[1]])
  await screenshot(page, 'direct-save-before-refresh', true)
  await page.waitForTimeout(400)
  page.once('dialog', (dialog) => { void dialog.accept() })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.getByText('Recovered an unsaved product draft from this browser.', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  await page.locator('#product-name').waitFor({ state: 'visible' })
  await saveProduct(page, 'direct-save')
  products.push({ name: directName, sku: directSku, url: page.url(), kind: 'direct-save' })
  await page.getByRole('button', { name: 'Manage media' }).click()
  assert.equal(await page.getByRole('dialog', { name: 'Manage product media' }).locator('.pe-media-grid .pe-media-card').count(), 1)
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  record('Refresh recovery and Save without explicit Upload', 'PASS')

  // Scenario B: multiple staged images, option values, variants, and per-variant image assignment.
  await page.goto(`${baseUrl}/admin/products/new`, { waitUntil: 'domcontentloaded' })
  await page.locator('#product-name').waitFor({ state: 'visible' })
  const variantName = `SF QA Variants ${suffix}`
  const variantSku = `QA-V-${suffix}`
  await fillBasics(page, variantName, variantSku)
  const variantMedia = await chooseImages(page, images.slice(2, 4))
  await upload(variantMedia)
  await variantMedia.getByRole('button', { name: 'Done', exact: true }).click()
  await page.getByRole('button', { name: 'Manage options' }).click()
  const optionsDialog = page.getByRole('dialog', { name: 'Product options' })
  await optionsDialog.getByRole('button', { name: 'Add option' }).click()
  await optionsDialog.locator('#product-group-0').fill('Color')
  await optionsDialog.locator('#product-group-0-value-0').fill('Red')
  await optionsDialog.getByRole('button', { name: /Add value/ }).click()
  await optionsDialog.locator('#product-group-0-value-1').fill('Blue')
  await optionsDialog.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('button', { name: 'Manage variants' }).click()
  const variantsDialog = page.getByRole('dialog', { name: 'Product variants' })
  await variantsDialog.getByRole('button', { name: 'Add variant' }).click()
  await variantsDialog.getByRole('button', { name: 'Add variant' }).click()
  const rows = variantsDialog.locator('.pe-variant')
  assert.equal(await rows.count(), 2)
  for (let index = 0; index < 2; index += 1) {
    const row = rows.nth(index)
    await row.getByLabel('Color choice').selectOption({ label: index === 0 ? 'Red' : 'Blue' })
    await row.getByLabel(/SKU/).fill(`QA-${index ? 'B' : 'R'}-${suffix}`)
    await row.getByLabel(/On hand/).fill(index ? '4' : '3')
    const imageSelect = row.getByLabel(/Gallery image/)
    assert.ok(await imageSelect.locator('option').count() >= 3, 'Both staged gallery images should be assignable to variants before Save.')
    const optionValue = await imageSelect.locator('option').nth(index + 1).getAttribute('value')
    await imageSelect.selectOption(optionValue)
  }
  await variantsDialog.getByRole('button', { name: 'Done', exact: true }).click()
  await saveProduct(page, 'variants', { delayCommit: true })
  products.push({ name: variantName, sku: variantSku, url: page.url(), kind: 'variants' })
  await page.getByRole('button', { name: 'Manage variants' }).click()
  const persistedRows = page.getByRole('dialog', { name: 'Product variants' }).locator('.pe-variant')
  assert.equal(await persistedRows.count(), 2, 'Both variants should persist.')
  for (let index = 0; index < 2; index += 1) {
    assert.notEqual(await persistedRows.nth(index).getByLabel(/Gallery image/).inputValue(), '')
    assert.notEqual(await persistedRows.nth(index).getByLabel(/SKU/).inputValue(), '')
  }
  await screenshot(page, 'variants-persisted', true)
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  record('Two-image staged upload, option creation, two variants, and image assignments', 'PASS')

  // Activate the disposable variant product and verify real storefront switching.
  const variantActions = page.getByRole('button', { name: `Actions for ${variantName}` })
  await variantActions.click()
  await page.getByRole('menuitem', { name: 'Activate', exact: true }).click()
  await page.locator('.admin-toast__message').getByText('Product activated.', { exact: true }).waitFor({ state: 'visible', timeout: 15000 })
  const variantId = page.url().match(/\/admin\/products\/(\d+)$/)?.[1]
  const publicDetails = await page.evaluate(async (id) => {
    const response = await fetch(`/api/v1/admin/products/${id}`, { credentials: 'same-origin' })
    return response.json()
  }, variantId)
  const slug = publicDetails.product.slug
  assert.ok(slug)
  await page.goto(`${baseUrl}/product/${encodeURIComponent(slug)}`, { waitUntil: 'domcontentloaded' })
  await page.getByRole('heading', { name: variantName }).waitFor({ state: 'visible', timeout: 15000 })
  const mainImage = page.locator('.pdp-gallery__main img')
  await mainImage.waitFor({ state: 'visible' })
  await page.locator('.option-chip').filter({ hasText: 'Red' }).click()
  const redImage = await mainImage.getAttribute('src')
  await page.locator('.option-chip').filter({ hasText: 'Blue' }).click()
  const blueImage = await mainImage.getAttribute('src')
  assert.notEqual(blueImage, redImage, 'Selecting Blue should switch to its assigned product image.')
  await screenshot(page, 'storefront-variant-image-switch', true)
  record('Storefront variant image switching', 'PASS', 'Red and Blue displayed their assigned gallery images')
  for (const width of [1920, 1440, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 })
    const storefrontLayout = await measure(page, `storefront-product-${width}`)
    assert.ok(storefrontLayout.document.scrollWidth <= width, `Variant product page overflows at ${width}px.`)
    if (width === 360) await screenshot(page, 'storefront-product-360', true)
  }

  // Checkout delivery options require a cart line. Add only the disposable QA
  // product, inspect the controls, and remove it without submitting an order.
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.getByRole('button', { name: 'Add to Cart' }).click()
  await page.getByRole('status').getByText(/Added to your cart:/).waitFor({ state: 'visible' })
  await page.goto(`${baseUrl}/checkout`, { waitUntil: 'domcontentloaded' })
  const zones = page.locator('.checkout-zone')
  assert.equal(await zones.count(), 2)
  const emoji = await zones.locator('.checkout-zone__icon').allTextContents()
  assert.deepEqual(emoji, ['🏍️', '🚚'])
  const zoneRadios = page.locator('input[name="zone"]')
  await zoneRadios.nth(0).check()
  assert.equal(await zoneRadios.nth(0).isChecked(), true)
  await zoneRadios.nth(1).check()
  assert.equal(await zoneRadios.nth(1).isChecked(), true)
  assert.equal(await zoneRadios.nth(0).isChecked(), false)
  const removeQaLine = page.getByRole('button', { name: /^Remove / })
  await removeQaLine.click()
  await removeQaLine.waitFor({ state: 'detached' })
  record('Checkout delivery emoji and mutually exclusive selection', 'PASS', 'QA cart line removed; no order was submitted')

  // Responsive editor and media modal measurements at the required viewport widths.
  await page.goto(products.at(-1).url, { waitUntil: 'domcontentloaded' })
  await page.locator('#product-name').waitFor({ state: 'visible' })
  for (const width of [1920, 1440, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 })
    const editorLayout = await measure(page, `editor-${width}`)
    assert.ok(editorLayout.document.scrollWidth <= width, `Editor overflows at ${width}px.`)
    await page.getByRole('button', { name: 'Manage media' }).click()
    const responsive = await measure(page, `media-modal-${width}`)
    assert.ok(responsive.modal && responsive.modal.x >= 0 && responsive.modal.x + responsive.modal.width <= width, `Media modal exceeds ${width}px.`)
    await screenshot(page, `media-modal-${width}`)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await page.getByRole('button', { name: 'Manage options' }).click()
    const optionDialog = page.getByRole('dialog', { name: 'Product options' })
    const optionsLayout = await measure(page, `options-modal-${width}`)
    assert.ok(optionsLayout.modal && optionsLayout.modal.x >= 0 && optionsLayout.modal.x + optionsLayout.modal.width <= width, `Options modal exceeds ${width}px.`)
    await screenshot(page, `options-modal-${width}`)
    await optionDialog.getByRole('button', { name: 'Close' }).click()
    await page.getByRole('button', { name: 'Manage variants' }).click()
    const variantsLayout = await measure(page, `variants-modal-${width}`)
    assert.ok(variantsLayout.modal && variantsLayout.modal.x >= 0 && variantsLayout.modal.x + variantsLayout.modal.width <= width, `Variants modal exceeds ${width}px.`)
    await screenshot(page, `variants-modal-${width}`)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
  }
  record('Editor plus media/options/variants modal responsive widths 1920/1440/768/390/360', 'PASS')

  for (const product of products) {
    await page.goto(product.url, { waitUntil: 'domcontentloaded' })
    await page.locator('#product-name').waitFor({ state: 'visible' })
    await archiveProduct(page)
  }
  record('Recoverable cleanup by archiving QA products', 'PASS', `${products.length} products archived`)

  // Read-only checks on settings/checkout leave all saved customer-facing data untouched.
  await page.goto(`${baseUrl}/admin/website-content`, { waitUntil: 'domcontentloaded' })
  const announcementTab = page.getByRole('tab', { name: 'Announcement bar' })
  await announcementTab.click()
  const announcement = page.locator('#content-announcement-text')
  await announcement.waitFor({ state: 'visible' })
  assert.equal(await announcement.getAttribute('maxlength'), '1000')
  await announcement.fill('two  spaces')
  assert.equal(await announcement.inputValue(), 'two  spaces', 'Typed announcement whitespace should remain visible before save.')
  await announcement.fill('x'.repeat(1000))
  await announcement.pressSequentially('x')
  assert.equal((await announcement.inputValue()).length, 1000, 'The announcement control should enforce its 1000 character limit.')
  await page.reload({ waitUntil: 'domcontentloaded' })
  record('Announcement character limit and whitespace entry behavior', 'PASS', '1000-character cap; internal double spaces retained; no settings were saved')
  await page.goto(`${baseUrl}/checkout`, { waitUntil: 'domcontentloaded' })
  record('Browser console', consoleErrors.length ? 'WARN' : 'PASS', consoleErrors.join(' | ') || 'No console errors')
  record('Failed network requests', failedRequests.length ? 'WARN' : 'PASS', failedRequests.map(({ method, url, error }) => `${method} ${new URL(url).pathname}: ${error}`).join(' | ') || 'No failed requests')
  await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' })
  await page.setViewportSize({ width: 360, height: 900 })
  const storefront = await measure(page, 'storefront-360')
  assert.ok(storefront.document.scrollWidth <= 360, 'Storefront horizontally overflows at 360px.')
  record('Storefront 360px horizontal overflow', 'PASS')
} catch (error) {
  records.push({ name: 'QA runner', status: 'FAIL', details: error.message })
  if (browser) {
    const page = browser.pages()[0]
    if (page) await screenshot(page, 'qa-failure', true).catch(() => {})
  }
  console.error(error.stack ?? error)
  process.exitCode = 1
} finally {
  if (browser) await browser.close()
  await import('node:fs/promises').then(({ writeFile }) => writeFile(join(output, 'qa-report.json'), JSON.stringify({ baseUrl, products, records, measurements, apiResponses, failedRequests, consoleErrors }, null, 2)))
  console.log(`QA report and screenshots: ${output}`)
}
