import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { hashPassword } from '../security/password.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createStorefrontService } from '../services/storefrontService.js'
import { resetTestDatabase } from './database.js'

const silent = { error() {} }
// Changing the new-order email needs the Admin's current password (security sweep R05); elsewhere it is ignored.
const PASSWORD = 'test passphrase 123'
const PASSWORD_HASH = await hashPassword(PASSWORD)
const validDetails = {
  currentPassword: PASSWORD,
  supportEmail: 'support@example.com',
  businessPhone: '03 123 456',
  instagramUrl: 'https://instagram.com/special.finds/',
  orderNotificationEmail: 'orders@example.com',
  freeDelivery: true,
  deliveryFeeInsideCents: 300,
  deliveryFeeOutsideCents: 500,
}

let config
let pool
let server
let baseUrl
let cookie
let adminId
let sessionToken

async function request(method, path, { body, authenticated = true, origin = config.appOrigin } = {}) {
  const headers = {}
  if (authenticated) headers.Cookie = cookie
  if (!['GET', 'HEAD'].includes(method)) {
    headers['Content-Type'] = 'application/json'
    if (origin !== null) headers.Origin = origin
  }
  return fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function issueSession() {
  sessionToken = createSessionToken()
  await pool.query(
    `INSERT INTO admin_sessions (admin_id, token_hash, last_seen_at, expires_at)
     VALUES ($1, $2, now(), now() + interval '30 days')`,
    [adminId, hashSessionToken(sessionToken)],
  )
  cookie = `sf_admin=${sessionToken}`
  return cookie
}

async function createAuthenticatedAdmin() {
  const admin = (
    await pool.query(
      `INSERT INTO admins (username, email, name, password_hash)
       VALUES ('khadija', 'khadija@example.com', 'Khadija Eldor', $1)
       RETURNING id`,
      [PASSWORD_HASH],
    )
  ).rows[0]
  adminId = admin.id
  await issueSession()
}

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  const app = createApp({ db: pool, config, logger: silent })
  server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

beforeEach(async () => {
  await resetTestDatabase(pool)
  await createAuthenticatedAdmin()
})

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  await pool?.end()
})

test('Store Details requires Admin auth and returns its empty singleton', async () => {
  assert.equal((await request('GET', '/api/v1/admin/store-details', { authenticated: false })).status, 401)
  const response = await request('GET', '/api/v1/admin/store-details')
  assert.equal(response.status, 200)
  const { storeDetails } = await response.json()
  assert.deepEqual(
    { ...storeDetails, updatedAt: Boolean(storeDetails.updatedAt) },
    {
      supportEmail: null,
      businessPhone: null,
      instagramUrl: null,
      orderNotificationEmail: null,
      freeDelivery: false,
      deliveryFeeInsideCents: null,
      deliveryFeeOutsideCents: null,
      checkoutPaused: false,
      updatedAt: true,
    },
  )
})

test('every Admin content endpoint rejects invalid, expired, revoked, and disabled sessions without mutation', async () => {
  const endpoints = [
    ['GET', '/api/v1/admin/store-details'],
    ['PUT', '/api/v1/admin/store-details', validDetails],
    ['GET', '/api/v1/admin/website-content'],
    ['POST', '/api/v1/admin/website-content/announcement_bar', { isEnabled: true, text: 'Not allowed' }],
  ]
  const expectUnauthorized = async (session) => {
    for (const [method, path, body] of endpoints) {
      const headers = { ...(session && { Cookie: session }) }
      if (body) Object.assign(headers, { Origin: config.appOrigin, 'Content-Type': 'application/json' })
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body && JSON.stringify(body),
      })
      assert.equal(response.status, 401, `${method} ${path}`)
    }
  }

  await expectUnauthorized(null)
  await expectUnauthorized(`sf_admin=${createSessionToken()}`)

  await pool.query(
    "UPDATE admin_sessions SET created_at = now() - interval '31 days', expires_at = now() - interval '1 second'",
  )
  await expectUnauthorized(cookie)

  await issueSession()
  const revoked = cookie
  await pool.query('DELETE FROM admin_sessions')
  await expectUnauthorized(revoked)

  await issueSession()
  await pool.query('UPDATE admins SET is_enabled = false WHERE id = $1', [adminId])
  await expectUnauthorized(cookie)

  const settings = await pool.query('SELECT * FROM store_settings')
  assert.equal(settings.rowCount, 1)
  assert.equal(settings.rows[0].support_email, null)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM content_versions')).rows[0].count, 0)
})

test('Store Details and Website Content enforce production Origin rules', async () => {
  const production = createApp({
    db: pool,
    config: { ...config, nodeEnv: 'production', appOrigin: 'https://admin.example.com' },
    logger: silent,
  })
  const productionServer = await new Promise((resolve, reject) => {
    const listening = production.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  const url = `http://127.0.0.1:${productionServer.address().port}`
  const writes = [
    ['PUT', '/api/v1/admin/store-details', validDetails],
    ['POST', '/api/v1/admin/website-content/announcement_bar', { isEnabled: true, text: 'Allowed' }],
  ]
  try {
    for (const [method, path, body] of writes) {
      for (const origin of [undefined, 'null', 'https://evil.example', 'https://admin.example.com.evil.test']) {
        const headers = {
          Cookie: `__Host-sf_admin=${sessionToken}`,
          'Content-Type': 'application/json',
          ...(origin && { Origin: origin }),
        }
        const response = await fetch(`${url}${path}`, { method, headers, body: JSON.stringify(body) })
        assert.equal(response.status, 403, `${method} ${path} with ${origin ?? 'missing Origin'}`)
      }
      const allowed = await fetch(`${url}${path}`, {
        method,
        headers: {
          Cookie: `__Host-sf_admin=${sessionToken}`,
          Origin: 'https://admin.example.com',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      })
      assert.ok([200, 201].includes(allowed.status))
    }
    assert.equal((await request('PUT', '/api/v1/admin/store-details', { body: validDetails, origin: null })).status, 200)
  } finally {
    await new Promise((resolve, reject) => productionServer.close((error) => (error ? reject(error) : resolve())))
  }
})

test('Store Details update normalizes explicit fields and enforces auth and Origin', async () => {
  assert.equal((await request('PUT', '/api/v1/admin/store-details', {
    authenticated: false,
    body: validDetails,
  })).status, 401)
  assert.equal((await request('PUT', '/api/v1/admin/store-details', {
    body: validDetails,
    origin: 'https://evil.example',
  })).status, 403)

  const response = await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  assert.equal(response.status, 200)
  const { storeDetails } = await response.json()
  assert.equal(storeDetails.businessPhone, '+9613123456')
  assert.equal(storeDetails.instagramUrl, 'https://www.instagram.com/special.finds/')
  assert.equal(storeDetails.deliveryFeeInsideCents, 300)
  assert.equal(storeDetails.freeDelivery, true)
  assert.deepEqual((await request('GET', '/api/v1/admin/store-details').then((item) => item.json())).storeDetails, storeDetails)
})

test('Store Details rejects malformed fields and accepts zero or nullable fees', async () => {
  for (const [field, value] of [
    ['supportEmail', ''],
    ['supportEmail', 'invalid'],
    ['supportEmail', `${'a'.repeat(250)}@example.com`],
    ['supportEmail', 'a\u0000@example.com'],
    ['businessPhone', 'not-a-phone'],
    ['businessPhone', ['03 123 456']],
    ['businessPhone', { number: '03 123 456' }],
    ['orderNotificationEmail', 'invalid'],
    ['instagramUrl', 'javascript:alert(1)'],
    ['instagramUrl', 'data:text/html,<script>alert(1)</script>'],
    ['instagramUrl', ['https://instagram.com/special.finds/']],
    ['deliveryFeeInsideCents', -1],
    ['deliveryFeeOutsideCents', 1.5],
    ['deliveryFeeInsideCents', '3.50'],
    ['deliveryFeeOutsideCents', 2_147_483_648],
    ['deliveryFeeInsideCents', []],
    ['freeDelivery', 'true'],
    ['freeDelivery', null],
  ]) {
    const response = await request('PUT', '/api/v1/admin/store-details', {
      body: { ...validDetails, [field]: value },
    })
    assert.equal(response.status, 422, `${field} should be rejected`)
    assert.ok((await response.json()).error.fields[field])
  }
  assert.equal((await request('PUT', '/api/v1/admin/store-details', {
    body: { ...validDetails, unexpected: true },
  })).status, 422)
  const accepted = await request('PUT', '/api/v1/admin/store-details', {
    body: {
      ...validDetails,
      businessPhone: '',
      instagramUrl: null,
      orderNotificationEmail: '',
      deliveryFeeInsideCents: 0,
      deliveryFeeOutsideCents: null,
    },
  })
  assert.equal(accepted.status, 200)
  const saved = (await accepted.json()).storeDetails
  assert.equal(saved.deliveryFeeInsideCents, 0)
  assert.equal(saved.deliveryFeeOutsideCents, null)
})

test('Store Details rejects mass assignment atomically and stores exact cents', async () => {
  await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  const before = (await request('GET', '/api/v1/admin/store-details').then((response) => response.json())).storeDetails
  for (const field of ['id', 'createdAt', 'updatedAt', 'adminId', 'randomField', 'passwordHash']) {
    const response = await request('PUT', '/api/v1/admin/store-details', {
      body: { ...validDetails, supportEmail: 'attacker@example.com', [field]: 'forged' },
    })
    assert.equal(response.status, 422, field)
    assert.equal((await response.json()).error.fields[field], 'This field is not allowed.')
  }
  const after = (await request('GET', '/api/v1/admin/store-details').then((response) => response.json())).storeDetails
  assert.deepEqual(after, before)

  for (const cents of [0, 1, 299, 350, 99_999]) {
    const response = await request('PUT', '/api/v1/admin/store-details', {
      body: { ...validDetails, deliveryFeeInsideCents: cents },
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).storeDetails.deliveryFeeInsideCents, cents)
  }
})

test('Website Content requires auth and returns explicit unpublished sections', async () => {
  assert.equal((await request('GET', '/api/v1/admin/website-content', { authenticated: false })).status, 401)
  assert.equal((await request('PUT', '/api/v1/admin/website-content/homepage-pictures', { authenticated: false, body: { pictures: [] } })).status, 401)
  assert.equal((await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    authenticated: false,
    body: { isEnabled: true, text: 'Not allowed' },
  })).status, 401)
  const response = await request('GET', '/api/v1/admin/website-content')
  assert.equal(response.status, 200)
  const { content } = await response.json()
  assert.deepEqual(content.announcementBar, {
    section: 'announcement_bar',
    version: null,
    publishedAt: null,
    isEnabled: false,
    text: '',
  })
  assert.equal(content.policies.privacy.version, null)
  assert.equal(content.policies.privacy.body, '')
})

test('homepage picture ordering persists, invalid media is rejected, and removal keeps shared media', async () => {
  const malformed = await request('PUT', '/api/v1/admin/website-content/homepage-pictures', { body: { pictures: [null] } })
  assert.equal(malformed.status, 422)
  const first = (await pool.query("INSERT INTO media_files (storage_key,original_filename,content_type,byte_size) VALUES ('hero-a.webp','hero-a.webp','image/webp',10) RETURNING id")).rows[0].id
  const second = (await pool.query("INSERT INTO media_files (storage_key,original_filename,content_type,byte_size) VALUES ('hero-b.webp','hero-b.webp','image/webp',10) RETURNING id")).rows[0].id
  const invalid = await request('PUT', '/api/v1/admin/website-content/homepage-pictures', { body: { pictures: [{ mediaId: '999999', alt: 'Missing' }] } })
  assert.equal(invalid.status, 422)
  const save = await request('PUT', '/api/v1/admin/website-content/homepage-pictures', { body: { pictures: [{ mediaId: String(second), alt: 'Second slide' }, { mediaId: String(first), alt: 'First slide' }] } })
  assert.equal(save.status, 200)
  assert.deepEqual((await save.json()).pictures.map(({ mediaId, position }) => [mediaId, position]), [[String(second), 1], [String(first), 2]])
  const reopened = await request('GET', '/api/v1/admin/website-content')
  assert.deepEqual((await reopened.json()).content.homepagePictures.map(({ mediaId }) => mediaId), [String(second), String(first)])
  const publicContent = await request('GET', '/api/v1/storefront', { authenticated: false })
  assert.deepEqual((await publicContent.json()).content.homepagePictures.map(({ alt }) => alt), ['Second slide', 'First slide'])
  assert.equal((await request('PUT', '/api/v1/admin/website-content/homepage-pictures', { body: { pictures: [{ mediaId: String(first), alt: 'First slide' }] } })).status, 200)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files WHERE id = ANY($1::bigint[])', [[first, second]])).rows[0].count, 2)
})

test('Website Content publishes append-only versions with the authenticated Admin identity', async () => {
  const first = await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'First announcement' },
  })
  assert.equal(first.status, 201)
  assert.equal((await first.json()).content.version, 1)
  const second = await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'Second announcement' },
  })
  assert.equal(second.status, 201)
  assert.equal((await second.json()).content.version, 2)

  const rows = (
    await pool.query(
      `SELECT version, body, admin_id
       FROM content_versions
       WHERE section = 'announcement_bar'
       ORDER BY version`,
    )
  ).rows
  assert.deepEqual(rows.map(({ version, body }) => ({ version, body })), [
    { version: 1, body: 'First announcement' },
    { version: 2, body: 'Second announcement' },
  ])
  assert.ok(rows.every((row) => row.admin_id === adminId))
  await assert.rejects(
    pool.query("UPDATE content_versions SET body = 'tampered' WHERE section = 'announcement_bar' AND version = 1"),
    (error) => error?.code === '55000',
  )
  await assert.rejects(
    pool.query("DELETE FROM content_versions WHERE section = 'announcement_bar' AND version = 1"),
    (error) => error?.code === '55000',
  )
})

test('each public policy selects its own latest published version and preserves earlier versions', async () => {
  const policies = {
    delivery: 'delivery_policy', cancellationRefund: 'cancellation_refund_policy',
    privacy: 'privacy_policy', termsAndConditions: 'terms_and_conditions',
  }
  for (const [key, section] of Object.entries(policies)) {
    for (let version = 1; version <= 2; version++) {
      const response = await request('POST', `/api/v1/admin/website-content/${section}`, {
        body: { title: `${key} ${version}`, body: `${key} version ${version}\n\n<script>plain text</script>` },
      })
      assert.equal(response.status, 201)
      assert.equal((await response.json()).content.version, version)
    }
    const result = await request('GET', '/api/v1/storefront', { authenticated: false })
    assert.equal(result.headers.get('cache-control'), 'no-store')
    const current = (await result.json()).content.policies[key]
    assert.equal(current.title, `${key} 2`)
    assert.equal(current.body, `${key} version 2\n\n<script>plain text</script>`)
    assert.ok(current.publishedAt)
    assert.equal((await pool.query('SELECT version FROM content_versions WHERE section=$1 ORDER BY version', [section])).rows.length, 2)
  }
})

test('Website Content validates sections, bar limits, policy structure, and mass assignment', async () => {
  for (const section of ['not_real', 'invalid_section', 'null']) {
    assert.equal((await request('POST', `/api/v1/admin/website-content/${section}`, { body: {} })).status, 422)
  }
  // Not a canonical API path at all (R29): refused before routing.
  for (const section of ['..%2F..%2Fetc', "announcement_bar'", 'ANNOUNCEMENT_BAR']) {
    assert.equal((await request('POST', `/api/v1/admin/website-content/${section}`, { body: {} })).status, 404)
  }
  assert.equal((await request('POST', '/api/v1/admin/website-content', { body: {} })).status, 404)
  assert.equal((await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'a'.repeat(81) },
  })).status, 201)
  assert.equal((await request('POST', '/api/v1/admin/website-content/text_bar', {
    body: { isEnabled: false, text: '' },
  })).status, 422)
  assert.equal((await request('POST', '/api/v1/admin/website-content/privacy_policy', {
    body: { title: '', body: '' },
  })).status, 422)
  assert.equal((await request('POST', '/api/v1/admin/website-content/privacy_policy', {
    body: { title: 'Privacy', body: 'Plain text policy.', adminId: '999' },
  })).status, 422)
  assert.equal((await request('POST', '/api/v1/admin/website-content/privacy_policy', {
    body: { title: 'Privacy', body: 'Plain text policy.' },
  })).status, 201)
})

test('Website Content stores hostile-looking input as bounded plain text', async () => {
  const payloads = [
    '<script>alert(1)</script>',
    '<img src=x onerror=alert(1)>',
    "Robert'); DROP TABLE content_versions;--",
    '{"html":"<b>not markup</b>"}',
    'Quotes \' " and \\ stay text',
    'Unicode: مرحبا — café — 你好',
  ]
  for (const text of payloads) {
    const response = await request('POST', '/api/v1/admin/website-content/privacy_policy', {
      body: { title: 'Security test', body: text },
    })
    assert.equal(response.status, 201)
    assert.equal((await response.json()).content.body, text)
  }

  for (const length of [80, 81, 999, 1000]) {
    assert.equal((await request('POST', '/api/v1/admin/website-content/announcement_bar', {
      body: { isEnabled: true, text: 'a'.repeat(length) },
    })).status, 201, `${length} characters should be accepted`)
  }
  assert.equal((await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'a'.repeat(1001) },
  })).status, 422)
  const spaced = 'A  B   C'
  assert.equal((await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: spaced },
  })).status, 201)
  assert.equal((await request('GET', '/api/v1/admin/website-content').then((response) => response.json())).content.announcementBar.text, spaced)
  assert.equal((await request('POST', '/api/v1/admin/website-content/delivery_policy', {
    body: { title: 't'.repeat(120), body: 'b'.repeat(20_000) },
  })).status, 201)
  assert.equal((await request('POST', '/api/v1/admin/website-content/delivery_policy', {
    body: { title: 't'.repeat(121), body: 'valid' },
  })).status, 422)
  assert.equal((await request('POST', '/api/v1/admin/website-content/delivery_policy', {
    body: { title: 'valid', body: 'b'.repeat(20_001) },
  })).status, 422)

  const latest = await request('GET', '/api/v1/admin/website-content').then((response) => response.json())
  assert.equal(latest.content.policies.privacy.body, payloads.at(-1))
})

test('simultaneous Announcement Bar saves receive distinct deterministic versions', async () => {
  const values = Array.from({ length: 8 }, (_, index) => `Concurrent ${index + 1}`)
  const responses = await Promise.all(values.map((text) => request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text },
  })))
  assert.ok(responses.every((response) => response.status === 201))
  const rows = (
    await pool.query("SELECT version, body FROM content_versions WHERE section = 'announcement_bar' ORDER BY version")
  ).rows
  assert.deepEqual(rows.map((row) => row.version), [1, 2, 3, 4, 5, 6, 7, 8])
  assert.deepEqual(new Set(rows.map((row) => row.body)), new Set(values))

  const current = await request('GET', '/api/v1/admin/website-content').then((response) => response.json())
  assert.equal(current.content.announcementBar.version, 8)
  assert.equal(current.content.announcementBar.text, rows.at(-1).body)
})

test('public storefront returns latest eligible content without Admin-only or historical data', async () => {
  await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'Old announcement' },
  })
  await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'Latest announcement' },
  })

  let response = await request('GET', '/api/v1/storefront', { authenticated: false })
  assert.equal(response.status, 200)
  let dto = await response.json()
  assert.equal(dto.content.announcementBar.visible, true)
  assert.equal(dto.content.announcementBar.text, 'Latest announcement')
  assert.equal(dto.settings.freeDelivery, true)
  assert.deepEqual(Object.keys(dto).sort(), ['brands', 'categories', 'content', 'settings'])
  assert.deepEqual(dto.brands, [])
  assert.deepEqual(dto.categories, [])
  assert.deepEqual(Object.keys(dto.settings).sort(), [
    'businessPhone',
    'checkoutPaused',
    'deliveryFeeInsideCents',
    'deliveryFeeOutsideCents',
    'freeDelivery',
    'instagramUrl',
    'supportEmail',
  ])
  assert.deepEqual(Object.keys(dto.content).sort(), ['announcementBar', 'homepagePictures', 'policies'])
  assert.deepEqual(Object.keys(dto.content.announcementBar).sort(), ['enabled', 'publishedAt', 'text', 'visible'])
  const serialized = JSON.stringify(dto)
  assert.doesNotMatch(
    serialized,
    /orderNotificationEmail|adminId|admin_id|session|password|token|hash|"version"|Old announcement/,
  )

  await request('PUT', '/api/v1/admin/store-details', { body: { ...validDetails, freeDelivery: false } })
  dto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((item) => item.json())
  assert.equal(dto.content.announcementBar.enabled, true)
  assert.equal(dto.content.announcementBar.visible, true)

  await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: false, text: 'Latest announcement' },
  })
  dto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((item) => item.json())
  assert.equal(dto.content.announcementBar.visible, false)

  await request('PUT', '/api/v1/admin/store-details', { body: { ...validDetails, freeDelivery: false } })
  dto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((item) => item.json())
  assert.equal(dto.content.announcementBar.visible, false)

  await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'Newest visible announcement' },
  })
  await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  dto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((item) => item.json())
  assert.equal(dto.content.announcementBar.visible, true)
  assert.equal(dto.content.announcementBar.text, 'Newest visible announcement')
})

test('failed saves are atomic and an expired editing session cannot publish', async () => {
  await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  const before = (await request('GET', '/api/v1/admin/store-details').then((response) => response.json())).storeDetails
  assert.equal((await request('PUT', '/api/v1/admin/store-details', {
    body: { ...validDetails, supportEmail: 'changed@example.com', deliveryFeeInsideCents: -1 },
  })).status, 422)
  assert.deepEqual(
    (await request('GET', '/api/v1/admin/store-details').then((response) => response.json())).storeDetails,
    before,
  )

  await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'Version one' },
  })
  const failed = await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: '\u0000' },
  })
  assert.equal(failed.status, 500)
  assert.deepEqual(await failed.json(), {
    error: { code: 'internal_error', message: 'An unexpected error occurred.' },
  })
  assert.equal((await pool.query(
    "SELECT max(version)::int AS version, count(*)::int AS count FROM content_versions WHERE section = 'announcement_bar'",
  )).rows[0].version, 1)

  await pool.query(
    "UPDATE admin_sessions SET created_at = now() - interval '31 days', expires_at = now() - interval '1 second'",
  )
  assert.equal((await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'Must not publish' },
  })).status, 401)
  assert.equal((await pool.query(
    "SELECT count(*)::int AS count FROM content_versions WHERE section = 'announcement_bar'",
  )).rows[0].count, 1)
})

test('database constraints preserve the Store Details singleton', async () => {
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM store_settings')).rows[0].count, 1)
  await assert.rejects(
    pool.query('INSERT INTO store_settings (id) VALUES (2)'),
    (error) => error?.code === '23514',
  )
  await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  await request('PUT', '/api/v1/admin/store-details', { body: { ...validDetails, freeDelivery: false } })
  assert.deepEqual(
    (await pool.query('SELECT count(*)::int AS count, min(id)::int AS id FROM store_settings')).rows[0],
    { count: 1, id: 1 },
  )
})

test('saved public settings and content survive a fresh backend app instance', async () => {
  await request('PUT', '/api/v1/admin/store-details', { body: validDetails })
  await request('POST', '/api/v1/admin/website-content/announcement_bar', {
    body: { isEnabled: true, text: 'Persistent announcement' },
  })

  const restartedApp = createApp({ db: pool, config, logger: silent })
  const restartedServer = await new Promise((resolve, reject) => {
    const listening = restartedApp.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  try {
    const response = await fetch(`http://127.0.0.1:${restartedServer.address().port}/api/v1/storefront`)
    assert.equal(response.status, 200)
    const dto = await response.json()
    assert.equal(dto.settings.freeDelivery, true)
    assert.equal(dto.content.announcementBar.visible, true)
    assert.equal(dto.content.announcementBar.text, 'Persistent announcement')
  } finally {
    await new Promise((resolve, reject) => restartedServer.close((error) => (error ? reject(error) : resolve())))
  }
})

test('public DTO issues its five independent reads at once, with no transaction', async () => {
  const queries = []
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const client = {
    async query(sql) {
      queries.push(sql.replace(/\s+/g, ' ').trim())
      await gate
      if (sql.includes('FROM store_settings')) {
        return {
          rows: [{
            support_email: 'support@example.com',
            business_phone: '+9613123456',
            instagram_url: null,
            order_notification_email: 'private@example.com',
            free_delivery: false,
            delivery_fee_inside_cents: 300,
            delivery_fee_outside_cents: 500,
          }],
        }
      }
      if (sql.includes('FROM content_versions')) return { rows: [] }
      return { rows: [] }
    },
    release() {
      queries.push('RELEASE')
    },
  }
  const pending = createStorefrontService(client).get()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(queries.length, 5, 'all five reads are in flight before any answers')
  release()
  const dto = await pending
  assert.equal(dto.settings.supportEmail, 'support@example.com')
  assert.equal(dto.settings.orderNotificationEmail, undefined)
  assert.deepEqual(queries.slice(0, 2), [
    'SELECT support_email, business_phone, instagram_url, order_notification_email, free_delivery, delivery_fee_inside_cents, delivery_fee_outside_cents, checkout_paused, updated_at FROM store_settings WHERE id = 1',
    'SELECT DISTINCT ON (section) section, version, is_enabled, title, body, published_at FROM content_versions ORDER BY section, version DESC',
  ])
  assert.match(queries[2], /^SELECT category\.id, category\.parent_id/)
  assert.match(queries[3], /^SELECT brand\.id, brand\.name/)
  assert.match(queries[4], /^SELECT picture\.media_file_id/)
  assert.equal(queries.some((sql) => /BEGIN|COMMIT|SET TRANSACTION/.test(sql)), false)
})

test('public database failures return only the safe error envelope', async () => {
  const failingApp = createApp({
    db: {
      async connect() {
        return {
          async query(sql) {
            if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] }
            throw new Error('postgres 42P01 SELECT secret FROM internal_path')
          },
          release() {},
        }
      },
      async query() {
        throw new Error('postgres 42P01 SELECT secret FROM internal_path')
      },
    },
    config,
    logger: silent,
  })
  const failingServer = await new Promise((resolve, reject) => {
    const listening = failingApp.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  try {
    const response = await fetch(`http://127.0.0.1:${failingServer.address().port}/api/v1/storefront`)
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), {
      error: { code: 'internal_error', message: 'An unexpected error occurred.' },
    })
  } finally {
    await new Promise((resolve, reject) => failingServer.close((error) => (error ? reject(error) : resolve())))
  }
})
