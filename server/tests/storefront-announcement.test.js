import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import {
  getStoreDetails,
  getWebsiteContent,
  invalidatePublicStorefront,
  loadPublicStorefront,
  postWebsiteContent,
  putStoreDetails,
  publicDeliverySettings,
} from '../../src/api/store-content.js'
import { centsToDollarInput, dollarInputToCents } from '../../src/utils/money-input.js'

const originalFetch = globalThis.fetch
const originalSessionStorage = globalThis.sessionStorage
let failSave
let failPublic
let requests
let storeDetails
let content

function publicDto() {
  const announcement = content.announcementBar
  return {
    settings: {
      supportEmail: storeDetails.supportEmail,
      businessPhone: storeDetails.businessPhone,
      instagramUrl: storeDetails.instagramUrl,
      freeDelivery: storeDetails.freeDelivery,
      deliveryFeeInsideCents: storeDetails.deliveryFeeInsideCents,
      deliveryFeeOutsideCents: storeDetails.deliveryFeeOutsideCents,
    },
    content: {
      announcementBar: {
        enabled: announcement.isEnabled,
        visible: announcement.isEnabled && storeDetails.freeDelivery,
        text: announcement.text,
        publishedAt: announcement.publishedAt,
      },
      textBar: { enabled: false, text: '', publishedAt: null },
      policies: {},
    },
  }
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  failSave = false
  failPublic = false
  requests = []
  storeDetails = {
    supportEmail: 'support@example.com',
    businessPhone: '+9613123456',
    instagramUrl: 'https://www.instagram.com/special.finds/',
    orderNotificationEmail: 'orders@example.com',
    freeDelivery: false,
    deliveryFeeInsideCents: 300,
    deliveryFeeOutsideCents: 500,
    updatedAt: '2026-10-09T00:00:00.000Z',
  }
  content = {
    announcementBar: { section: 'announcement_bar', version: 0, isEnabled: false, text: '', publishedAt: null },
    textBar: { section: 'text_bar', version: 0, isEnabled: false, text: '', publishedAt: null },
    policies: {},
  }
  globalThis.sessionStorage = {
    getItem(key) {
      return key === 'sf-mock-website-content'
        ? JSON.stringify({ announcement: { values: { enabled: true, text: 'STALE SESSION VALUE' } } })
        : null
    },
    setItem() {
      throw new Error('Store Details and Website Content must not write sessionStorage.')
    },
  }
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url)
    const method = options.method ?? 'GET'
    const body = options.body ? JSON.parse(options.body) : undefined
    requests.push({ path, method, body })
    if (path === '/api/v1/admin/store-details' && method === 'GET') return json({ storeDetails })
    if (path === '/api/v1/admin/store-details' && method === 'PUT') {
      if (failSave) return json({ error: { code: 'validation_error', message: 'Invalid.', fields: { supportEmail: 'Invalid.' } } }, 422)
      storeDetails = { ...body, updatedAt: '2026-10-09T01:00:00.000Z' }
      return json({ storeDetails })
    }
    if (path === '/api/v1/admin/website-content' && method === 'GET') return json({ content })
    if (path === '/api/v1/admin/website-content/announcement_bar' && method === 'POST') {
      content = {
        ...content,
        announcementBar: {
          section: 'announcement_bar',
          version: content.announcementBar.version + 1,
          isEnabled: body.isEnabled,
          text: body.text,
          publishedAt: '2026-10-09T02:00:00.000Z',
        },
      }
      return json({ content: content.announcementBar }, 201)
    }
    if (path === '/api/v1/storefront' && method === 'GET') {
      return failPublic
        ? json({ error: { code: 'unavailable', message: 'Unavailable.' } }, 503)
        : json(publicDto())
    }
    return json({ error: { code: 'not_found', message: 'Not found.' } }, 404)
  }
  invalidatePublicStorefront()
})

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalSessionStorage === undefined) delete globalThis.sessionStorage
  else globalThis.sessionStorage = originalSessionStorage
  invalidatePublicStorefront()
})

test('Store Details loads, saves server-returned state, and converts dollars exactly', async () => {
  assert.equal((await getStoreDetails()).deliveryFeeInsideCents, 300)
  assert.equal(centsToDollarInput(300), '3')
  assert.equal(centsToDollarInput(350), '3.50')
  assert.equal(dollarInputToCents('3'), 300)
  assert.equal(dollarInputToCents('3.50'), 350)
  assert.equal(dollarInputToCents('3.005'), null)
  assert.equal(dollarInputToCents('-3.50'), null)
  assert.equal(dollarInputToCents(''), null)

  const { updatedAt: _updatedAt, ...editable } = storeDetails
  const saved = await putStoreDetails({ ...editable, deliveryFeeInsideCents: 350 })
  assert.equal(saved.deliveryFeeInsideCents, 350)
  assert.equal(requests.at(-1).method, 'PUT')
  assert.equal(requests.at(-1).body.deliveryFeeInsideCents, 350)
})

test('the public settings request can recover after a temporary failure', async () => {
  failPublic = true
  await assert.rejects(() => loadPublicStorefront({ force: true }), (error) => error.status === 503)

  failPublic = false
  const recovered = await loadPublicStorefront({ force: true })
  assert.equal(recovered.settings.supportEmail, 'support@example.com')
})

test('a failed Admin save rejects without mutating the caller draft', async () => {
  const { updatedAt: _updatedAt, ...editable } = storeDetails
  const draft = { ...editable, supportEmail: 'unsaved@example.com' }
  const before = structuredClone(draft)
  failSave = true
  await assert.rejects(() => putStoreDetails(draft), (error) => error.status === 422)
  assert.deepEqual(draft, before)
})

test('Website Content loads and each successful save advances from the server response', async () => {
  assert.equal((await getWebsiteContent()).announcementBar.version, 0)
  const first = await postWebsiteContent('announcement_bar', { isEnabled: true, text: 'TEST ANNOUNCEMENT 123' })
  assert.equal(first.version, 1)
  assert.equal(first.text, 'TEST ANNOUNCEMENT 123')
  const second = await postWebsiteContent('announcement_bar', { isEnabled: true, text: 'SECOND TEST 456' })
  assert.equal(second.version, 2)
  assert.equal(second.text, 'SECOND TEST 456')
})

test('the storefront reads backend content, applies both toggles, and ignores obsolete session data', async () => {
  storeDetails.freeDelivery = true
  content.announcementBar = {
    section: 'announcement_bar',
    version: 1,
    isEnabled: true,
    text: 'TEST ANNOUNCEMENT 123',
    publishedAt: '2026-10-09T02:00:00.000Z',
  }
  let publicStorefront = await loadPublicStorefront({ force: true })
  assert.equal(publicStorefront.content.announcementBar.visible, true)
  assert.equal(publicStorefront.content.announcementBar.text, 'TEST ANNOUNCEMENT 123')
  assert.equal(JSON.stringify(publicStorefront).includes('orderNotificationEmail'), false)

  storeDetails.freeDelivery = false
  publicStorefront = await loadPublicStorefront({ force: true })
  assert.equal(publicStorefront.content.announcementBar.visible, false)
  storeDetails.freeDelivery = true
  content.announcementBar.isEnabled = false
  publicStorefront = await loadPublicStorefront({ force: true })
  assert.equal(publicStorefront.content.announcementBar.visible, false)

  content.announcementBar = { ...content.announcementBar, isEnabled: true, text: 'SECOND TEST 456', version: 2 }
  invalidatePublicStorefront()
  publicStorefront = await loadPublicStorefront()
  assert.equal(publicStorefront.content.announcementBar.text, 'SECOND TEST 456')
  assert.deepEqual(publicDeliverySettings(publicStorefront), {
    freeDelivery: true,
    deliveryFeeInside: '3',
    deliveryFeeOutside: '5',
  })
})
