import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let storefront
let vite
const session = new Map()
const originalSessionStorage = globalThis.sessionStorage

before(async () => {
  globalThis.sessionStorage = {
    getItem: (key) => session.get(key) ?? null,
    setItem: (key, value) => session.set(key, value),
  }
  vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } })
  storefront = await vite.ssrLoadModule('/src/data/mock-store.js')
})

after(async () => {
  await vite?.close()
  if (originalSessionStorage === undefined) delete globalThis.sessionStorage
  else globalThis.sessionStorage = originalSessionStorage
})

test('saved Website Content flows through the storefront announcement adapter', () => {
  storefront.saveStoreSettings({ freeDelivery: true })
  storefront.saveWebsiteContent('announcement', { enabled: true, text: 'TEST ANNOUNCEMENT 123' })
  assert.deepEqual(storefront.getStorefrontAnnouncement(), {
    visible: true,
    text: 'TEST ANNOUNCEMENT 123',
  })

  storefront.saveWebsiteContent('announcement', { enabled: true, text: 'SECOND TEST 456' })
  assert.deepEqual(storefront.getStorefrontAnnouncement(), {
    visible: true,
    text: 'SECOND TEST 456',
  })
})

test('the storefront adapter rehydrates the latest saved value in the same tab session', async () => {
  await vite.close()
  vite = await createServer({ appType: 'custom', logLevel: 'silent', server: { middlewareMode: true } })
  storefront = await vite.ssrLoadModule('/src/data/mock-store.js')
  assert.deepEqual(storefront.getStorefrontAnnouncement(), {
    visible: true,
    text: 'SECOND TEST 456',
  })
})
