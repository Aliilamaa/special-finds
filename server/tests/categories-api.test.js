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

const categoryBody = (name, changes = {}) => ({
  name,
  parentId: null,
  imageMediaId: null,
  position: 1,
  ...changes,
})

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
       VALUES ('category_admin', 'categories@example.com', 'Category Admin', 'not-used')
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
  const response = await request('POST', '/api/v1/admin/categories', { body: categoryBody(name, changes) })
  assert.equal(response.status, 201, JSON.stringify(await response.clone().json()))
  return (await response.json()).category
}

async function uploadImage(fileName = 'category.png') {
  const response = await fetch(`${baseUrl}/api/v1/admin/media`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'image/png', 'X-File-Name': fileName },
    body: await image(),
  })
  assert.equal(response.status, 201)
  return (await response.json()).media
}

before(async () => {
  mediaDir = await mkdtemp(path.join(os.tmpdir(), 'special-finds-categories-test-'))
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

test('every Admin Category endpoint requires an enabled authenticated Admin and mutations require Origin', async () => {
  const endpoints = [
    ['GET', '/api/v1/admin/categories'],
    ['POST', '/api/v1/admin/categories', categoryBody('Blocked')],
    ['PUT', '/api/v1/admin/categories/1', categoryBody('Blocked')],
    ['PATCH', '/api/v1/admin/categories/1/status', { status: 'archived' }],
    ['DELETE', '/api/v1/admin/categories/1'],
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
  for (const token of [expiredToken]) {
    for (const [method, route, body] of endpoints) {
      assert.equal((await request(method, route, { session: `sf_admin=${token}`, body })).status, 401)
    }
  }
  await pool.query('DELETE FROM admin_sessions WHERE token_hash = $1', [hashSessionToken(revokedToken)])
  for (const [method, route, body] of endpoints) {
    assert.equal((await request(method, route, { session: `sf_admin=${revokedToken}`, body })).status, 401)
  }
  for (const [method, route, body] of endpoints.slice(1)) {
    assert.equal((await request(method, route, { body, origin: 'https://evil.example' })).status, 403)
  }
  await pool.query('UPDATE admins SET is_enabled = false WHERE id = $1', [adminId])
  for (const [method, route, body] of endpoints) {
    assert.equal((await request(method, route, { body })).status, 401)
  }
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM categories')).rows[0].count, 0)
})

test('production Category mutations require the exact configured Origin', async () => {
  const productionConfig = { ...config, nodeEnv: 'production', appOrigin: 'https://admin.example.com' }
  const app = createApp({ db: pool, config: productionConfig, logger: silent, mediaStorage: storage })
  const productionServer = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  const productionUrl = `http://127.0.0.1:${productionServer.address().port}`
  try {
    const send = (origin, name) => {
      const headers = { Cookie: cookie.replace('sf_admin=', '__Host-sf_admin='), 'Content-Type': 'application/json' }
      if (origin !== undefined) headers.Origin = origin
      return fetch(`${productionUrl}/api/v1/admin/categories`, {
        method: 'POST', headers, body: JSON.stringify(categoryBody(name)),
      })
    }
    assert.equal((await send(productionConfig.appOrigin, 'Allowed')).status, 201)
    for (const [origin, name] of [
      ['https://evil.example', 'Wrong'],
      ['https://admin.example.com.evil.test', 'Lookalike'],
      ['https://other.example.com', 'Cross-site'],
      ['null', 'Null'],
      [undefined, 'Missing'],
    ]) {
      assert.equal((await send(origin, name)).status, 403)
    }
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM categories')).rows[0].count, 1)
  } finally {
    await new Promise((resolve, reject) => productionServer.close((error) => (error ? reject(error) : resolve())))
  }
})

test('create supports top-level and nested categories, trims names, stores position, and references one uploaded image', async () => {
  const media = await uploadImage()
  const parent = await create('  Bags  ', { position: 2 })
  const child = await create('Shoulder Bags', { parentId: parent.id, imageMediaId: media.id, position: 3 })
  const noImage = await create('Shoes', { position: 1 })
  assert.equal(parent.name, 'Bags')
  assert.equal(parent.slug, 'bags')
  assert.equal(child.parentId, parent.id)
  assert.equal(child.position, 3)
  assert.equal(child.image.id, media.id)
  assert.equal(child.image.url, media.url)
  assert.equal(noImage.image, null)
  assert.equal((await readdir(mediaDir)).length, 1)

  const listed = await request('GET', '/api/v1/admin/categories').then((response) => response.json())
  assert.deepEqual(listed.categories.map((item) => item.name), ['Shoes', 'Bags'])
  assert.equal(listed.categories[1].children[0].name, 'Shoulder Bags')
  assert.deepEqual(listed.counts, { active: 3, archived: 0, total: 3 })
})

test('sibling names are case-insensitive while global slugs get deterministic suffixes', async () => {
  const first = await create('Bags')
  const duplicate = await request('POST', '/api/v1/admin/categories', { body: categoryBody('BAGS') })
  assert.equal(duplicate.status, 409)
  assert.equal((await duplicate.json()).error.code, 'category_conflict')

  const parentOne = await create('Parent One', { position: 2 })
  const parentTwo = await create('Parent Two', { position: 3 })
  const one = await create('Accessories', { parentId: parentOne.id })
  const two = await create('Accessories', { parentId: parentTwo.id })
  assert.equal(one.slug, 'accessories')
  assert.equal(two.slug, 'accessories-2')
  assert.equal((await request('POST', '/api/v1/admin/categories', {
    body: categoryBody('ACCESSORIES', { parentId: parentOne.id }),
  })).status, 409)
  assert.equal(first.slug, 'bags')

  const simultaneous = await Promise.all([
    request('POST', '/api/v1/admin/categories', { body: categoryBody('Shoes', { position: 4 }) }),
    request('POST', '/api/v1/admin/categories', { body: categoryBody('shoes', { position: 5 }) }),
  ])
  assert.deepEqual(simultaneous.map((response) => response.status).sort(), [201, 409])

  const crossBase = await Promise.all([
    request('POST', '/api/v1/admin/categories', {
      body: categoryBody('Bags', { parentId: parentOne.id, position: 2 }),
    }),
    request('POST', '/api/v1/admin/categories', {
      body: categoryBody('Bags-2', { parentId: parentTwo.id, position: 2 }),
    }),
  ])
  assert.deepEqual(crossBase.map((response) => response.status), [201, 201])
  const crossBaseSlugs = await Promise.all(crossBase.map(async (response) => (await response.json()).category.slug))
  assert.equal(new Set(crossBaseSlugs).size, 2)
})

test('parent changes reject self and descendant cycles but allow safe reparenting without changing slug', async () => {
  const a = await create('A')
  const b = await create('B', { parentId: a.id })
  const c = await create('C', { parentId: b.id })
  const d = await create('D', { position: 2 })
  const update = (category, changes) => request('PUT', `/api/v1/admin/categories/${category.id}`, {
    body: categoryBody(category.name, { parentId: category.parentId, position: category.position, ...changes }),
  })

  for (const parentId of [a.id, b.id, c.id]) {
    const response = await update(a, { parentId })
    assert.equal(response.status, 422)
    assert.ok((await response.json()).error.fields.parentId)
  }
  const moved = await update(c, { parentId: d.id, name: 'Renamed C', position: 2 })
  assert.equal(moved.status, 200)
  const category = (await moved.json()).category
  assert.equal(category.parentId, d.id)
  assert.equal(category.slug, c.slug)
})

test('Admin tree ordering and product counts match the current subtree-counting behavior', async () => {
  const first = await create('First', { position: 2 })
  const second = await create('Second', { position: 1 })
  const childOne = await create('Child One', { parentId: first.id, position: 1 })
  const childTwo = await create('Child Two', { parentId: first.id, position: 1 })
  await pool.query("INSERT INTO products (status, category_id) VALUES ('draft', $1), ('archived', $2), ('draft', $2)", [first.id, childOne.id])

  const dto = await request('GET', '/api/v1/admin/categories').then((response) => response.json())
  assert.deepEqual(dto.categories.map(({ id }) => id), [second.id, first.id])
  const parent = dto.categories[1]
  assert.deepEqual(parent.children.map(({ id }) => id), [childOne.id, childTwo.id])
  assert.equal(parent.directProductCount, 1)
  assert.equal(parent.productCount, 3)
  assert.equal(parent.children[0].productCount, 2)
})

test('archive preserves descendant status and public effective visibility; reactivation never changes ancestors', async () => {
  const parent = await create('Visible Parent')
  const child = await create('Visible Child', { parentId: parent.id })
  let publicDto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.equal(publicDto.categories[0].children[0].id, child.id)

  assert.equal((await request('PATCH', `/api/v1/admin/categories/${parent.id}/status`, { body: { status: 'archived' } })).status, 200)
  publicDto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.deepEqual(publicDto.categories, [])
  assert.equal((await pool.query('SELECT is_active FROM categories WHERE id = $1', [child.id])).rows[0].is_active, true)

  await request('PATCH', `/api/v1/admin/categories/${child.id}/status`, { body: { status: 'archived' } })
  await request('PATCH', `/api/v1/admin/categories/${child.id}/status`, { body: { status: 'active' } })
  assert.deepEqual((await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())).categories, [])
  await request('PATCH', `/api/v1/admin/categories/${parent.id}/status`, { body: { status: 'active' } })
  publicDto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.equal(publicDto.categories[0].children[0].id, child.id)
})

test('Category archive blocks active Products in its subtree but allows Draft and Archived Products', async () => {
  const parent = await create('Parent blocker')
  const child = await create('Child blocker', { parentId: parent.id })
  await pool.query("INSERT INTO products (status,name,slug,sku,base_price_cents,category_id) VALUES ('active','Live','live-category-block','LIVE-CAT',100,$1)", [child.id])
  let response = await request('PATCH', `/api/v1/admin/categories/${parent.id}/status`, { body: { status: 'archived' } })
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { error: { code: 'category_has_active_products', message: 'This category canâ€™t be archived while active products use it.' } })
  assert.equal((await pool.query('SELECT is_active FROM categories WHERE id=$1', [parent.id])).rows[0].is_active, true)

  const allowed = await create('Inactive only')
  await pool.query("INSERT INTO products (status,category_id) VALUES ('draft',$1),('archived',$1)", [allowed.id])
  response = await request('PATCH', `/api/v1/admin/categories/${allowed.id}/status`, { body: { status: 'archived' } })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).category.isActive, false)
})

test('delete requires archive, refuses child/product dependencies, and never deletes referenced media', async () => {
  const media = await uploadImage('delete-safe.png')
  const empty = await create('Empty', { imageMediaId: media.id })
  assert.equal((await request('DELETE', `/api/v1/admin/categories/${empty.id}`)).status, 409)
  await request('PATCH', `/api/v1/admin/categories/${empty.id}/status`, { body: { status: 'archived' } })
  assert.equal((await request('DELETE', `/api/v1/admin/categories/${empty.id}`)).status, 204)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files WHERE id = $1', [media.id])).rows[0].count, 1)
  assert.equal((await readdir(mediaDir)).length, 1)

  const parent = await create('Blocked Parent')
  await create('Dependent Child', { parentId: parent.id })
  await request('PATCH', `/api/v1/admin/categories/${parent.id}/status`, { body: { status: 'archived' } })
  const childBlocked = await request('DELETE', `/api/v1/admin/categories/${parent.id}`)
  assert.equal(childBlocked.status, 409)
  assert.equal((await childBlocked.json()).error.code, 'category_has_children')

  const used = await create('Used')
  await pool.query("INSERT INTO products (status, category_id) VALUES ('draft', $1)", [used.id])
  await request('PATCH', `/api/v1/admin/categories/${used.id}/status`, { body: { status: 'archived' } })
  const productBlocked = await request('DELETE', `/api/v1/admin/categories/${used.id}`)
  assert.equal(productBlocked.status, 409)
  assert.equal((await productBlocked.json()).error.code, 'category_has_products')
})

test('Category validation rejects malformed IDs, invalid references, positions, and mass assignment atomically', async () => {
  const invalidBodies = [
    categoryBody(''),
    categoryBody('   '),
    categoryBody('Bad\u0000Name'),
    categoryBody('a'.repeat(41)),
    categoryBody(['Array']),
    categoryBody({ object: true }),
    categoryBody('Valid', { parentId: '0' }),
    categoryBody('Valid', { parentId: '999999' }),
    categoryBody('Valid', { parentId: '999999999999999999999999' }),
    categoryBody('Valid', { imageMediaId: '999999' }),
    categoryBody('Valid', { position: 0 }),
    categoryBody('Valid', { position: 1.5 }),
    { ...categoryBody('Valid'), slug: 'forged' },
    { ...categoryBody('Valid'), isActive: false },
    { ...categoryBody('Valid'), id: '55' },
    { ...categoryBody('Valid'), createdAt: '2026-01-01' },
    { ...categoryBody('Valid'), updatedAt: '2026-01-01' },
    { ...categoryBody('Valid'), productCount: 999 },
    { ...categoryBody('Valid'), children: [] },
    { ...categoryBody('Valid'), deleteBlockers: [] },
    { ...categoryBody('Valid'), imageUrl: 'javascript:alert(1)' },
    { ...categoryBody('Valid'), random: true },
  ]
  for (const body of invalidBodies) {
    assert.equal((await request('POST', '/api/v1/admin/categories', { body })).status, 422)
  }
  const unavailable = await uploadImage('missing.png')
  await storage.delete(unavailable.url.split('/').at(-1))
  assert.equal((await request('POST', '/api/v1/admin/categories', {
    body: categoryBody('Unavailable image', { imageMediaId: unavailable.id }),
  })).status, 422)
  assert.equal((await request('PUT', '/api/v1/admin/categories/not-an-id', { body: categoryBody('Valid') })).status, 422)
  assert.equal((await request('PUT', '/api/v1/admin/categories/99999', { body: categoryBody('Valid') })).status, 404)
  assert.equal((await request('PATCH', '/api/v1/admin/categories/99999/status', { body: { status: 'draft' } })).status, 422)
  assert.equal((await request('PATCH', '/api/v1/admin/categories/99999/status', { body: { status: 'active', slug: 'x' } })).status, 422)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM categories')).rows[0].count, 0)
})

test('Category failures expose only safe structured errors', async () => {
  const category = await create('Safe Errors')
  const responses = [
    await request('POST', '/api/v1/admin/categories', { body: categoryBody('SAFE ERRORS') }),
    await request('POST', '/api/v1/admin/categories', { body: categoryBody('Missing Parent', { parentId: '999999' }) }),
    await request('POST', '/api/v1/admin/categories', { body: categoryBody('Direct URL', { imageUrl: 'https://example.test/image.jpg' }) }),
    await request('DELETE', `/api/v1/admin/categories/${category.id}`),
  ]
  for (const response of responses) {
    assert.ok([409, 422].includes(response.status))
    const body = await response.json()
    assert.deepEqual(Object.keys(body), ['error'])
    assert.ok(['code', 'message', 'fields'].every((key) => key in body.error || key === 'fields'))
    assert.doesNotMatch(
      JSON.stringify(body),
      /SELECT |INSERT |UPDATE |DELETE FROM|constraint|postgres|stack|DATABASE_URL|storage_key|\\Users\\/i,
    )
  }
})

test('Category names remain bounded plain text and slug generation is deterministic and path-safe', async () => {
  const values = [
    'x'.repeat(40),
    'Café',
    '<script>alert(1)</script>',
    "'); DROP TABLE categories; --",
    '../admin/categories',
    '!!!',
    '???',
    'é',
    'ë',
  ]
  const created = []
  for (let index = 0; index < values.length; index += 1) {
    created.push(await create(values[index], { position: index + 1 }))
  }
  assert.deepEqual(created.map(({ name }) => name), values)
  assert.deepEqual(created.slice(5, 7).map(({ slug }) => slug), ['category', 'category-2'])
  assert.deepEqual(created.slice(7).map(({ slug }) => slug), ['e', 'e-2'])
  assert.ok(created.every(({ slug }) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)))
  assert.equal((await pool.query('SELECT to_regclass($1) AS table_name', ['categories'])).rows[0].table_name, 'categories')
})

test('failed Category update is atomic and does not partially change hierarchy or fields', async () => {
  const original = await create('Original')
  const parent = await create('Parent', { position: 2 })
  const unavailable = await uploadImage('atomic-missing.png')
  await storage.delete(unavailable.url.split('/').at(-1))

  const response = await request('PUT', `/api/v1/admin/categories/${original.id}`, {
    body: categoryBody('Changed', {
      parentId: parent.id,
      imageMediaId: unavailable.id,
      position: 9,
    }),
  })
  assert.equal(response.status, 422)
  const row = (await pool.query(
    'SELECT parent_id, name, position, image_file_id FROM categories WHERE id = $1',
    [original.id],
  )).rows[0]
  assert.deepEqual(row, { parent_id: null, name: 'Original', position: 1, image_file_id: null })
})

test('public Category tree is deeply archive-safe and ordered by position then stable ID', async () => {
  const second = await create('Second', { position: 1 })
  const first = await create('First', { position: 1 })
  const childTwo = await create('Child Two', { parentId: first.id, position: 1 })
  const childOne = await create('Child One', { parentId: first.id, position: 1 })
  const hidden = await create('Hidden Child', { parentId: first.id, position: 2 })
  await create('Active Grandchild', { parentId: hidden.id })
  const hiddenRoot = await create('Hidden Root', { position: 3 })
  await create('Hidden Root Child', { parentId: hiddenRoot.id })
  await request('PATCH', `/api/v1/admin/categories/${hidden.id}/status`, { body: { status: 'archived' } })
  await request('PATCH', `/api/v1/admin/categories/${hiddenRoot.id}/status`, { body: { status: 'archived' } })

  const dto = await request('GET', '/api/v1/storefront', { authenticated: false }).then((response) => response.json())
  assert.deepEqual(dto.categories.map(({ id }) => id), [second.id, first.id])
  assert.deepEqual(dto.categories[1].children.map(({ id }) => id), [childTwo.id, childOne.id])
  assert.doesNotMatch(JSON.stringify(dto.categories), /Hidden Child|Active Grandchild|Hidden Root/)
})

test('public storefront exposes only effectively active Category fields and survives a missing image file', async () => {
  const media = await uploadImage('public.png')
  const visible = await create('Public', { imageMediaId: media.id })
  const archived = await create('Private', { position: 2 })
  await request('PATCH', `/api/v1/admin/categories/${archived.id}/status`, { body: { status: 'archived' } })
  await storage.delete(media.url.split('/').at(-1))

  const response = await request('GET', '/api/v1/storefront', { authenticated: false })
  assert.equal(response.status, 200)
  const dto = await response.json()
  assert.equal(dto.categories.length, 1)
  assert.deepEqual(dto.categories[0], {
    id: visible.id,
    name: 'Public',
    slug: 'public',
    image: { url: media.url, alt: 'Public' },
    children: [],
  })
  assert.ok(dto.settings)
  assert.ok(dto.content.announcementBar)
  assert.equal('textBar' in dto.content, false)
  assert.ok(dto.content.policies)
  assert.doesNotMatch(
    JSON.stringify(dto.categories),
    /Private|parentId|imageMediaId|image_file_id|directProductCount|productCount|createdAt|updatedAt|storage_key|special-finds-categories-test/i,
  )
  assert.equal((await fetch(`${baseUrl}${media.url}`)).status, 404)
})
