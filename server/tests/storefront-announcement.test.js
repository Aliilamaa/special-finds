import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, test } from 'node:test'
import {
  getStoreDetails,
  getWebsiteContent,
  POLICIES,
  invalidatePublicStorefront,
  loadPublicStorefront,
  postWebsiteContent,
  putHomepagePictures,
  publishedPolicies,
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
        visible: announcement.isEnabled,
        text: announcement.text,
        publishedAt: announcement.publishedAt,
      },
      homepagePictures: content.homepagePictures,
      policies: Object.fromEntries(Object.entries(content.policies).map(([key, { title, body, publishedAt }]) => [key, { title, body, publishedAt }])),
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
    policies: {},
    homepagePictures: [],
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
    if (path === '/api/v1/admin/website-content/homepage-pictures' && method === 'PUT') {
      content.homepagePictures = body.pictures
      return json({ pictures: content.homepagePictures })
    }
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
    const policy = POLICIES.find((item) => path === `/api/v1/admin/website-content/${item.section}`)
    if (policy && method === 'POST') {
      if (failSave) return json({ error: { code: 'validation_error', message: 'Invalid.' } }, 422)
      const saved = { ...body, section: policy.section, version: (content.policies[policy.key]?.version ?? 0) + 1, publishedAt: '2026-11-02T10:00:00.000Z' }
      content.policies[policy.key] = saved
      return json({ content: saved }, 201)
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

test('each policy publication invalidates cached public content and the next read sees its new version', async () => {
  for (const policy of POLICIES) {
    await loadPublicStorefront()
    await postWebsiteContent(policy.section, { title: policy.name, body: 'Version one\n\n<script>stays text</script>' })
    assert.equal((await loadPublicStorefront()).content.policies[policy.key].body, 'Version one\n\n<script>stays text</script>')
    await postWebsiteContent(policy.section, { title: policy.name, body: 'Version two' })
    assert.equal((await loadPublicStorefront()).content.policies[policy.key].body, 'Version two')
  }
})

test('policy editor explains that publishing immediately makes the edited version current', async () => {
  const source = await readFile(new URL('../../src/pages/admin/SettingsPages.jsx', import.meta.url), 'utf8')
  assert.match(source, /publishing makes it current immediately/i)
  assert.doesNotMatch(source, /Draft for the next version/)
})

test('Homepage Pictures rows stay compact, responsive, and operable through labelled icons', async () => {
  const [source, css] = await Promise.all([
    readFile(new URL('../../src/pages/admin/SettingsPages.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/components/admin/admin.css', import.meta.url), 'utf8'),
  ])
  assert.ok(source.includes('aria-label={`Move picture ${index + 1} up`}'))
  assert.ok(source.includes('aria-label={`Move picture ${index + 1} down`}'))
  assert.ok(source.includes('aria-label={`Remove picture ${index + 1}`}'))
  assert.match(source, /Icon name="up"/)
  assert.match(source, /Icon name="down"/)
  assert.match(source, /Icon name="trash"/)
  assert.match(source, /Picture \$\{index \+ 1\} alternative text/)
  assert.match(css, /\.homepage-pictures__preview \{[^}]*width: 6\.5rem/)
  assert.match(css, /\.homepage-pictures__preview img \{[^}]*object-fit: contain/)
  assert.match(css, /@media \(max-width: 40rem\)[\s\S]*\.homepage-pictures__item/)
})

test('homepage picture save preserves ordering and invalidates the public storefront snapshot', async () => {
  const pictures = [{ mediaId: '41', alt: 'First' }, { mediaId: '42', alt: 'Second' }]
  assert.deepEqual(await putHomepagePictures(pictures), pictures)
  assert.deepEqual(requests.at(-1).body, { pictures })
  assert.equal(requests.at(-1).method, 'PUT')
  assert.deepEqual((await loadPublicStorefront()).content.homepagePictures, pictures)
})

test('the footer derives zero, one, two, or four links independently from published public policies', () => {
  const data = publicDto()
  const publish = (count) => {
    data.content.policies = Object.fromEntries(POLICIES.slice(0, count).map((policy) => [policy.key, {
      title: policy.name,
      body: `${policy.name} body`,
      publishedAt: '2026-11-03T00:00:00.000Z',
    }]))
    return publishedPolicies({ status: 'ready', data }).map(({ key }) => key)
  }

  assert.deepEqual(publish(0), [])
  assert.deepEqual(publish(1), ['delivery'])
  assert.deepEqual(publish(2), ['delivery', 'cancellationRefund'])
  assert.deepEqual(publish(4), POLICIES.map(({ key }) => key))
  data.content.policies.delivery.title = 'Delivery & Shipping'
  assert.equal(publishedPolicies({ status: 'ready', data })[0].name, 'Delivery & Shipping')
  data.content.policies.privacy = { title: 'Privacy', body: '', publishedAt: '2026-11-03T00:00:00.000Z' }
  assert.equal(publishedPolicies({ status: 'ready', data }).some(({ key }) => key === 'privacy'), false)
  assert.deepEqual(publishedPolicies({ status: 'loading', data }), [])
  assert.deepEqual(publishedPolicies({ status: 'error', data }), [])
  assert.deepEqual(publishedPolicies(), [])
})

test('a storefront read started before publication cannot replace the newer content or clear its pending read', async () => {
  let oldResponse, newResponse
  const previousFetch = globalThis.fetch
  globalThis.fetch = () => new Promise((resolve) => { oldResponse = resolve })
  const oldRead = loadPublicStorefront()
  invalidatePublicStorefront()
  globalThis.fetch = () => new Promise((resolve) => { newResponse = resolve })
  const newRead = loadPublicStorefront()
  oldResponse(json({ stale: true }))
  await oldRead
  assert.equal(loadPublicStorefront(), newRead, 'old completion cannot clear the newer request')
  newResponse(json({ current: true }))
  await newRead
  assert.deepEqual(await loadPublicStorefront(), { current: true })
  globalThis.fetch = previousFetch
})

test('a forced policy refresh starts a new request instead of joining a stale in-flight request', async () => {
  let oldResponse, freshResponse
  globalThis.fetch = () => new Promise((resolve) => {
    if (!oldResponse) oldResponse = resolve
    else freshResponse = resolve
  })
  const oldRead = loadPublicStorefront()
  const freshRead = loadPublicStorefront({ force: true })
  assert.notEqual(oldRead, freshRead)
  freshResponse(json({ content: { policies: { delivery: { title: 'New', body: 'Current', publishedAt: 'now' } } } }))
  await freshRead
  oldResponse(json({ stale: true }))
  await oldRead
  assert.equal((await loadPublicStorefront()).content.policies.delivery.body, 'Current')
})

test('the storefront reads backend content, keeps announcement independent of delivery, and ignores obsolete session data', async () => {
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
  assert.equal(publicStorefront.content.announcementBar.visible, true)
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
    checkoutPaused: false,
  })
})
