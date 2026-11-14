import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createLocalMediaStorage } from '../storage/localMediaStorage.js'
import { resetTestDatabase } from './database.js'

const silent = { error() {} }
let adminId
let baseUrl
let config
let cookie
let mediaDir
let pool
let server
let storage

const brandBody = (name, changes = {}) => ({ name, logoMediaId: null, position: 1, ...changes })

async function image() {
  return sharp({ create: { width: 4, height: 3, channels: 3, background: '#c97f73' } }).png().toBuffer()
}

async function issueSession() {
  const token = createSessionToken()
  await pool.query(
    `INSERT INTO admin_sessions (admin_id, token_hash, last_seen_at, expires_at)
     VALUES ($1, $2, now(), now() + interval '30 days')`,
    [adminId, hashSessionToken(token)],
  )
  cookie = `sf_admin=${token}`
}

async function createAdmin() {
  adminId = (
    await pool.query(
      `INSERT INTO admins (username, email, name, password_hash)
       VALUES ('brand_admin', 'brands@example.com', 'Brand Admin', 'not-used')
       RETURNING id`,
    )
  ).rows[0].id
  await issueSession()
}

async function request(method, route, { authenticated = true, body, origin = config.appOrigin, session = cookie } = {}) {
  const headers = {}
  if (authenticated) headers.Cookie = session
  if (origin !== null) headers.Origin = origin
  const options = { method, headers }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(body)
  }
  return fetch(`${baseUrl}${route}`, options)
}

async function create(name, changes) {
  const response = await request('POST', '/api/v1/admin/brands', { body: brandBody(name, changes) })
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()))
  return (await response.json()).brand
}

async function uploadLogo(fileName = 'brand.png') {
  const response = await fetch(`${baseUrl}/api/v1/admin/media`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'image/png', 'X-File-Name': fileName },
    body: await image(),
  })
  assert.equal(response.status, 201)
  return (await response.json()).media
}

before(async () => {
  mediaDir = await mkdtemp(path.join(os.tmpdir(), 'special-finds-brands-test-'))
  config = { ...loadConfig(process.env), mediaDir, mediaBaseUrl: '/media' }
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
  storage = createLocalMediaStorage(mediaDir)
  const app = createApp({ db: pool, config, logger: silent, mediaStorage: storage })
  server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

beforeEach(async () => {
  await resetTestDatabase(pool)
  await rm(mediaDir, { recursive: true, force: true })
  await mkdir(mediaDir, { recursive: true })
  await createAdmin()
})

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())))
  await pool?.end()
  if (mediaDir) await rm(mediaDir, { recursive: true, force: true })
})

test('every Admin Brand endpoint rejects missing, invalid, expired, revoked, and disabled sessions', async () => {
  const endpoints = [
    ['GET', '/api/v1/admin/brands'],
    ['POST', '/api/v1/admin/brands', brandBody('Blocked')],
    ['PUT', '/api/v1/admin/brands/1', brandBody('Blocked')],
    ['PATCH', '/api/v1/admin/brands/1/status', { status: 'archived' }],
    ['DELETE', '/api/v1/admin/brands/1'],
  ]
  for (const [method, route, body] of endpoints) {
    assert.equal((await request(method, route, { authenticated: false, body })).status, 401)
    assert.equal((await request(method, route, { session: `sf_admin=${createSessionToken()}`, body })).status, 401)
  }

  const expiredToken = createSessionToken()
  const revokedToken = createSessionToken()
  await pool.query(
    `INSERT INTO admin_sessions (admin_id, token_hash, created_at, last_seen_at, expires_at)
     VALUES ($1, $2, now() - interval '32 days', now() - interval '31 days', now() - interval '1 day'),
            ($1, $3, now(), now(), now() + interval '1 day')`,
    [adminId, hashSessionToken(expiredToken), hashSessionToken(revokedToken)],
  )
  for (const [method, route, body] of endpoints) {
    assert.equal((await request(method, route, { session: `sf_admin=${expiredToken}`, body })).status, 401)
  }
  await pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [hashSessionToken(revokedToken)])
  for (const [method, route, body] of endpoints) {
    assert.equal((await request(method, route, { session: `sf_admin=${revokedToken}`, body })).status, 401)
  }
  await pool.query('UPDATE admins SET is_enabled = false WHERE id = $1', [adminId])
  for (const [method, route, body] of endpoints) {
    assert.equal((await request(method, route, { body })).status, 401)
  }
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM brands')).rows[0].count, 0)
})

test('production Brand mutations accept only the exact configured Origin for every mutation verb', async () => {
  const productionConfig = { ...config, nodeEnv: 'production', appOrigin: 'https://admin.example.com' }
  const app = createApp({ db: pool, config: productionConfig, logger: silent, mediaStorage: storage })
  const productionServer = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  const productionUrl = `http://127.0.0.1:${productionServer.address().port}`
  const send = (method, route, body, origin) => {
    const headers = {
      Cookie: cookie.replace('sf_admin=', '__Host-sf_admin='),
      'Content-Type': 'application/json',
    }
    if (origin !== undefined) headers.Origin = origin
    return fetch(`${productionUrl}${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    })
  }
  try {
    assert.equal((await send('POST', '/api/v1/admin/brands', brandBody('Allowed'), productionConfig.appOrigin)).status, 201)
    const edit = await create('Origin Edit', { position: 2 })
    const status = await create('Origin Status', { position: 3 })
    const removable = await create('Origin Delete', { position: 4 })
    await request('PATCH', `/api/v1/admin/brands/${removable.id}/status`, { body: { status: 'archived' } })
    const mutations = [
      ['POST', '/api/v1/admin/brands', brandBody('Blocked Create', { position: 5 })],
      ['PUT', `/api/v1/admin/brands/${edit.id}`, brandBody('Blocked Edit', { position: 2 })],
      ['PATCH', `/api/v1/admin/brands/${status.id}/status`, { status: 'archived' }],
      ['DELETE', `/api/v1/admin/brands/${removable.id}`, undefined],
    ]
    for (const origin of [
      'https://evil.example',
      'https://admin.example.com.evil.test',
      'https://other.example.com',
      'null',
      undefined,
    ]) {
      for (const [method, route, body] of mutations) {
        assert.equal((await send(method, route, body, origin)).status, 403)
      }
    }
    assert.equal((await pool.query('SELECT name FROM brands WHERE id = $1', [edit.id])).rows[0].name, 'Origin Edit')
    assert.equal((await pool.query('SELECT is_active FROM brands WHERE id = $1', [status.id])).rows[0].is_active, true)
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM brands WHERE id = $1', [removable.id])).rows[0].count, 1)

    assert.equal((await send('PUT', `/api/v1/admin/brands/${edit.id}`, brandBody('Allowed Edit', { position: 2 }), productionConfig.appOrigin)).status, 200)
    assert.equal((await send('PATCH', `/api/v1/admin/brands/${status.id}/status`, { status: 'archived' }, productionConfig.appOrigin)).status, 200)
    assert.equal((await send('DELETE', `/api/v1/admin/brands/${removable.id}`, undefined, productionConfig.appOrigin)).status, 204)
  } finally {
    await new Promise((resolve, reject) => productionServer.close((error) => (error ? reject(error) : resolve())))
  }
})

test('Brand create and list support trimmed names, optional logos, positions, counts, and deterministic order', async () => {
  const logo = await uploadLogo()
  const later = await create('  Nike  ', { logoMediaId: logo.id, position: 2 })
  const first = await create('Adidas', { position: 1 })
  await pool.query("INSERT INTO products (status, brand_id) VALUES ('draft', $1), ('archived', $1)", [later.id])

  assert.equal(later.name, 'Nike')
  assert.equal(later.slug, 'nike')
  assert.equal(later.logo.id, logo.id)
  assert.equal(first.logo, null)
  const dto = await request('GET', '/api/v1/admin/brands').then((response) => response.json())
  assert.deepEqual(dto.brands.map(({ id }) => id), [first.id, later.id])
  assert.equal(dto.brands[1].productCount, 2)
  assert.deepEqual(dto.counts, { all: 2, active: 2, archived: 0 })
})

test('Brand names are globally case-insensitive and concurrent slug allocation is safe and stable', async () => {
  const nike = await create('Nike')
  assert.equal((await request('POST', '/api/v1/admin/brands', { body: brandBody('NIKE') })).status, 409)
  const simultaneous = await Promise.all([
    request('POST', '/api/v1/admin/brands', { body: brandBody('Puma', { position: 2 }) }),
    request('POST', '/api/v1/admin/brands', { body: brandBody('puma', { position: 3 }) }),
  ])
  assert.deepEqual(simultaneous.map((response) => response.status).sort(), [201, 409])

  const collisions = await Promise.all([
    request('POST', '/api/v1/admin/brands', { body: brandBody('Acme!', { position: 4 }) }),
    request('POST', '/api/v1/admin/brands', { body: brandBody('Acme?', { position: 5 }) }),
  ])
  assert.ok(collisions.every((response) => response.status === 201))
  const slugs = await Promise.all(collisions.map(async (response) => (await response.json()).brand.slug))
  assert.deepEqual(slugs.sort(), ['acme', 'acme-2'])

  const renamed = await request('PUT', `/api/v1/admin/brands/${nike.id}`, { body: brandBody('Nike Global') })
  assert.equal(renamed.status, 200)
  assert.equal((await renamed.json()).brand.slug, 'nike')
})

test('Brand validation rejects malformed values and mass assignment without mutation', async () => {
  const invalidBodies = [
    {}, brandBody(''), brandBody('   '), brandBody('Bad\u0000Name'), brandBody('a'.repeat(41)),
    brandBody(['Array']), brandBody({ object: true }), brandBody('Valid', { logoMediaId: '0' }),
    brandBody('Valid', { logoMediaId: '999999' }), brandBody('Valid', { position: 0 }),
    brandBody('Valid', { position: 1.5 }), { ...brandBody('Valid'), id: '1' },
    { ...brandBody('Valid'), slug: 'forged' }, { ...brandBody('Valid'), isActive: false },
    { ...brandBody('Valid'), productCount: 5 }, { ...brandBody('Valid'), createdAt: 'now' },
    { ...brandBody('Valid'), updatedAt: 'now' }, { ...brandBody('Valid'), logo: { url: 'javascript:alert(1)' } },
    { ...brandBody('Valid'), logoUrl: 'https://evil.example/logo.png' },
    { ...brandBody('Valid'), randomField: true }, { ...brandBody('Valid'), adminId },
  ]
  for (const body of invalidBodies) {
    assert.equal((await request('POST', '/api/v1/admin/brands', { body })).status, 422)
  }
  assert.equal((await request('PUT', '/api/v1/admin/brands/nope', { body: brandBody('Valid') })).status, 422)
  assert.equal((await request('PATCH', '/api/v1/admin/brands/1/status', { body: { status: 'inactive' } })).status, 422)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM brands')).rows[0].count, 0)
})

test('Brand names preserve safe plain text at the boundary and reject invalid shapes', async () => {
  const accepted = [
    'a'.repeat(40),
    '<script>alert(1)</script>',
    "Robert'); DROP TABLE brands;--",
    String.raw`Quotes ' " and \\`,
    'Café 東京',
  ]
  for (const [index, name] of accepted.entries()) {
    const brand = await create(name, { position: index + 1 })
    assert.equal(brand.name, name)
  }
  for (const name of ['bad\nname', 'bad\tname']) {
    assert.equal((await request('POST', '/api/v1/admin/brands', { body: brandBody(name, { position: 6 }) })).status, 422)
  }
  const names = (await pool.query('SELECT name FROM brands ORDER BY position')).rows.map(({ name }) => name)
  assert.deepEqual(names, accepted)
})

test('Brand logo references require an available supported Media object and failed updates are atomic', async () => {
  const brand = await create('Original')
  const logo = await uploadLogo('missing.png')
  const linked = await create('Linked Logo', { logoMediaId: logo.id, position: 2 })
  await storage.delete(logo.url.split('/').at(-1))
  const storefront = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.equal(storefront.brands.find(({ id }) => id === linked.id).logo.url, logo.url)
  const missingFile = await fetch(`${baseUrl}${logo.url}`)
  assert.equal(missingFile.status, 404)
  assert.deepEqual(await missingFile.json(), { error: { code: 'media_not_found', message: 'Media not found.' } })
  const failed = await request('PUT', `/api/v1/admin/brands/${brand.id}`, {
    body: brandBody('Must Not Persist', { logoMediaId: logo.id, position: 9 }),
  })
  assert.equal(failed.status, 422)
  assert.deepEqual(
    (await pool.query('SELECT name, position, logo_file_id FROM brands WHERE id = $1', [brand.id])).rows[0],
    { name: 'Original', position: 1, logo_file_id: null },
  )
  const serialized = JSON.stringify(await failed.json())
  assert.doesNotMatch(serialized, /storage_key|\\Users\\|special-finds-brands-test|SELECT |stack/i)
})

test('archive and reactivate control public eligibility without changing Products', async () => {
  const logo = await uploadLogo('lifecycle.png')
  const brand = await create('Lifecycle', { logoMediaId: logo.id })
  const productId = (await pool.query("INSERT INTO products (status, brand_id) VALUES ('draft', $1) RETURNING id", [brand.id])).rows[0].id
  let storefront = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.deepEqual(storefront.brands.map(({ id }) => id), [brand.id])

  assert.equal((await request('PATCH', `/api/v1/admin/brands/${brand.id}/status`, { body: { status: 'archived' } })).status, 200)
  const alreadyArchived = await request('PATCH', `/api/v1/admin/brands/${brand.id}/status`, { body: { status: 'archived' } })
  assert.equal(alreadyArchived.status, 409)
  assert.equal((await alreadyArchived.json()).error.code, 'brand_status_unchanged')
  storefront = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.deepEqual(storefront.brands, [])
  assert.deepEqual(
    (await pool.query('SELECT status, brand_id FROM products WHERE id = $1', [productId])).rows[0],
    { status: 'draft', brand_id: brand.id },
  )
  assert.equal((await pool.query('SELECT logo_file_id FROM brands WHERE id = $1', [brand.id])).rows[0].logo_file_id, logo.id)

  assert.equal((await request('PATCH', `/api/v1/admin/brands/${brand.id}/status`, { body: { status: 'active' } })).status, 200)
  const alreadyActive = await request('PATCH', `/api/v1/admin/brands/${brand.id}/status`, { body: { status: 'active' } })
  assert.equal(alreadyActive.status, 409)
  assert.equal((await alreadyActive.json()).error.code, 'brand_status_unchanged')
  storefront = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.equal(storefront.brands[0].id, brand.id)
  assert.deepEqual(
    (await pool.query('SELECT status, brand_id FROM products WHERE id = $1', [productId])).rows[0],
    { status: 'draft', brand_id: brand.id },
  )
  assert.equal((await pool.query('SELECT logo_file_id FROM brands WHERE id = $1', [brand.id])).rows[0].logo_file_id, logo.id)
})

test('Brand archive is blocked only by active Products and allowed for Draft or Archived Products', async () => {
  const blocked = await create('Active Products')
  await pool.query("INSERT INTO products (status,name,slug,sku,base_price_cents,brand_id) VALUES ('active','Live','live-brand-block','LIVE-BRAND',100,$1)", [blocked.id])
  let response = await request('PATCH', `/api/v1/admin/brands/${blocked.id}/status`, { body: { status: 'archived' } })
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { error: { code: 'brand_has_active_products', message: 'This brand can’t be archived while active products use it.' } })
  assert.equal((await pool.query('SELECT is_active FROM brands WHERE id=$1', [blocked.id])).rows[0].is_active, true)

  const allowed = await create('Inactive Products')
  await pool.query("INSERT INTO products (status,brand_id) VALUES ('draft',$1),('archived',$1)", [allowed.id])
  response = await request('PATCH', `/api/v1/admin/brands/${allowed.id}/status`, { body: { status: 'archived' } })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).brand.isActive, false)
})

test('Brand delete requires archive, blocks Product dependencies, and preserves Media', async () => {
  const logo = await uploadLogo('delete-safe.png')
  const empty = await create('Empty', { logoMediaId: logo.id })
  assert.equal((await request('DELETE', `/api/v1/admin/brands/${empty.id}`)).status, 409)
  await request('PATCH', `/api/v1/admin/brands/${empty.id}/status`, { body: { status: 'archived' } })
  assert.equal((await request('DELETE', `/api/v1/admin/brands/${empty.id}`)).status, 204)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files WHERE id = $1', [logo.id])).rows[0].count, 1)
  assert.equal((await readdir(mediaDir)).length, 1)

  const used = await create('Used')
  const productId = (await pool.query("INSERT INTO products (status, brand_id) VALUES ('draft', $1) RETURNING id", [used.id])).rows[0].id
  await request('PATCH', `/api/v1/admin/brands/${used.id}/status`, { body: { status: 'archived' } })
  const blocked = await request('DELETE', `/api/v1/admin/brands/${used.id}`)
  assert.equal(blocked.status, 409)
  assert.equal((await blocked.json()).error.code, 'brand_has_products')
  assert.equal((await pool.query('SELECT brand_id FROM products WHERE id = $1', [productId])).rows[0].brand_id, used.id)
})

test('Brand foreign key remains the final protection during a concurrent delete race', async () => {
  const brand = await create('Delete Race')
  await request('PATCH', `/api/v1/admin/brands/${brand.id}/status`, { body: { status: 'archived' } })
  const deleting = await pool.connect()
  const linking = await pool.connect()
  try {
    await deleting.query('BEGIN')
    await deleting.query('SELECT id FROM brands WHERE id = $1 FOR UPDATE', [brand.id])
    assert.equal((await deleting.query('SELECT count(*)::int AS count FROM products WHERE brand_id = $1', [brand.id])).rows[0].count, 0)

    await linking.query('BEGIN')
    const linkOutcome = linking
      .query("INSERT INTO products (status, brand_id) VALUES ('draft', $1)", [brand.id])
      .then(() => ({ error: null }), (error) => ({ error }))
    await new Promise((resolve) => setTimeout(resolve, 25))
    await deleting.query('DELETE FROM brands WHERE id = $1', [brand.id])
    await deleting.query('COMMIT')

    const { error } = await linkOutcome
    assert.equal(error?.code, '23503')
    await linking.query('ROLLBACK')
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM brands WHERE id = $1', [brand.id])).rows[0].count, 0)
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM products WHERE brand_id = $1', [brand.id])).rows[0].count, 0)
  } finally {
    await deleting.query('ROLLBACK').catch(() => {})
    await linking.query('ROLLBACK').catch(() => {})
    deleting.release()
    linking.release()
  }
})

test('public Brand DTO is active-only, ordered, allowlisted, and preserves existing storefront domains', async () => {
  const logo = await uploadLogo('public.png')
  const later = await create('Public Logo', { logoMediaId: logo.id, position: 2 })
  const first = await create('Public Plain', { position: 1 })
  const tied = await create('Public Tied', { position: 1 })
  const archived = await create('Private', { position: 3 })
  await request('PATCH', `/api/v1/admin/brands/${archived.id}/status`, { body: { status: 'archived' } })
  await pool.query("INSERT INTO categories (name, slug, position) VALUES ('Bags', 'bags', 1)")

  const dto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.deepEqual(Object.keys(dto).sort(), ['brands', 'categories', 'content', 'settings'])
  assert.deepEqual(dto.brands.map(({ id }) => id), [first.id, tied.id, later.id])
  assert.deepEqual(Object.keys(dto.brands[0]).sort(), ['id', 'logo', 'name', 'slug'])
  assert.deepEqual(Object.keys(dto.brands.find(({ id }) => id === later.id).logo).sort(), ['alt', 'url'])
  assert.equal(dto.categories[0].slug, 'bags')
  assert.deepEqual(Object.keys(dto.settings).sort(), [
    'businessPhone', 'checkoutPaused', 'deliveryFeeInsideCents', 'deliveryFeeOutsideCents',
    'freeDelivery', 'instagramUrl', 'supportEmail',
  ])
  assert.deepEqual(Object.keys(dto.content).sort(), ['announcementBar', 'homepagePictures', 'policies'])
  assert.doesNotMatch(
    JSON.stringify(dto),
    /Private|logo_file_id|productCount|isActive|createdAt|updatedAt|storage_key|special-finds-brands-test/i,
  )
})
