import { productReferences } from './product-fixture.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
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

const silent = { info() {}, error() {} }
const SKU_TAKEN = 'This SKU is already in use. Enter a unique SKU.'
let references, adminId, baseUrl, config, cookie, mediaDir, pool, server, storage, stagingStorage, productSaveService, failStagingDelete, failPublicWriteAt, failPublicWriteAfterAt, publicWriteCalls
let pauseStagingWrite = false, stagingWriteStartedResolve, resumeStagingWrite

const simple = (changes = {}) => ({
  name: null, description: null, productSku: null, categoryId: references.categoryId, brandId: references.brandId,
  basePriceCents: null, salePriceCents: null, isBestSeller: false,
  isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [],
  variants: [{ id: null, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: null, threshold: null, mediaKey: null, isActive: true }],
  acknowledgeStockBelowReserved: false,
  ...changes,
})

async function request(method, route, { body, authenticated = true, origin = config.appOrigin, session = cookie, creationKey } = {}) {
  const headers = {}
  if (authenticated) headers.Cookie = session
  if (origin !== null) headers.Origin = origin
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (method === 'POST' && route === '/api/v1/admin/products' && creationKey !== null) headers['Idempotency-Key'] = creationKey ?? randomUUID()
  return fetch(`${baseUrl}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
}

async function stagedUpload(operationKey, imageKey, bytes, session = cookie) {
  return fetch(`${baseUrl}/api/v1/admin/product-save-operations/${operationKey}/media/${imageKey}`, {
    method: 'PUT',
    headers: { Cookie: session, Origin: config.appOrigin, 'Content-Type': 'image/png', 'X-File-Name': 'staged.png' },
    body: bytes,
  })
}

async function createDraft() {
  const response = await request('POST', '/api/v1/admin/products', { body: simple() })
  assert.equal(response.status, 201)
  return (await response.json()).product
}

async function upload() {
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: '#c97f73' } }).png().toBuffer()
  const response = await fetch(`${baseUrl}/api/v1/admin/media`, { method: 'POST', headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'image/png', 'X-File-Name': 'product.png' }, body: bytes })
  assert.equal(response.status, 201)
  return (await response.json()).media
}

async function save(id, body) {
  return request('PUT', `/api/v1/admin/products/${id}`, { body })
}

async function addOrderItem(product, variant, { status = 'pending_confirmation', quantity = 1, sequence = 1, image = null } = {}) {
  const tracking = `SF-AAAAA${String.fromCharCode(64 + sequence)}`
  const order = (await pool.query(
    `INSERT INTO orders (tracking_id,checkout_key,status,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
     VALUES ($1,$2,$3,'Customer','customer@example.com','+96171234567','inside_beirut','Beirut','Street',1000,0,1000,now()) RETURNING id`,
    [tracking, `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`, status],
  )).rows[0]
  await pool.query(
    `INSERT INTO order_items (order_id,line_number,product_id,variant_id,product_name,sku,options,quantity,unit_price_cents,sale_price_cents,image_file_id,image_url)
     VALUES ($1,1,$2,$3,'Snapshot','ORDER-SKU','[{"name":"Color","value":"Rose"}]',$4,1000,800,$5,$6)`,
    [order.id, product.id, variant.id, quantity, image?.id ?? null, image ? `https://media.example${image.url}` : null],
  )
  return order.id
}

before(async () => {
  mediaDir = await mkdtemp(path.join(os.tmpdir(), 'special-finds-products-test-'))
  config = { ...loadConfig(process.env), mediaDir, mediaBaseUrl: '/media' }
  pool = createPool(config, silent); await assertTestDatabase(pool)
  const publicFiles = createLocalMediaStorage(mediaDir)
  storage = Object.freeze({ ...publicFiles, async write(...args) {
    publicWriteCalls += 1
    if (publicWriteCalls === failPublicWriteAt) throw Object.assign(new Error('simulated public publication failure'), { code: 'SIMULATED_PUBLIC_WRITE' })
    const result = await publicFiles.write(...args)
    if (publicWriteCalls === failPublicWriteAfterAt) throw Object.assign(new Error('simulated lost public write confirmation'), { code: 'SIMULATED_PUBLIC_WRITE_CONFIRMATION_LOST' })
    return result
  } })
  const privateFiles = createLocalMediaStorage(path.join(mediaDir, 'private-staging'))
  stagingStorage = Object.freeze({ ...privateFiles,
    async write(key, bytes, options) {
      if (pauseStagingWrite) {
        pauseStagingWrite = false
        stagingWriteStartedResolve?.()
        await new Promise((resolve) => { resumeStagingWrite = resolve })
      }
      return privateFiles.write(key, bytes, options)
    },
    async delete(key) {
      if (failStagingDelete) throw Object.assign(new Error('simulated private storage deletion failure'), { code: 'SIMULATED' })
      return privateFiles.delete(key)
    },
  })
  const app = createApp({ db: pool, config, logger: silent, mediaStorage: storage, stagingStorage })
  productSaveService = app.locals.productSaveService
  server = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

beforeEach(async () => {
  await resetTestDatabase(pool); references = await productReferences(pool); await rm(mediaDir, { recursive: true, force: true }); await mkdir(mediaDir, { recursive: true })
  failStagingDelete = false
  failPublicWriteAt = null; failPublicWriteAfterAt = null; publicWriteCalls = 0
  pauseStagingWrite = false; stagingWriteStartedResolve = undefined; resumeStagingWrite = undefined
  adminId = (await pool.query("INSERT INTO admins (username,email,name,password_hash) VALUES ('product_admin','products@example.com','Product Admin','unused') RETURNING id")).rows[0].id
  const token = createSessionToken(); await pool.query("INSERT INTO admin_sessions (admin_id,token_hash,last_seen_at,expires_at) VALUES ($1,$2,now(),now()+interval '1 day')", [adminId, hashSessionToken(token)]); cookie = `sf_admin=${token}`
})

after(async () => { if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); await pool?.end(); if (mediaDir) await rm(mediaDir, { recursive: true, force: true }) })

test('every Product endpoint requires an authenticated enabled Admin', async () => {
  const endpoints = [['GET','/api/v1/admin/products'],['GET','/api/v1/admin/products/1'],['POST','/api/v1/admin/products'],['PUT','/api/v1/admin/products/1',simple()],['PATCH','/api/v1/admin/products/1/status',{status:'active'}],['DELETE','/api/v1/admin/products/1']]
  for (const [method, route, body] of endpoints) {
    assert.equal((await request(method, route, { authenticated: false, body })).status, 401)
    assert.equal((await request(method, route, { session: `sf_admin=${createSessionToken()}`, body })).status, 401)
  }
  const expired = createSessionToken(); const revoked = createSessionToken()
  await pool.query(`INSERT INTO admin_sessions (admin_id,token_hash,created_at,last_seen_at,expires_at) VALUES ($1,$2,now()-interval '2 days',now()-interval '2 days',now()-interval '1 day'),($1,$3,now(),now(),now()+interval '1 day')`, [adminId, hashSessionToken(expired), hashSessionToken(revoked)])
  for (const [method, route, body] of endpoints) assert.equal((await request(method, route, { session: `sf_admin=${expired}`, body })).status, 401)
  await pool.query('DELETE FROM admin_sessions WHERE token_hash=$1', [hashSessionToken(revoked)])
  for (const [method, route, body] of endpoints) assert.equal((await request(method, route, { session: `sf_admin=${revoked}`, body })).status, 401)
  await pool.query('UPDATE admins SET is_enabled=false WHERE id=$1', [adminId])
  for (const [method, route, body] of endpoints) assert.equal((await request(method, route, { body })).status, 401)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM products')).rows[0].count, 0)
})

test('production Product mutations require the exact Origin for every verb', async () => {
  const productionConfig = { ...config, nodeEnv: 'production', appOrigin: 'https://admin.example.com' }
  const app = createApp({ db: pool, config: productionConfig, logger: silent, mediaStorage: storage })
  const productionServer = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  const productionUrl = `http://127.0.0.1:${productionServer.address().port}`
  const send = (method, route, body, origin) => {
    const headers = { Cookie: cookie.replace('sf_admin=', '__Host-sf_admin=') }
    if (origin !== undefined) headers.Origin = origin
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (method === 'POST' && route === '/api/v1/admin/products') headers['Idempotency-Key'] = randomUUID()
    return fetch(`${productionUrl}${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  }
  try {
    const edit = await createDraft(); const status = await createDraft(); const removable = await createDraft()
    await request('PATCH', `/api/v1/admin/products/${removable.id}/status`, { body: { status: 'archived' } })
    const attacks = [['POST','/api/v1/admin/products'],['PUT',`/api/v1/admin/products/${edit.id}`,simple({name:'Blocked'})],['PATCH',`/api/v1/admin/products/${status.id}/status`,{status:'archived'}],['DELETE',`/api/v1/admin/products/${removable.id}`]]
    for (const origin of ['https://evil.example','https://admin.example.com.evil.test','https://other.example.com','null',undefined]) {
      for (const [method, route, body] of attacks) assert.equal((await send(method, route, body, origin)).status, 403)
    }
    assert.equal((await pool.query('SELECT name FROM products WHERE id=$1', [edit.id])).rows[0].name, null)
    assert.equal((await pool.query('SELECT status FROM products WHERE id=$1', [status.id])).rows[0].status, 'draft')
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM products WHERE id=$1', [removable.id])).rows[0].count, 1)
    assert.equal((await send('POST','/api/v1/admin/products',simple(),productionConfig.appOrigin)).status, 201)
    assert.equal((await send('PUT',`/api/v1/admin/products/${edit.id}`,simple({name:'Allowed'}),productionConfig.appOrigin)).status, 200)
    assert.equal((await send('PATCH',`/api/v1/admin/products/${status.id}/status`,{status:'archived'},productionConfig.appOrigin)).status, 200)
    assert.equal((await send('DELETE',`/api/v1/admin/products/${removable.id}`,undefined,productionConfig.appOrigin)).status, 204)
  } finally { await new Promise((resolve, reject) => productionServer.close((error) => error ? reject(error) : resolve())) }
})

test('Draft creation requires associations while other incomplete Draft fields may be saved', async () => {
  const product = await createDraft()
  assert.equal(product.status, 'draft'); assert.equal(product.name, '')
  assert.equal(product.variants.length, 1); assert.equal(product.variants[0].key, 'default'); assert.equal(product.variants[0].onHand, null)
  const response = await save(product.id, simple({ description: 'Still incomplete' }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).product.description, 'Still incomplete')
})

test('product creation requires a valid durable creation key', async () => {
  const missing = await request('POST', '/api/v1/admin/products', { body: simple(), creationKey: null })
  assert.equal(missing.status, 422)
  assert.equal((await missing.json()).error.fields.creationKey, 'Send a valid product creation key.')
  for (const creationKey of ['', 'not-a-uuid', '00000000-0000-0000-0000-000000000000']) {
    const response = await request('POST', '/api/v1/admin/products', { body: simple(), creationKey })
    assert.equal(response.status, 422)
  }
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM products')).rows[0].n, 0)
})

test('lost responses, repeated requests, and concurrent requests resolve to one created Product', async () => {
  const creationKey = randomUUID()
  const body = simple({ name: 'Idempotent draft', productSku: 'IDEMP-1' })
  const first = await request('POST', '/api/v1/admin/products', { body, creationKey })
  assert.equal(first.status, 201)
  const original = (await first.json()).product

  const retry = await request('POST', '/api/v1/admin/products', { body, creationKey })
  assert.equal(retry.status, 201)
  assert.equal((await retry.json()).product.id, original.id)

  const concurrentKey = randomUUID()
  const concurrentBody = simple({ name: 'Concurrent draft', productSku: 'CONCURRENT-1' })
  const concurrent = await Promise.all(Array.from({ length: 5 }, () => request('POST', '/api/v1/admin/products', { body: concurrentBody, creationKey: concurrentKey })))
  assert.deepEqual(concurrent.map(({ status }) => status), [201, 201, 201, 201, 201])
  const concurrentIds = await Promise.all(concurrent.map(async (response) => (await response.json()).product.id))
  assert.equal(new Set(concurrentIds).size, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM products WHERE creation_key=$1', [creationKey])).rows[0].n, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM products WHERE creation_key=$1', [concurrentKey])).rows[0].n, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM product_variants WHERE product_id=$1', [original.id])).rows[0].n, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM product_variants WHERE product_id=$1', [concurrentIds[0]])).rows[0].n, 1)

  const recovered = await request('GET', `/api/v1/admin/products/creation/${creationKey}`)
  assert.equal(recovered.status, 200)
  assert.equal((await recovered.json()).product.id, original.id)
})

test('conflicting reuse of a creation key is rejected without changing the original Product', async () => {
  const creationKey = randomUUID()
  const original = simple({ name: 'Original request', productSku: 'ORIGINAL-1' })
  const created = await request('POST', '/api/v1/admin/products', { body: original, creationKey })
  assert.equal(created.status, 201)
  const product = (await created.json()).product

  const conflict = await request('POST', '/api/v1/admin/products', { body: simple({ name: 'Conflicting retry', productSku: 'OTHER-1' }), creationKey })
  assert.equal(conflict.status, 409)
  const error = (await conflict.json()).error
  assert.equal(error.code, 'product_creation_conflict')
  assert.match(error.message, /already used with different details/i)
  const unchanged = (await request('GET', `/api/v1/admin/products/${product.id}`).then((response) => response.json())).product
  assert.equal(unchanged.name, 'Original request')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM products')).rows[0].n, 1)
})

test('activation failure preserves the created draft and the creation retry returns it', async () => {
  const creationKey = randomUUID()
  const body = simple()
  const created = await request('POST', '/api/v1/admin/products', { body, creationKey })
  const product = (await created.json()).product
  const activation = await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body: { status: 'active' } })
  assert.equal(activation.status, 409)
  assert.equal((await activation.json()).error.code, 'product_not_ready')

  const retry = await request('POST', '/api/v1/admin/products', { body, creationKey })
  assert.equal((await retry.json()).product.id, product.id)
  assert.equal((await request('GET', `/api/v1/admin/products/${product.id}`).then((response) => response.json())).product.status, 'draft')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM products')).rows[0].n, 1)
})

test('staged Product save uploads privately, resolves Variant media, and recovers lost responses idempotently', async () => {
  const operationKey = randomUUID(); const imageKey = randomUUID()
  const opened = await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {} })
  assert.equal(opened.status, 200)
  assert.equal((await opened.json()).operation.state, 'open')

  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#c97f73' } }).png().toBuffer()
  const uploaded = await stagedUpload(operationKey, imageKey, bytes)
  assert.equal(uploaded.status, 200)
  assert.equal((await uploaded.json()).image.state, 'staged')
  const duplicate = await stagedUpload(operationKey, imageKey, bytes)
  assert.equal(duplicate.status, 200)
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1 AND purpose='quarantine_upload'", [operationKey])).rows[0].count, 1)
  const differentBytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#287cc0' } }).png().toBuffer()
  assert.equal((await stagedUpload(operationKey, imageKey, differentBytes)).status, 409)

  const stage = (await pool.query('SELECT quarantine_storage_key FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2', [operationKey, imageKey])).rows[0]
  const privatePath = await fetch(`${baseUrl}/media/${stage.quarantine_storage_key}`)
  assert.equal(privatePath.status, 404, 'quarantine bytes are not exposed through public media routes')
  const recovered = await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {} })
  assert.equal((await recovered.json()).operation.images[0].key, imageKey, 'reopening the same operation recovers its staged image')

  const product = simple({
    name: 'Staged test product', productSku: null, basePriceCents: 2500,
    media: [{ id: null, key: imageKey, mediaId: null, stagedImageKey: imageKey, position: 1, isActive: true, description: null }],
    options: [{ id: null, key: 'color', name: 'Color', position: 1, isActive: true, values: [{ id: null, key: 'rose', label: 'Rose', position: 1, isActive: true, priceAdjustmentCents: 0, mediaKey: null }] }],
    variants: [{ id: null, key: 'rose', valueKeys: ['rose'], sku: 'STAGED-ROSE', priceOverrideCents: null, salePriceOverrideCents: null, onHand: 2, threshold: null, mediaKey: imageKey, isActive: true }],
  })
  const invalidCommit = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product: { ...product, brandId: '987654321' } } })
  assert.equal(invalidCommit.status, 422)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM products')).rows[0].count, 0, 'a failed initial save does not create a partial Product')
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files')).rows[0].count, 0, 'a failed aggregate transaction does not publish a media association')
  const failedPromotion = (await pool.query("SELECT storage_key FROM product_save_storage_attempts WHERE operation_key=$1 AND purpose='public_promotion' AND state='writing'", [operationKey])).rows[0]
  assert.ok(failedPromotion, 'the publication attempt remains tracked without a public write')
  assert.equal((await fetch(`${baseUrl}/media/${failedPromotion.storage_key}`)).status, 404, 'a failed product transaction must not expose its staged image in public storage')
  await pool.query("UPDATE product_save_stage_media SET upload_lease_until=now()-interval '1 second' WHERE operation_key=$1 AND client_image_key=$2", [operationKey, imageKey])
  const concurrent = await Promise.all([0, 1].map(() => request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })))
  const results = await Promise.all(concurrent.map(async (response) => ({ status: response.status, body: await response.json() })))
  assert.ok(results.some(({ status }) => status === 200), JSON.stringify(results))
  assert.ok(results.every(({ status, body }) => status === 200 || (status === 409 && body.error.code === 'save_in_progress')))
  const saved = results.find(({ status }) => status === 200).body.product
  assert.equal(saved.status, 'draft', 'staged save does not bypass product activation requirements')
  assert.equal(saved.media.length, 1)
  assert.equal(saved.variants.find(({ isActive }) => isActive).media.id, saved.media[0].id)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_media WHERE product_id=$1', [saved.id])).rows[0].count, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files')).rows[0].count, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_operations WHERE operation_key=$1 AND state=\'completed\' AND result_product_id=$2', [operationKey, saved.id])).rows[0].count, 1)

  const repeated = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })
  assert.equal(repeated.status, 200)
  assert.equal((await repeated.json()).product.id, saved.id)
  const reopened = await request('GET', `/api/v1/admin/product-save-operations/${operationKey}`)
  assert.equal(reopened.status, 200)
  const reopenedProduct = (await reopened.json()).product
  assert.equal(reopenedProduct.id, saved.id)
  assert.equal(reopenedProduct.variants.find(({ isActive }) => isActive).media.id, saved.media[0].id)
  assert.equal((await fetch(`${baseUrl}${saved.media[0].src}`)).status, 200, 'quarantine cleanup does not remove associated public media')
  await pool.query(
    `UPDATE product_save_storage_attempts SET lease_until=now()-interval '16 minutes'
      WHERE operation_key=$1 AND purpose='public_promotion' AND NOT EXISTS (SELECT 1 FROM media_files WHERE storage_key=product_save_storage_attempts.storage_key)`,
    [operationKey],
  )
  await productSaveService.cleanup()
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1', [operationKey])).rows[0].count, 0)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_stage_media WHERE operation_key=$1', [operationKey])).rows[0].count, 0)
  const deleted = await request('DELETE', `/api/v1/admin/products/${saved.id}`)
  assert.equal(deleted.status, 204)
  const tombstone = (await pool.query('SELECT result_product_id,result_deleted_at,expires_at FROM product_save_operations WHERE operation_key=$1', [operationKey])).rows[0]
  assert.equal(tombstone.result_product_id, null)
  assert.ok(tombstone.result_deleted_at)
})

test('failed public publication keeps an active Product hidden and resumes idempotently on retry', async () => {
  const operationKey = randomUUID(); const imageKey = randomUUID()
  await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {} })
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#547993' } }).png().toBuffer()
  assert.equal((await stagedUpload(operationKey, imageKey, bytes)).status, 200)
  const product = simple({
    name: 'Pending media publication', productSku: 'PENDING-PUB', basePriceCents: 2500,
    media: [{ id: null, key: imageKey, mediaId: null, stagedImageKey: imageKey, position: 1, isActive: true, description: null }],
    variants: [{ id: null, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 2, threshold: null, mediaKey: imageKey, isActive: true }],
  })
  failPublicWriteAt = publicWriteCalls + 1
  const failed = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })
  assert.equal(failed.status, 500, 'a failed object write is reported for retry after the DB commit')
  const operation = (await pool.query('SELECT state,result_product_id FROM product_save_operations WHERE operation_key=$1', [operationKey])).rows[0]
  assert.equal(operation.state, 'completed')
  const savedId = String(operation.result_product_id)
  const media = (await pool.query('SELECT storage_key FROM media_files')).rows[0]
  assert.equal((await fetch(`${baseUrl}/media/${media.storage_key}`)).status, 404, 'no public object exists after the failed write')
  const pendingAttempt = (await pool.query("SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1 AND purpose='public_promotion' AND state='writing'", [operationKey])).rows[0].count
  assert.equal(pendingAttempt, 1)
  const activation = await request('PATCH', `/api/v1/admin/products/${savedId}/status`, { body: { status: 'active' } })
  assert.equal(activation.status, 409)
  assert.equal((await activation.json()).error.fields.media, 'Wait for all selected images to finish publishing before activation.')
  assert.equal((await request('DELETE', `/api/v1/admin/products/${savedId}`)).status, 409, 'deletion cannot orphan a pending publication')
  await pool.query("UPDATE products SET status='active' WHERE id=$1", [savedId])
  assert.equal((await request('GET', '/api/v1/storefront/products/pending-media-publication')).status, 404, 'public detail never advertises a pending image')

  const retried = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })
  assert.equal(retried.status, 200)
  const published = (await retried.json()).product
  assert.equal(published.id, savedId)
  assert.equal((await fetch(`${baseUrl}${published.media[0].src}`)).status, 200)
  const publicDetail = await request('GET', '/api/v1/storefront/products/pending-media-publication')
  assert.equal(publicDetail.status, 200)
  assert.equal((await publicDetail.json()).product.media.length, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM products WHERE id=$1', [savedId])).rows[0].count, 1, 'retry must not duplicate the Product')
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_media WHERE product_id=$1', [savedId])).rows[0].count, 1)
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1 AND purpose='public_promotion'", [operationKey])).rows[0].count, 0)
  const writeCalls = publicWriteCalls
  assert.equal((await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })).status, 200)
  assert.equal(publicWriteCalls, writeCalls, 'a completed retry does not create another public object')
})

test('partial image publication during an active Product edit preserves working media and retries only the pending image', async () => {
  const existing = await createDraft()
  const prior = await upload()
  const base = simple({
    name: 'Published media edit', productSku: 'PUBLISHED-EDIT', basePriceCents: 2500,
    media: [{ id: null, key: 'm1', mediaId: prior.id, position: 1, isActive: true, description: null }],
    variants: [{ ...simple().variants[0], id: existing.variants[0].id, onHand: 2 }],
  })
  const firstSave = await save(existing.id, base)
  assert.equal(firstSave.status, 200)
  const activated = await request('PATCH', `/api/v1/admin/products/${existing.id}/status`, { body: { status: 'active' } })
  assert.equal(activated.status, 200)
  const latest = (await request('GET', `/api/v1/admin/products/${existing.id}`).then((response) => response.json())).product
  const originalDetail = await request('GET', `/api/v1/storefront/products/${latest.slug}`)
  const originalBody = await originalDetail.json()
  assert.equal(originalDetail.status, 200, JSON.stringify(originalBody))
  assert.equal(originalBody.product.media.length, 1, JSON.stringify({ slug: latest.slug, body: originalBody, adminMedia: latest.media }))
  const originalUrl = originalBody.product.media[0].url
  assert.ok(originalUrl)
  assert.equal((await fetch(`${baseUrl}${originalUrl}`)).status, 200)

  const operationKey = randomUUID(); const firstKey = randomUUID(); const secondKey = randomUUID()
  assert.equal((await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: { productId: existing.id, expectedRevision: latest.revision } })).status, 200)
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#345c82' } }).png().toBuffer()
  assert.equal((await stagedUpload(operationKey, firstKey, bytes)).status, 200)
  assert.equal((await stagedUpload(operationKey, secondKey, bytes)).status, 200)
  const replacement = simple({
    name: base.name, productSku: base.productSku, basePriceCents: base.basePriceCents,
    media: [firstKey, secondKey].map((key, index) => ({ id: null, key, mediaId: null, stagedImageKey: key, position: index + 1, isActive: true, description: null })),
    variants: [{ ...simple().variants[0], id: latest.variants[0].id, onHand: latest.variants[0].onHand, mediaKey: secondKey }],
  })
  failPublicWriteAt = publicWriteCalls + 2
  const interrupted = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product: replacement } })
  assert.equal(interrupted.status, 500)
  assert.equal((await pool.query('SELECT status FROM products WHERE id=$1', [existing.id])).rows[0].status, 'active')
  const partial = await request('GET', `/api/v1/storefront/products/${latest.slug}`)
  assert.equal(partial.status, 200)
  const partialMedia = (await partial.json()).product.media
  assert.ok(partialMedia.some((image) => image.url === originalUrl), 'the prior public image remains available during recovery')
  assert.equal(partialMedia.length, 2, 'the first published replacement and prior image remain visible; the pending URL is withheld')
  for (const image of partialMedia) assert.equal((await fetch(`${baseUrl}${image.url}`)).status, 200)
  const pendingStorageKey = (await pool.query("SELECT storage_key FROM product_save_storage_attempts WHERE operation_key=$1 AND purpose='public_promotion' AND state='writing'", [operationKey])).rows[0].storage_key
  assert.equal((await fetch(`${baseUrl}/media/${pendingStorageKey}`)).status, 404)

  const retried = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product: replacement } })
  assert.equal(retried.status, 200)
  assert.equal((await pool.query('SELECT status FROM products WHERE id=$1', [existing.id])).rows[0].status, 'active')
  const afterRetry = (await request('GET', `/api/v1/storefront/products/${latest.slug}`).then((response) => response.json())).product
  assert.equal(afterRetry.media.length, 2)
  assert.ok(afterRetry.media.every((image) => image.url !== originalUrl), 'the replaced image leaves the public gallery after both replacements publish')
  for (const image of afterRetry.media) assert.equal((await fetch(`${baseUrl}${image.url}`)).status, 200)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM products WHERE id=$1', [existing.id])).rows[0].count, 1)
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1 AND purpose='public_promotion'", [operationKey])).rows[0].count, 0)
})

test('publication confirmation lost after the object is written is verified idempotently without a duplicate', async () => {
  const operationKey = randomUUID(); const imageKey = randomUUID()
  await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {} })
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#88724e' } }).png().toBuffer()
  assert.equal((await stagedUpload(operationKey, imageKey, bytes)).status, 200)
  const product = simple({
    name: 'Lost publication confirmation', productSku: 'LOST-CONFIRM', basePriceCents: 2500,
    media: [{ id: null, key: imageKey, mediaId: null, stagedImageKey: imageKey, position: 1, isActive: true, description: null }],
  })
  failPublicWriteAfterAt = publicWriteCalls + 1
  const committed = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })
  assert.equal(committed.status, 200, 'the exact object is read back and verified after the write confirmation is lost')
  const saved = (await committed.json()).product
  assert.equal((await fetch(`${baseUrl}${saved.media[0].src}`)).status, 200)
  assert.equal((await pool.query("SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1 AND purpose='public_promotion'", [operationKey])).rows[0].count, 0)
  const writes = publicWriteCalls
  assert.equal((await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })).status, 200)
  assert.equal(publicWriteCalls, writes, 'replaying the completed commit does not write a duplicate object')
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_media WHERE product_id=$1', [saved.id])).rows[0].count, 1)
})

test('scheduled cleanup retries an interrupted committed publication before deleting quarantine data', async () => {
  const operationKey = randomUUID(); const imageKey = randomUUID()
  await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {} })
  const bytes = await sharp({ create: { width: 4, height: 3, channels: 3, background: '#a8784a' } }).png().toBuffer()
  await stagedUpload(operationKey, imageKey, bytes)
  const product = simple({
    name: 'Cleanup publication retry', productSku: 'CLEAN-PUB', basePriceCents: 2500,
    media: [{ id: null, key: imageKey, mediaId: null, stagedImageKey: imageKey, position: 1, isActive: true, description: null }],
  })
  failPublicWriteAt = publicWriteCalls + 1
  assert.equal((await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product } })).status, 500)
  const stored = (await pool.query('SELECT media.storage_key FROM media_files media JOIN product_media association ON association.media_file_id=media.id JOIN product_save_stage_media stage ON stage.media_file_id=media.id WHERE stage.operation_key=$1', [operationKey])).rows[0]
  await pool.query("UPDATE product_save_storage_attempts SET lease_until=now()-interval '16 minutes' WHERE operation_key=$1 AND purpose='public_promotion'", [operationKey])
  const summary = await productSaveService.cleanup()
  assert.equal(summary.promotionsCompleted, 1)
  assert.equal((await fetch(`${baseUrl}/media/${stored.storage_key}`)).status, 200)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1', [operationKey])).rows[0].count, 0)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_stage_media WHERE operation_key=$1', [operationKey])).rows[0].count, 0)
})

test('staged Product operations enforce ownership and clean discarded private uploads', async () => {
  const forgedJob = await fetch(`${baseUrl}/api/v1/internal/maintenance/staged-media-cleanup`, {
    method: 'POST', headers: { Origin: config.appOrigin, 'X-SF-Internal-Job': 'staged-media-cleanup-v1' },
  })
  assert.equal(forgedJob.status, 404, 'the cleanup endpoint is unavailable outside staging and production')
  const operationKey = randomUUID(); const imageKey = randomUUID()
  assert.equal((await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {}, authenticated: false })).status, 401)
  assert.equal((await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {} })).status, 200)
  const other = (await pool.query("INSERT INTO admins (username,email,name,password_hash) VALUES ('other_product_admin','other-products@example.com','Other Admin','unused') RETURNING id")).rows[0].id
  const otherToken = createSessionToken()
  await pool.query('INSERT INTO admin_sessions (admin_id,token_hash,last_seen_at,expires_at) VALUES ($1,$2,now(),now()+interval \'1 day\')', [other, hashSessionToken(otherToken)])
  const otherCookie = `sf_admin=${otherToken}`
  assert.equal((await request('GET', `/api/v1/admin/product-save-operations/${operationKey}`, { session: otherCookie })).status, 404)

  const bytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: '#986a42' } }).png().toBuffer()
  assert.equal((await stagedUpload(operationKey, imageKey, bytes)).status, 200)
  assert.equal((await request('DELETE', `/api/v1/admin/product-save-operations/${operationKey}/media/${imageKey}`, { session: otherCookie })).status, 404)
  assert.equal((await request('DELETE', `/api/v1/admin/product-save-operations/${operationKey}/media/${imageKey}`)).status, 200)
  const cleanup = await pool.query("UPDATE product_save_operations SET expires_at=now()-interval '1 second' WHERE operation_key=$1", [operationKey])
  assert.equal(cleanup.rowCount, 1)
  const summary = await pool.query('SELECT state FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2', [operationKey, imageKey])
  assert.equal(summary.rows[0].state, 'cleanup_pending')
  failStagingDelete = true
  const failedCleanup = await productSaveService.cleanup()
  assert.equal(failedCleanup.failures, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1', [operationKey])).rows[0].count, 1, 'failed cleanup keeps its durable retry record')
  failStagingDelete = false
  await pool.query("UPDATE product_save_storage_attempts SET cleanup_lease_until=now()-interval '1 second' WHERE operation_key=$1", [operationKey])
  const result = await productSaveService.cleanup()
  assert.equal(result.objectsDeleted, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_storage_attempts WHERE operation_key=$1', [operationKey])).rows[0].count, 0)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_save_stage_media WHERE operation_key=$1', [operationKey])).rows[0].count, 0)
})

test('cleanup fencing leaves a genuinely active staged upload alone', async () => {
  const operationKey = randomUUID(); const imageKey = randomUUID()
  assert.equal((await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: {} })).status, 200)
  const bytes = await sharp({ create: { width: 3, height: 3, channels: 3, background: '#624987' } }).png().toBuffer()
  let started
  const startedWriting = new Promise((resolve) => { started = resolve })
  stagingWriteStartedResolve = started
  pauseStagingWrite = true
  try {
    const upload = stagedUpload(operationKey, imageKey, bytes)
    await startedWriting
    await pool.query("UPDATE product_save_storage_attempts SET lease_until=now()-interval '20 minutes' WHERE operation_key=$1", [operationKey])
    const cleanup = await productSaveService.cleanup()
    assert.equal(cleanup.claims, 0, 'an in-flight storage request is fenced from concurrent cleanup')
    resumeStagingWrite?.()
    const response = await upload
    assert.equal(response.status, 200)
    assert.equal((await pool.query('SELECT state FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2', [operationKey, imageKey])).rows[0].state, 'staged')
  } finally {
    resumeStagingWrite?.()
    pauseStagingWrite = false
    stagingWriteStartedResolve = undefined
    resumeStagingWrite = undefined
  }
})

test('staged edit saves reject stale product revisions and require explicit rebase', async () => {
  const existing = await createDraft()
  assert.ok(existing.revision)
  const operationKey = randomUUID()
  const opened = await request('PUT', `/api/v1/admin/product-save-operations/${operationKey}`, { body: { productId: existing.id, expectedRevision: existing.revision } })
  assert.equal(opened.status, 200)
  assert.equal((await opened.json()).operation.expectedRevision, existing.revision)

  const current = await save(existing.id, simple({ name: 'Edited elsewhere' }))
  assert.equal(current.status, 200)
  const latest = (await current.json()).product
  assert.notEqual(latest.revision, existing.revision, 'the exact updated_at revision changes on aggregate save')

  const stale = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product: simple({ name: 'Stale draft' }) } })
  assert.equal(stale.status, 409)
  assert.equal((await stale.json()).error.code, 'product_changed')
  assert.equal((await pool.query('SELECT name FROM products WHERE id=$1', [existing.id])).rows[0].name, 'Edited elsewhere')

  const rebased = await request('PATCH', `/api/v1/admin/product-save-operations/${operationKey}/rebase`, { body: { expectedRevision: latest.revision } })
  assert.equal(rebased.status, 200)
  const completed = await request('POST', `/api/v1/admin/product-save-operations/${operationKey}/commit`, { body: { product: simple({ name: 'Reviewed update' }) } })
  assert.equal(completed.status, 200)
  assert.equal((await completed.json()).product.name, 'Reviewed update')
})

test('create and full update require both valid association fields and reject malformed or nonexistent references atomically', async () => {
  const product = await createDraft()
  for (const key of ['brandId', 'categoryId']) {
    for (const value of [undefined, null, '', ' ', 'invalid', 0, -1, false, [], {}, '9223372036854775808', '999999']) {
      const body = simple({ [key]: value })
      for (const [method, route] of [['POST', '/api/v1/admin/products'], ['PUT', `/api/v1/admin/products/${product.id}`]]) {
        const response = await request(method, route, { body })
        assert.equal(response.status, 422, `${method} ${key} ${JSON.stringify(value)}`)
        const error = (await response.json()).error
        assert.equal(error.code, 'validation_error')
        assert.ok(error.fields[key], `${key} gets its own message`)
      }
    }
  }
  assert.equal((await request('POST', '/api/v1/admin/products')).status, 422, 'the old bodyless draft endpoint is retired')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM products')).rows[0].n, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM product_variants')).rows[0].n, 1)
  assert.equal((await pool.query('SELECT name FROM products WHERE id=$1', [product.id])).rows[0].name, null)
})

test('create persists the complete valid draft once; full edit can change both associations', async () => {
  const response = await request('POST', '/api/v1/admin/products', { body: simple({ name: 'Created with associations', productSku: 'NEW-1', basePriceCents: 2500 }) })
  assert.equal(response.status, 201)
  const created = (await response.json()).product
  assert.equal(created.name, 'Created with associations')
  assert.equal(created.brand.id, references.brandId)
  assert.equal(created.category.id, references.categoryId)
  const brandId = String((await pool.query("INSERT INTO brands(name,slug,position) VALUES('Other Brand','other-brand',2) RETURNING id")).rows[0].id)
  const categoryId = String((await pool.query("INSERT INTO categories(name,slug,position) VALUES('Other Category','other-category',2) RETURNING id")).rows[0].id)
  const edited = await save(created.id, simple({ name: 'Edited', brandId, categoryId }))
  assert.equal(edited.status, 200)
  const product = (await edited.json()).product
  assert.deepEqual([product.brand.id, product.category.id], [brandId, categoryId])
  const failed = await request('POST', '/api/v1/admin/products', { body: simple({ variants: [{ ...simple().variants[0], id: '999999' }] }) })
  assert.equal(failed.status, 422, 'a failing aggregate leaves no partially created product')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM products')).rows[0].n, 1)
})

test('legacy null associations stay readable; inventory and archiving work while a full save requires repair', async () => {
  const id = String((await pool.query("INSERT INTO products(status) VALUES('draft') RETURNING id")).rows[0].id)
  const variantId = String((await pool.query("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',3,true) RETURNING id", [id])).rows[0].id)
  const legacy = (await (await request('GET', `/api/v1/admin/products/${id}`)).json()).product
  assert.equal(legacy.brand, null)
  assert.equal(legacy.category, null)
  assert.equal((await request('PATCH', `/api/v1/admin/inventory/${variantId}/threshold`, { body: { threshold: 2 } })).status, 200)
  assert.equal((await request('PATCH', `/api/v1/admin/products/${id}/status`, { body: { status: 'archived' } })).status, 200)
  assert.equal((await save(id, simple({ brandId: null, categoryId: null }))).status, 422)
  assert.equal((await save(id, simple())).status, 200, 'explicit selections repair the legacy record on normal save')
})

test('referenced brands and categories cannot be deleted or orphan a product, including archived references', async () => {
  const product = await createDraft()
  await pool.query('UPDATE brands SET is_active=false WHERE id=$1', [references.brandId])
  await pool.query('UPDATE categories SET is_active=false WHERE id=$1', [references.categoryId])
  assert.equal((await save(product.id, simple())).status, 200, 'existing archived references remain valid')
  for (const [table, key] of [['brands', 'brandId'], ['categories', 'categoryId']]) {
    assert.equal((await request('DELETE', `/api/v1/admin/${table}/${references[key]}`)).status, 409)
    await assert.rejects(pool.query(`DELETE FROM ${table} WHERE id=$1`, [references[key]]), (error) => ['23503', '23001'].includes(error.code))
  }
  const saved = (await (await request('GET', `/api/v1/admin/products/${product.id}`)).json()).product
  assert.equal(saved.brand.id, references.brandId)
  assert.equal(saved.category.id, references.categoryId)
})

test('malformed Draft values and mass assignment fail atomically', async () => {
  const product = await createDraft()
  for (const body of [simple({ basePriceCents: -1 }), simple({ productSku: 'bad sku' }), { ...simple(), status: 'active' }, { ...simple(), reserved: 9 }, { ...simple(), randomField: true }]) {
    assert.equal((await save(product.id, body)).status, 422)
  }
  assert.equal((await request('GET', `/api/v1/admin/products/${product.id}`)).status, 200)
  assert.equal((await pool.query('SELECT name,sku,base_price_cents FROM products WHERE id=$1', [product.id])).rows[0].sku, null)
})

test('simple Product activation requires exact readiness and Active may later reach zero stock', async () => {
  const product = await createDraft()
  const rejected = await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body: { status: 'active' } })
  assert.equal(rejected.status, 409); assert.equal((await rejected.json()).error.code, 'product_not_ready')
  const file = await upload()
  const payload = simple({ name: 'Simple', productSku: 'SIMPLE-1', basePriceCents: 5000, media: [{ id: null, key: 'm1', mediaId: file.id, position: 1, isActive: true, description: null }], variants: [{ id: product.variants[0].id, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 2, threshold: 2, mediaKey: null, isActive: true }] })
  assert.equal((await save(product.id, payload)).status, 200)
  assert.equal((await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body: { status: 'active' } })).status, 200)
  const active = (await request('GET', `/api/v1/admin/products/${product.id}`).then((response) => response.json())).product
  assert.equal((await save(product.id, { ...payload, media: active.media.map((item) => ({ id: item.id, key: item.key, mediaId: item.mediaId, position: item.position, isActive: item.isActive, description: item.description || null })), variants: [{ ...payload.variants[0], id: active.variants[0].id, onHand: 0 }] })).status, 200)
  assert.equal((await request('GET', `/api/v1/admin/products/${product.id}`).then((response) => response.json())).product.status, 'active')
})

test('Option Product persists only manually selected combinations and keeps per-Variant pricing', async () => {
  const product = await createDraft(); const file = await upload()
  const options = [{ id: null, key: 'color', name: 'Color', position: 1, isActive: true, values: [{ id: null, key: 'black', label: 'Black', position: 1, isActive: true, priceAdjustmentCents: 500, mediaKey: 'm1' }, { id: null, key: 'white', label: 'White', position: 2, isActive: true, priceAdjustmentCents: 0 }] }]
  const media = [{ id: null, key: 'm1', mediaId: file.id, position: 1, isActive: true, description: 'Product' }]
  const variant = (key, sku, stock) => ({ id: null, key, valueKeys: [key], sku, priceOverrideCents: key === 'black' ? 6000 : null, salePriceOverrideCents: key === 'black' ? 5500 : null, onHand: stock, threshold: null, mediaKey: 'm1', isActive: true })
  const saved = await save(product.id, simple({ name: 'Options', productSku: 'MASTER-1', basePriceCents: 5000, media, options, variants: [variant('black','OPT-B',4)] }))
  assert.equal(saved.status, 200)
  const dto = (await saved.json()).product
  assert.equal(dto.variants.filter(({ isActive }) => isActive).length, 1)
  assert.equal(dto.variants.find(({ sku }) => sku === 'OPT-B').priceOverrideCents, 6000)
  assert.equal(dto.options[0].values.find(({ label }) => label === 'Black').media.key, dto.media[0].key)
  assert.ok(dto.variants.some(({ key, isActive }) => key === 'default' && !isActive))
  assert.equal((await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body: { status: 'active' } })).status, 200)
  const duplicateRow = { id:null,key:'duplicate',valueKeys:[dto.options[0].values[0].key],sku:'OPT-C',priceOverrideCents:null,salePriceOverrideCents:null,onHand:1,threshold:null,mediaKey:dto.media[0].key,isActive:true }
  const duplicate = await save(product.id, simple({ name: 'Options', productSku: 'MASTER-1', basePriceCents: 5000, media: dto.media.map((item) => ({ id:item.id,key:item.key,mediaId:item.mediaId,position:item.position,isActive:item.isActive,description:null })), options: dto.options.map((option) => ({ id:option.id,key:option.key,name:option.name,position:option.position,isActive:option.isActive,values:option.values.map((value) => ({ id:value.id,key:value.key,label:value.label,position:value.position,isActive:value.isActive,priceAdjustmentCents:value.priceAdjustmentCents,mediaKey:value.media?.key ?? null })) })), variants: [dto.variants.find(({ isActive }) => isActive), { ...duplicateRow, valueKeys:[dto.options[0].values.find(({ label }) => label === 'Black').key] }].map((item) => ({ id:item.id,key:item.key,valueKeys:item.valueIds?.map((id) => `value:${id}`) ?? item.valueKeys,sku:item.sku,priceOverrideCents:item.priceOverrideCents,salePriceOverrideCents:item.salePriceOverrideCents,onHand:item.onHand,expectedOnHand:item.onHand,mediaKey:item.media?.key ?? item.mediaKey,isActive:true })) }))
  assert.equal(duplicate.status, 422)
})

test('a Variant with order history cannot be reassigned to a different option combination', async () => {
  const product = await createDraft(); const file = await upload()
  const saved = await save(product.id, simple({ name:'Shoe',basePriceCents:5000,
    media:[{ id:null,key:'photo',mediaId:file.id,position:1,isActive:true,description:null }],
    options:[{ id:null,key:'color',name:'Color',position:1,isActive:true,values:[
      { id:null,key:'red',label:'Red',position:1,isActive:true,priceAdjustmentCents:0 },
      { id:null,key:'black',label:'Black',position:2,isActive:true,priceAdjustmentCents:0 },
    ] }],
    variants:[{ id:null,key:'red',valueKeys:['red'],sku:'ORDER-RED',priceOverrideCents:null,salePriceOverrideCents:null,onHand:4,threshold:null,mediaKey:'photo',isActive:true }],
  }))
  assert.equal(saved.status, 200)
  const current = (await saved.json()).product
  const variant = current.variants.find(({ isActive }) => isActive)
  await addOrderItem(current, variant)
  const attempt = await save(product.id, simple({ name:'Shoe',basePriceCents:5000,
    media:current.media.map((item) => ({ id:item.id,key:item.key,mediaId:item.mediaId,position:item.position,isActive:item.isActive,description:null })),
    options:current.options.map((option) => ({ id:option.id,key:option.key,name:option.name,position:option.position,isActive:option.isActive,values:option.values.map((value) => ({ id:value.id,key:value.key,label:value.label,position:value.position,isActive:value.isActive,priceAdjustmentCents:value.priceAdjustmentCents })) })),
    variants:[{ id:variant.id,key:variant.key,valueKeys:[`value:${current.options[0].values.find(({ label }) => label === 'Black').id}`],sku:variant.sku,priceOverrideCents:null,salePriceOverrideCents:null,onHand:variant.onHand,expectedOnHand:variant.onHand,threshold:null,mediaKey:variant.media.key,isActive:true }],
  }))
  assert.equal(attempt.status, 409)
  assert.equal((await attempt.json()).error.code, 'variant_referenced')
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM variant_option_values WHERE variant_id=$1 AND option_value_id=$2', [variant.id, current.options[0].values.find(({ label }) => label === 'Red').id])).rows[0].count, 1)
})

test('a simple Product needs its own SKU; a configurable one has none and sells under required Variant SKUs', async () => {
  const product = await createDraft(); const file = await upload()
  const status = (value) => request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body: { status: value } })
  const registry = async (key) => (await pool.query('SELECT count(*)::int AS count FROM sku_registry WHERE sku_key=$1', [key])).rows[0].count
  const put = async (body, expected = 200) => { const response = await save(product.id, simple({ name: 'Shoe', basePriceCents: 5000, ...body })); const json = await response.json(); assert.equal(response.status, expected, JSON.stringify(json)); return json }
  // What the editor sends back for a saved Product: its media, options and variants by id.
  const media = (dto) => dto.media.map((m) => ({ id: m.id, key: m.key, mediaId: m.mediaId, position: m.position, isActive: m.isActive, description: null }))
  const options = (dto) => dto.options.map((o) => ({ id: o.id, key: o.key, name: o.name, position: o.position, isActive: o.isActive, values: o.values.map((v) => ({ id: v.id, key: v.key, label: v.label, position: v.position, isActive: v.isActive, priceAdjustmentCents: v.priceAdjustmentCents })) }))
  const variant = (v, changes = {}) => ({ id: v.id, key: v.key, valueKeys: v.valueIds.map((x) => `value:${x}`), sku: v.sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand: v.onHand, expectedOnHand: v.onHand, mediaKey: v.media?.key ?? null, isActive: v.isActive, ...changes })
  const size = [{ id: null, key: 'size', name: 'Size', position: 1, isActive: true, values: [{ id: null, key: '38', label: '38', position: 1, isActive: true, priceAdjustmentCents: 0 }] }]

  // Simple: the Product SKU is required to activate, and unique.
  let dto = (await put({ media: [{ id: null, key: 'm1', mediaId: file.id, position: 1, isActive: true, description: null }], variants: [{ ...simple().variants[0], id: product.variants[0].id, onHand: 3 }] })).product
  const missing = await status('active')
  assert.equal(missing.status, 409); assert.equal((await missing.json()).error.fields.productSku, 'Add a Product SKU.')
  dto = (await put({ productSku: 'SHOE-1', media: media(dto), variants: dto.variants.map((v) => variant(v)) })).product
  const other = await createDraft()
  const duplicate = await save(other.id, simple({ productSku: 'shoe-1' }))
  assert.deepEqual([duplicate.status, (await duplicate.json()).error.fields], [409, { productSku: SKU_TAKEN }])

  // Simple → configurable: the Product SKU (even if still sent) is dropped and leaves the SKU namespace.
  const cover = dto.media[0].key
  dto = (await put({ productSku: 'SHOE-1', media: media(dto), options: size, variants: [{ id: null, key: '38', valueKeys: ['38'], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 2, threshold: null, mediaKey: cover, isActive: true }] })).product
  assert.equal(dto.productSku, '')
  assert.equal(await registry('shoe-1'), 0)
  const unready = await status('active') // a Draft may lack a Variant SKU; activation may not
  assert.equal(unready.status, 409); assert.equal((await unready.json()).error.fields.variants, 'Add a Variant SKU to every active Variant.')
  dto = (await put({ media: media(dto), options: options(dto), variants: dto.variants.map((v) => variant(v, v.key === 'default' ? {} : { sku: 'SHOE-38' })) })).product
  assert.equal((await status('active')).status, 200)
  assert.equal((await save(other.id, simple({ productSku: 'SHOE-1' }))).status, 200) // the old Product SKU is free again
  const variantDuplicate = await save((await createDraft()).id, simple({ basePriceCents: 5000, media: [{ id: null, key: 'm1', mediaId: (await upload()).id, position: 1, isActive: true, description: null }], options: size, variants: [{ id: null, key: '38', valueKeys: ['38'], sku: 'shoe-38', priceOverrideCents: null, salePriceOverrideCents: null, onHand: 1, threshold: null, mediaKey: 'm1', isActive: true }] }))
  assert.deepEqual([variantDuplicate.status, (await variantDuplicate.json()).error.fields], [409, { 'variants.0.sku': SKU_TAKEN }])

  // Configurable → simple while Active: the Product SKU is required again, then saves.
  dto = (await (await request('GET', `/api/v1/admin/products/${product.id}`)).json()).product
  const back = (productSku) => ({ productSku, media: media(dto), options: [], variants: dto.variants.filter((v) => v.key === 'default').map((v) => variant(v, { isActive: true })) })
  const refused = await put(back(null), 422); assert.equal(refused.error.fields.productSku, 'Add a Product SKU.', JSON.stringify(refused))
  assert.equal((await put(back('SHOE-2'))).product.productSku, 'SHOE-2')
  assert.equal(await registry('shoe-2'), 1)
})

test('SKU registry is one case-insensitive Product and Variant namespace with rollback', async () => {
  const first = await createDraft(); const second = await createDraft()
  assert.equal((await save(first.id, simple({ productSku: 'Shared-1' }))).status, 200)
  const collision = await save(second.id, simple({ productSku: 'shared-1', description: 'must roll back' }))
  assert.equal(collision.status, 409)
  assert.deepEqual((await collision.json()).error, { code: 'sku_taken', message: SKU_TAKEN, fields: { productSku: SKU_TAKEN } })
  assert.equal((await pool.query('SELECT description FROM products WHERE id=$1', [second.id])).rows[0].description, null)
  const simultaneous = await Promise.all([save(second.id, simple({ productSku: 'RACE-1' })), (async () => { const third = await createDraft(); return save(third.id, simple({ productSku: 'race-1' })) })()])
  assert.deepEqual(simultaneous.map(({ status }) => status).sort(), [200,409])
  const lost = simultaneous.find(({ status }) => status === 409)
  assert.deepEqual((await lost.json()).error.fields, { productSku: SKU_TAKEN })
})

test('Product Media is persistent, ordered, bounded, and arbitrary references fail safely', async () => {
  const product = await createDraft(); const files = []
  for (let index=0; index<9; index+=1) files.push(await upload())
  const items = files.map((file,index) => ({ id:null,key:`m${index}`,mediaId:file.id,position:index+1,isActive:true,description:null }))
  assert.equal((await save(product.id, simple({ media: items }))).status, 422)
  assert.equal((await save(product.id, simple({ media: items.slice(0,8) }))).status, 200)
  const dto = (await request('GET', `/api/v1/admin/products/${product.id}`).then((response) => response.json())).product
  assert.equal(dto.media.length, 8); assert.equal(dto.media[0].mediaId, files[0].id)
  assert.equal((await save(product.id, { ...simple(), media: [{ id:null,key:'bad',mediaId:'999999',position:1,isActive:true,description:null }] })).status, 422)
})

test('deleting a Product keeps an image still referenced by Homepage Pictures', async () => {
  const product = await createDraft(); const file = await upload()
  assert.equal((await save(product.id, simple({ media: [{ id: null, key: 'shared', mediaId: file.id, position: 1, isActive: true, description: 'Shared' }] }))).status, 200)
  await pool.query('INSERT INTO homepage_pictures (media_file_id,position,alt_text) VALUES ($1,1,$2)', [file.id, 'Homepage image'])
  assert.equal((await request('DELETE', `/api/v1/admin/products/${product.id}`)).status, 204)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files WHERE id=$1', [file.id])).rows[0].count, 1)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM homepage_pictures WHERE media_file_id=$1', [file.id])).rows[0].count, 1)
})

test('reserved and available are derived and below-reserved acknowledgement is narrow', async () => {
  const product = await createDraft()
  let saved = await save(product.id, simple({ productSku: 'STOCK-1', variants: [{ ...simple().variants[0], id: product.variants[0].id, onHand: 5, threshold: 2 }] }))
  assert.equal(saved.status, 200)
  let dto = (await saved.json()).product
  await addOrderItem(dto, dto.variants[0], { quantity: 3 })
  dto = (await request('GET', `/api/v1/admin/products/${product.id}`).then((response) => response.json())).product
  assert.deepEqual({ reserved: dto.variants[0].reserved, available: dto.variants[0].available }, { reserved: 3, available: 2 })
  const payload = simple({ productSku: 'STOCK-1', variants: [{ ...simple().variants[0], id: dto.variants[0].id, onHand: 2, threshold: 2 }] })
  const blocked = await save(product.id, payload)
  assert.equal(blocked.status, 409); assert.equal((await blocked.json()).error.code, 'stock_below_reserved')
  assert.equal((await save(product.id, { ...payload, acknowledgeStockBelowReserved: true })).status, 200)
  const after = (await request('GET', `/api/v1/admin/products/${product.id}`).then((response) => response.json())).product.variants[0]
  assert.equal(after.onHand, 2); assert.equal(after.reserved, 3); assert.equal(after.available, 0); assert.equal(after.stockState, 'out_of_stock')
  assert.equal((await save(product.id, { ...payload, productSku: 'bad sku', acknowledgeStockBelowReserved: true })).status, 422)
})

test('a Product in an Order of any status is archive-only (D26): delete is refused and the order line keeps its live links', async () => {
  const statuses = ['pending_confirmation','confirmed','out_for_delivery','cancelled','delivery_failed']
  const snapshot = 'SELECT order_id,line_number,product_id,variant_id,product_name,sku,options,quantity,unit_price_cents,sale_price_cents,line_total_cents,image_file_id,image_url,image_alt FROM order_items WHERE order_id=$1'
  for (const [index, status] of statuses.entries()) {
    const product = await createDraft()
    const orderId = await addOrderItem(product, product.variants[0], { status, sequence: index + 1, quantity: 2 })
    const before = (await pool.query(snapshot, [orderId])).rows
    const refused = await request('DELETE', `/api/v1/admin/products/${product.id}`)
    assert.equal(refused.status, 409, status)
    assert.equal((await refused.json()).error.code, 'product_ordered')
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM products WHERE id=$1', [product.id])).rows[0].count, 1)
    assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_variants WHERE id=$1', [product.variants[0].id])).rows[0].count, 1)
    assert.deepEqual((await pool.query(snapshot, [orderId])).rows, before)
    assert.equal(before[0].line_total_cents, 1600)
    assert.equal((await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body: { status: 'archived' } })).status, 200, 'archive is the way out')
    assert.deepEqual((await pool.query('SELECT status FROM orders WHERE id=$1', [orderId])).rows, [{ status }])
  }
})

// Stock history is not a hard-delete blocker (only order history is): it leaves with the Product's Variants.
const count = async (sql, params) => (await pool.query(sql, params)).rows[0].count
const movementsOf = (variantIds) => count('SELECT count(*)::int AS count FROM stock_movements WHERE variant_id = ANY($1::bigint[])', [variantIds])
const rows = (table, column, id) => count(`SELECT count(*)::int AS count FROM ${table} WHERE ${column} = $1`, [id])

/** A simple Product whose stock was entered in the editor (one stock_movements row). */
async function stocked(sku) {
  const product = await createDraft(); const file = await upload()
  const media = [{ id: null, key: 'm1', mediaId: file.id, position: 1, isActive: true, description: null }]
  const variants = [{ ...simple().variants[0], id: product.variants[0].id, onHand: 3 }]
  assert.equal((await save(product.id, simple({ name: sku, productSku: sku, basePriceCents: 5000, media, variants }))).status, 200)
  return { product, file, variantIds: [product.variants[0].id] }
}

test('a never-ordered Product with stock history hard-deletes in every lifecycle state, cleaning its unreferenced Media and preserving other Products', async () => {
  const other = await stocked('KEEP-1')
  for (const status of ['draft', 'active', 'archived']) {
    const sku = `DEL-${status.toUpperCase()}`
    const { product, file, variantIds } = await stocked(sku)
    if (status !== 'draft') assert.equal((await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body: { status } })).status, 200)
    assert.equal(await movementsOf(variantIds), 1)
    assert.equal(await rows('sku_registry', 'product_id', product.id), 1)
    assert.equal((await request('DELETE', `/api/v1/admin/products/${product.id}`)).status, 204, status)
    assert.equal(await rows('products', 'id', product.id), 0)
    assert.equal(await rows('product_variants', 'product_id', product.id), 0)
    assert.equal(await movementsOf(variantIds), 0)
    assert.equal(await rows('sku_registry', 'sku_key', sku.toLowerCase()), 0)
    assert.equal(await rows('product_media', 'product_id', product.id), 0)
    assert.equal(await rows('media_files', 'id', file.id), 0)
    assert.equal(existsSync(path.join(mediaDir, path.basename(file.url))), false)
    assert.equal((await request('GET', `/api/v1/admin/products/${product.id}`)).status, 404)
  }
  assert.equal(await movementsOf(other.variantIds), 1)
  assert.equal(await rows('products', 'id', other.product.id), 1)
  assert.equal(await rows('product_media', 'product_id', other.product.id), 1)
  assert.equal(await rows('sku_registry', 'sku_key', 'keep-1'), 1)
})

test('an option Product with several Variants and stock history deletes as one aggregate', async () => {
  const product = await createDraft(); const file = await upload()
  const media = [{ id: null, key: 'm1', mediaId: file.id, position: 1, isActive: true, description: 'Product' }]
  const options = [{ id: null, key: 'color', name: 'Color', position: 1, isActive: true, values: [{ id: null, key: 'black', label: 'Black', position: 1, isActive: true, priceAdjustmentCents: 0 }, { id: null, key: 'white', label: 'White', position: 2, isActive: true, priceAdjustmentCents: 0 }] }]
  const variant = (key, sku, onHand) => ({ id: null, key, valueKeys: [key], sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand, threshold: null, mediaKey: 'm1', isActive: true })
  const saved = await save(product.id, simple({ name: 'Multi', productSku: 'MULTI-1', basePriceCents: 5000, media, options, variants: [variant('black', 'MULTI-B', 4), variant('white', 'MULTI-W', 2)] }))
  assert.equal(saved.status, 200)
  const variantIds = (await saved.json()).product.variants.map(({ id }) => id)
  assert.equal(variantIds.length, 3) // Black, White and the now-inactive default Variant
  for (const id of variantIds) await pool.query("INSERT INTO stock_movements (variant_id,quantity_change,stock_after,reason,source,admin_id) VALUES ($1,1,5,'received','inventory',$2)", [id, adminId])
  assert.equal(await count('SELECT count(DISTINCT variant_id)::int AS count FROM stock_movements WHERE variant_id = ANY($1::bigint[])', [variantIds]), 3)
  // A configurable Product stores no Product SKU: only its Variants' are registered.
  assert.equal(await count('SELECT count(*)::int AS count FROM sku_registry WHERE sku_key = ANY($1::text[])', [['multi-1', 'multi-b', 'multi-w']]), 2)
  assert.equal((await request('DELETE', `/api/v1/admin/products/${product.id}`)).status, 204)
  assert.equal(await movementsOf(variantIds), 0)
  assert.equal(await count('SELECT count(*)::int AS count FROM product_variants WHERE id = ANY($1::bigint[])', [variantIds]), 0)
  assert.equal(await count('SELECT count(*)::int AS count FROM sku_registry WHERE sku_key = ANY($1::text[])', [['multi-1', 'multi-b', 'multi-w']]), 0)
  assert.equal(await rows('product_options', 'product_id', product.id), 0)
  assert.equal(await rows('variant_option_values', 'product_id', product.id), 0)
  assert.equal(await rows('media_files', 'id', file.id), 0)
})

test('an ordered Product cannot be deleted (D26): its catalogue, stock history and Media stay, and Orders read the snapshot', async () => {
  const product = await createDraft(); const ordered = await upload(); const unused = await upload()
  const media = [ordered, unused].map((file, index) => ({ id: null, key: `m${index}`, mediaId: file.id, position: index + 1, isActive: true, description: null }))
  const variants = [{ ...simple().variants[0], id: product.variants[0].id, onHand: 3 }]
  assert.equal((await save(product.id, simple({ name: 'Ordered', productSku: 'ORDERED-1', basePriceCents: 5000, media, variants }))).status, 200)
  const orderId = await addOrderItem(product, product.variants[0], { status: 'out_for_delivery', image: ordered })
  await pool.query("INSERT INTO stock_movements (variant_id,quantity_change,stock_after,reason,source,order_id,admin_id) VALUES ($1,-1,2,'order_dispatch','order',$2,$3)", [product.variants[0].id, orderId, adminId])
  assert.equal(await movementsOf([product.variants[0].id]), 2)

  const refused = await request('DELETE', `/api/v1/admin/products/${product.id}`)
  assert.equal(refused.status, 409)
  assert.equal((await refused.json()).error.code, 'product_ordered')
  assert.equal(await rows('products', 'id', product.id), 1)
  assert.equal(await movementsOf([product.variants[0].id]), 2, 'stock history kept')
  assert.equal(await rows('sku_registry', 'sku_key', 'ordered-1'), 1)
  assert.equal(await rows('product_media', 'product_id', product.id), 2)
  for (const file of [ordered, unused]) {
    assert.equal(await rows('media_files', 'id', file.id), 1)
    assert.equal(existsSync(path.join(mediaDir, path.basename(file.url))), true)
  }
  assert.equal((await fetch(`${baseUrl}${ordered.url}`)).status, 200)
  assert.deepEqual((await pool.query('SELECT image_file_id,image_url FROM order_items WHERE order_id=$1', [orderId])).rows, [{ image_file_id: ordered.id, image_url: `https://media.example${ordered.url}` }])
  await assert.rejects(pool.query('DELETE FROM media_files WHERE id=$1', [ordered.id]), (error) => error.code === '23001')

  // The Admin Order and Track Order read the snapshot alone.
  const order = (await request('GET', `/api/v1/admin/orders/${orderId}`).then((response) => response.json())).order
  assert.deepEqual(order.lines.map(({ productId, variantId, name, sku, options, quantity, unitCents, lineCents, image }) => ({ productId, variantId, name, sku, options, quantity, unitCents, lineCents, image })), [
    { productId: String(product.id), variantId: String(product.variants[0].id), name: 'Snapshot', sku: 'ORDER-SKU', options: [{ name: 'Color', value: 'Rose' }], quantity: 1, unitCents: 800, lineCents: 800, image: { src: `https://media.example${ordered.url}`, alt: '' } },
  ])
  const tracked = await request('POST', '/api/v1/storefront/track-order', { authenticated: false, body: { trackingId: 'SF-AAAAAA', phone: '71 234 567' } })
  assert.equal(tracked.status, 200)
  assert.equal((await tracked.json()).order.lines[0].name, 'Snapshot')
})

test('a failure inside the delete transaction rolls back the whole aggregate and leaks no database detail', async () => {
  const { product, variantIds } = await stocked('ROLLBACK-1')
  const raw = Object.assign(new Error('update or delete on table "product_variants" violates RESTRICT setting of foreign key constraint "stock_movements_variant_id_fkey" on table "stock_movements"'), { code: '23001', constraint: 'stock_movements_variant_id_fkey' })
  // The real DELETE (and its cascade) runs, then the transaction fails before COMMIT.
  const failing = {
    query: (...args) => pool.query(...args),
    async connect() {
      const client = await pool.connect()
      return {
        async query(sql, params) {
          const result = await client.query(sql, params)
          if (/^DELETE FROM products/.test(sql)) throw raw
          return result
        },
        release: () => client.release(),
      }
    },
  }
  const app = createApp({ db: failing, config, logger: silent, mediaStorage: storage })
  const listener = await new Promise((resolve, reject) => { const listening = app.listen(0, '127.0.0.1', () => resolve(listening)); listening.once('error', reject) })
  try {
    const response = await fetch(`http://127.0.0.1:${listener.address().port}/api/v1/admin/products/${product.id}`, { method: 'DELETE', headers: { Cookie: cookie, Origin: config.appOrigin } })
    const text = await response.text()
    assert.equal(response.status, 500)
    assert.deepEqual(JSON.parse(text), { error: { code: 'internal_error', message: 'An unexpected error occurred.' } })
    assert.doesNotMatch(text, /stock_movements|product_variants|constraint|violates|restrict|23001|delete/i)
  } finally {
    await new Promise((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())))
  }
  assert.equal(await rows('products', 'id', product.id), 1)
  assert.equal(await rows('product_variants', 'product_id', product.id), 1)
  assert.equal(await movementsOf(variantIds), 1)
  assert.equal(await rows('sku_registry', 'product_id', product.id), 1)
  assert.equal(await rows('product_media', 'product_id', product.id), 1)
})

test('effective prices follow override and adjustment precedence and reject invalid effective sales', async () => {
  const product = await createDraft(); const file = await upload()
  const media = [{ id:null,key:'photo',mediaId:file.id,position:1,isActive:true,description:null }]
  const options = [{ id:null,key:'size',name:'Size',position:1,isActive:true,values:[
    { id:null,key:'small',label:'Small',position:1,isActive:true,priceAdjustmentCents:500 },
    { id:null,key:'large',label:'Large',position:2,isActive:true,priceAdjustmentCents:1000 },
  ] }]
  const make = (key, sku, priceOverrideCents, salePriceOverrideCents) => ({ id:null,key,valueKeys:[key],sku,priceOverrideCents,salePriceOverrideCents,onHand:1,threshold:null,mediaKey:'photo',isActive:true })
  const response = await save(product.id, simple({ productSku:'PRICE-1',basePriceCents:5000,salePriceCents:4800,media,options,variants:[make('small','PRICE-S',null,null),make('large','PRICE-L',6200,4500)] }))
  assert.equal(response.status, 200)
  const variants = (await response.json()).product.variants
  assert.deepEqual({ regular:variants.find(({ sku }) => sku === 'PRICE-S').priceCents, sale:variants.find(({ sku }) => sku === 'PRICE-S').salePriceCents }, { regular:5500, sale:4800 })
  assert.deepEqual({ regular:variants.find(({ sku }) => sku === 'PRICE-L').priceCents, sale:variants.find(({ sku }) => sku === 'PRICE-L').salePriceCents }, { regular:6200, sale:4500 })
  const current = (await request('GET', `/api/v1/admin/products/${product.id}`).then((value) => value.json())).product
  const invalidPayload = simple({ productSku:'PRICE-1',basePriceCents:5000,salePriceCents:4800,
    media:current.media.map((item) => ({ id:item.id,key:item.key,mediaId:item.mediaId,position:item.position,isActive:item.isActive,description:item.description || null })),
    options:current.options.map((option) => ({ ...option, values:option.values.map((value) => ({ ...value })) })),
    variants:current.variants.map((variant) => ({ id:variant.id,key:variant.key,valueKeys:variant.valueIds.map((id) => `value:${id}`),sku:variant.sku,priceOverrideCents:variant.sku === 'PRICE-S' ? 4700 : variant.priceOverrideCents,salePriceOverrideCents:variant.salePriceOverrideCents,onHand:variant.onHand,threshold:variant.threshold,mediaKey:variant.media?.key ?? null,isActive:variant.isActive })),
  })
  assert.equal((await save(product.id, invalidPayload)).status, 422)
})

test('active Options require Values, inactive history rejects unknown identities, and zero-stock options cannot activate', async () => {
  const product = await createDraft(); const file = await upload()
  const media = [{ id:null,key:'m',mediaId:file.id,position:1,isActive:true,description:null }]
  assert.equal((await save(product.id, simple({ options:[{ id:null,key:'empty',name:'Empty',position:1,isActive:true,values:[] }] }))).status, 422)
  assert.equal((await save(product.id, simple({ variants:[{ ...simple().variants[0],isActive:false,valueKeys:['unknown'] }] }))).status, 422)
  const options = [{ id:null,key:'color',name:'Color',position:1,isActive:true,values:[{ id:null,key:'red',label:'Red',position:1,isActive:true,priceAdjustmentCents:0 }] }]
  const variants = [{ id:null,key:'red',valueKeys:['red'],sku:'ZERO-RED',priceOverrideCents:null,salePriceOverrideCents:null,onHand:0,threshold:null,mediaKey:'m',isActive:true }]
  assert.equal((await save(product.id, simple({ name:'Zero',productSku:'ZERO-1',basePriceCents:1000,media,options,variants }))).status, 200)
  assert.equal((await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body:{ status:'active' } })).status, 409)
})

test('lifecycle transitions are explicit and delete/order insertion races preserve referential safety', async () => {
  const product = await createDraft()
  assert.equal((await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body:{ status:'archived' } })).status, 200)
  assert.equal((await request('PATCH', `/api/v1/admin/products/${product.id}/status`, { body:{ status:'draft' } })).status, 200)
  const race = await Promise.allSettled([request('DELETE', `/api/v1/admin/products/${product.id}`), addOrderItem(product, product.variants[0], { sequence:9 })])
  const deleteResponse = race[0].status === 'fulfilled' ? race[0].value : null
  const exists = (await pool.query('SELECT count(*)::int AS count FROM products WHERE id=$1', [product.id])).rows[0].count
  const orderItems = (await pool.query('SELECT count(*)::int AS count FROM order_items WHERE product_id=$1', [product.id])).rows[0].count
  assert.ok((deleteResponse?.status === 204 && exists === 0 && orderItems === 0) || (deleteResponse?.status === 409 && exists === 1 && orderItems === 1))
})

test('display text is stored as plain data while SQL-like filters remain parameterized', async () => {
  const product = await createDraft(); const hostile = `<img src=x onerror=alert(1)>'); DROP TABLE products; --`
  const response = await save(product.id, simple({ name:hostile,description:hostile }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).product.name, hostile)
  assert.equal((await request('GET', `/api/v1/admin/products?search=${encodeURIComponent("%' OR 1=1 --")}`).then((value) => value.json())).pagination.total, 0)
  assert.equal((await pool.query("SELECT to_regclass('public.products') AS table_name")).rows[0].table_name, 'products')
})

test('a late Variant SKU failure rolls back the entire Product aggregate', async () => {
  const owner = await createDraft(); const target = await createDraft(); const file = await upload()
  assert.equal((await save(owner.id, simple({ productSku:'TAKEN-LATE' }))).status, 200)
  const payload = simple({ name:'Must roll back',productSku:'ROLLBACK-1',basePriceCents:1000,
    media:[{ id:null,key:'m',mediaId:file.id,position:1,isActive:true,description:'Rollback' }],
    options:[{ id:null,key:'color',name:'Color',position:1,isActive:true,values:[{ id:null,key:'blue',label:'Blue',position:1,isActive:true,priceAdjustmentCents:0 }] }],
    variants:[{ id:null,key:'blue',valueKeys:['blue'],sku:'taken-late',priceOverrideCents:null,salePriceOverrideCents:null,onHand:7,threshold:2,mediaKey:'m',isActive:true }],
  })
  const response = await save(target.id, payload)
  assert.equal(response.status, 409)
  assert.deepEqual((await response.json()).error.fields, { 'variants.0.sku': SKU_TAKEN }, 'the conflict is named on the exact Variant SKU')
  const aggregate = (await request('GET', `/api/v1/admin/products/${target.id}`).then((value) => value.json())).product
  assert.equal(aggregate.name, ''); assert.equal(aggregate.productSku, '')
  assert.equal(aggregate.media.length, 0); assert.equal(aggregate.options.length, 0)
  assert.equal(aggregate.variants.length, 1); assert.equal(aggregate.variants[0].onHand, null)
})

test('concurrent KD reordering serializes and conflicting Option reconciliation fails without corruption', async () => {
  const first = await createDraft(); const second = await createDraft()
  const kd = await Promise.all([
    save(first.id, simple({ isKdRecommendation:true,kdRecommendationOrder:1 })),
    save(second.id, simple({ isKdRecommendation:true,kdRecommendationOrder:1 })),
  ])
  assert.deepEqual(kd.map(({ status }) => status), [200,200])
  const positions = (await pool.query('SELECT kd_position FROM products WHERE kd_position IS NOT NULL ORDER BY kd_position')).rows.map(({ kd_position }) => kd_position)
  assert.deepEqual(positions, [1,2])
  const option = (key, label) => simple({ options:[{ id:null,key,name:'Choice',position:1,isActive:true,values:[{ id:null,key:`${key}-value`,label,position:1,isActive:true,priceAdjustmentCents:0 }] }],variants:[{ id:null,key:`${key}-value`,valueKeys:[`${key}-value`],sku:`OPT-${key.toUpperCase()}`,priceOverrideCents:null,salePriceOverrideCents:null,onHand:0,threshold:null,mediaKey:null,isActive:true }] })
  const edits = await Promise.all([save(first.id, option('one','One')), save(first.id, option('two','Two'))])
  assert.deepEqual(edits.map(({ status }) => status).sort(), [200,409])
  const committed = (await request('GET', `/api/v1/admin/products/${first.id}`).then((value) => value.json())).product
  assert.equal(committed.options.filter(({ isActive }) => isActive).length, 1)
  assert.equal(committed.variants.filter(({ isActive }) => isActive).length, 1)
})

test('list pagination, search, filters, counts, and lifecycle/delete are server-authoritative', async () => {
  const one = await createDraft(); const two = await createDraft()
  await save(one.id, simple({ name: 'Searchable', productSku: 'SEARCH-1' }))
  let list = await request('GET', '/api/v1/admin/products?page=1&pageSize=1&search=Searchable').then((response) => response.json())
  assert.equal(list.items.length, 1); assert.equal(list.pagination.total, 1); assert.equal(list.counts.draft, 2)
  assert.equal((await request('PATCH', `/api/v1/admin/products/${two.id}/status`, { body: { status: 'archived' } })).status, 200)
  assert.equal((await request('PATCH', `/api/v1/admin/products/${two.id}/status`, { body: { status: 'archived' } })).status, 409)
  assert.equal((await request('DELETE', `/api/v1/admin/products/${two.id}`)).status, 204)
  assert.equal((await request('GET', `/api/v1/admin/products/${two.id}`)).status, 404)
})

test('admin category filtering includes each descendant once and preserves pagination totals', async () => {
  const root = String((await pool.query("INSERT INTO categories(name,slug,position) VALUES('Root Bags','root-bags',1) RETURNING id")).rows[0].id)
  const child = String((await pool.query("INSERT INTO categories(parent_id,name,slug,position) VALUES($1,'Shoulder Bag','shoulder-bag',1) RETURNING id", [root])).rows[0].id)
  const grandchild = String((await pool.query("INSERT INTO categories(parent_id,name,slug,position) VALUES($1,'Mini Shoulder','mini-shoulder',1) RETURNING id", [child])).rows[0].id)
  const outside = String((await pool.query("INSERT INTO categories(name,slug,position) VALUES('Shoes','shoes',2) RETURNING id")).rows[0].id)
  for (const [name, categoryId] of [['Root item', root], ['Child item', child], ['Grandchild item', grandchild], ['Other item', outside]]) {
    const response = await request('POST', '/api/v1/admin/products', { body: simple({ name, categoryId }) })
    assert.equal(response.status, 201)
  }
  const parent = await request('GET', '/api/v1/admin/products?page=1&pageSize=2&category=root-bags').then((response) => response.json())
  assert.equal(parent.pagination.total, 3)
  assert.equal(parent.items.length, 2)
  const childFilter = await request('GET', '/api/v1/admin/products?category=shoulder-bag&pageSize=100').then((response) => response.json())
  assert.equal(childFilter.pagination.total, 2)
  assert.equal(new Set(childFilter.items.map(({ id }) => id)).size, childFilter.items.length)
})

test('many option values do not generate variants and saves remain batch-oriented', async () => {
  const { createProductService } = await import('../services/productService.js')
  const { validateProduct } = await import('../validation/products.js')
  let queries = 0
  const counted = (target) => new Proxy(target, { get(inner, key) {
    if (key === 'query') return (...args) => { queries += 1; return inner.query(...args) }
    if (key === 'connect') return async () => counted(await inner.connect())
    const value = inner[key]
    return typeof value === 'function' ? value.bind(inner) : value
  } })
  const service = createProductService({ db: counted(pool), baseUrl: '/media', storage })
  const grid = (size, prefix, media) => {
    const option = (key, name, position) => ({ id: null, key, name, position, isActive: true, values: Array.from({ length: size }, (_, i) => ({ id: null, key: `${key}${i}`, label: `${name} ${i}`, position: i + 1, isActive: true, priceAdjustmentCents: 0 })) })
    const chosen = size === 2 ? [[0,0],[0,1],[1,0],[1,1]] : [[0,0],[1,1],[2,2],[3,3]]
    const variants = chosen.map(([color, fit], i) => ({ id: null, key: `v${i}`, valueKeys: [`c${color}`, `s${fit}`], sku: `${prefix}-${i}`, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 3, threshold: null, mediaKey: 'm1', isActive: true }))
    return simple({ name: `Grid ${prefix}`, productSku: prefix, basePriceCents: 5000, media, options: [option('c', 'Color', 1), option('s', 'Size', 2)], variants })
  }
  const edit = (dto) => simple({
    name: dto.name, productSku: dto.productSku, basePriceCents: dto.basePriceCents,
    media: dto.media.map((m) => ({ id: m.id, key: m.key, mediaId: m.mediaId, position: m.position, isActive: m.isActive, description: null })),
    options: dto.options.map((o) => ({ id: o.id, key: o.key, name: o.name, position: o.position, isActive: o.isActive, values: o.values.map((v) => ({ id: v.id, key: v.key, label: v.label, position: v.position, isActive: v.isActive, priceAdjustmentCents: v.priceAdjustmentCents })) })),
    variants: dto.variants.map((v) => ({ id: v.id, key: v.key, valueKeys: v.valueIds.map((id) => `value:${id}`), sku: v.sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand: v.onHand, expectedOnHand: v.onHand, mediaKey: v.media?.key ?? null, isActive: v.isActive })),
  })
  const cost = async (prefix, size) => {
    const draft = await createDraft()
    const media = [{ id: null, key: 'm1', mediaId: (await upload()).id, position: 1, isActive: true, description: null }]
    queries = 0
    const created = await service.update(draft.id, validateProduct(grid(size, prefix, media)), adminId)
    const creating = queries
    queries = 0
    const edited = await service.update(draft.id, validateProduct(edit(created)), adminId)
    assert.equal(edited.variants.filter(({ isActive }) => isActive).length, 4)
    return { creating, editing: queries }
  }
  const small = await cost('GRID-A', 2)
  const large = await cost('GRID-B', 4)
  assert.equal(large.editing, small.editing, `edit: ${small.editing} vs ${large.editing} queries`)
  assert.ok(large.editing <= 35, `edit queries: ${large.editing}`)
  // Creating inserts each new Option Value row by row (ids are needed); Variants, mappings and stock history are one statement each.
  assert.equal(large.creating - small.creating, 4, `create: ${small.creating} vs ${large.creating} queries`)
})

test('SKU conflicts name the exact field on create and edit: other Products, other Variants, and repeats in one save', async () => {
  const owner = await createDraft(); const files = [await upload(), await upload()]
  const media = (file) => [{ id: null, key: 'm', mediaId: file.id, position: 1, isActive: true, description: 'Photo' }]
  const option = { id: null, key: 'size', name: 'Size', position: 1, isActive: true, values: ['S', 'M', 'L'].map((label, i) => ({ id: null, key: label, label, position: i + 1, isActive: true, priceAdjustmentCents: 0 })) }
  const variants = (skus) => ['S', 'M', 'L'].map((label, i) => ({ id: null, key: label, valueKeys: [label], sku: skus[i], priceOverrideCents: null, salePriceOverrideCents: null, onHand: 1, threshold: null, mediaKey: 'm', isActive: true }))
  assert.equal((await save(owner.id, simple({ productSku: 'OWNER', basePriceCents: 1000, media: media(files[0]), options: [option], variants: variants(['OWN-S', 'OWN-M', 'OWN-L']) }))).status, 200)
  const target = await createDraft()
  const attempt = async (body) => { const response = await save(target.id, body); return { status: response.status, error: (await response.json()).error } }
  const base = { basePriceCents: 1000, media: media(files[1]), options: [option] }
  // Another Product's Variant SKU on the second Variant (any case): only that input is named.
  let result = await attempt(simple({ ...base, productSku: 'TARGET', variants: variants(['T-S', 'own-m', 'T-L']) }))
  assert.deepEqual([result.status, result.error.code, result.error.fields], [409, 'sku_taken', { 'variants.1.sku': SKU_TAKEN }])
  // A simple Product's SKU on a Variant here.
  assert.equal((await save((await createDraft()).id, simple({ productSku: 'Plain-1' }))).status, 200)
  result = await attempt(simple({ ...base, productSku: 'TARGET', variants: variants(['plain-1', 'T-M', 'T-L']) }))
  assert.deepEqual(result.error.fields, { 'variants.0.sku': SKU_TAKEN })
  // Repeats inside one save: a Variant reusing another Variant's.
  result = await attempt(simple({ ...base, productSku: 'SAME', variants: variants(['T-S', 'T-M', 'T-M']) }))
  assert.deepEqual(result.error.fields, { 'variants.2.sku': SKU_TAKEN })
  // Nothing was written by the refused saves; a clean save then succeeds.
  assert.equal((await pool.query('SELECT sku FROM products WHERE id=$1', [target.id])).rows[0].sku, null)
  assert.equal((await save(target.id, simple({ ...base, productSku: 'TARGET', variants: variants(['T-S', 'T-M', 'T-L']) }))).status, 200)
  // Editing a saved Product onto a taken SKU is refused and keeps what was saved.
  const saved = (await (await request('GET', `/api/v1/admin/products/${target.id}`)).json()).product
  const edit = simple({ ...base, productSku: 'TARGET', media: saved.media.map((m) => ({ id: m.id, key: m.key, mediaId: m.mediaId, position: m.position, isActive: m.isActive, description: m.description })),
    options: saved.options.map((o) => ({ id: o.id, key: o.key, name: o.name, position: o.position, isActive: o.isActive, values: o.values.map((v) => ({ id: v.id, key: v.key, label: v.label, position: v.position, isActive: v.isActive, priceAdjustmentCents: v.priceAdjustmentCents })) })),
    variants: saved.variants.filter(({ isActive }) => isActive).map((v) => ({ id: v.id, key: v.key, valueKeys: v.valueIds.map((x) => `value:${x}`), sku: v.sku === 'T-L' ? 'OWN-L' : v.sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand: v.onHand, expectedOnHand: v.onHand, mediaKey: v.media?.key ?? null, isActive: true })).concat(saved.variants.filter(({ isActive }) => !isActive).map((v) => ({ id: v.id, key: v.key, valueKeys: [], sku: v.sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand: v.onHand, mediaKey: null, isActive: false }))) })
  result = await attempt(edit)
  const index = edit.variants.findIndex(({ sku }) => sku === 'OWN-L')
  assert.deepEqual([result.status, result.error.fields], [409, { [`variants.${index}.sku`]: SKU_TAKEN }])
  assert.deepEqual((await pool.query('SELECT sku FROM product_variants WHERE product_id=$1 AND is_active ORDER BY sku', [target.id])).rows.map(({ sku }) => sku), ['T-L', 'T-M', 'T-S'])
})

test('a SKU taken between the check and the write still names the exact field (constraint fallback)', async () => {
  const { createProductService } = await import('../services/productService.js')
  const { validateProduct } = await import('../validation/products.js')
  const owner = await createDraft(); const target = await createDraft()
  assert.equal((await save(owner.id, simple({ productSku: 'RACED' }))).status, 200)
  // The pre-check sees nothing (as if the other save committed just after it ran).
  const blind = (target_) => new Proxy(target_, { get(inner, key) {
    if (key === 'query') return (sql, ...rest) => (typeof sql === 'string' && sql.includes('FROM sku_registry registry') ? Promise.resolve({ rows: [] }) : inner.query(sql, ...rest))
    if (key === 'connect') return async () => blind(await inner.connect())
    const value = inner[key]; return typeof value === 'function' ? value.bind(inner) : value
  } })
  const service = createProductService({ db: blind(pool), baseUrl: '/media', storage })
  await assert.rejects(service.update(target.id, validateProduct(simple({ productSku: 'raced' })), adminId), (error) => {
    assert.deepEqual([error.status, error.code, error.details?.fields ?? error.fields], [409, 'sku_taken', { productSku: SKU_TAKEN }])
    return true
  })
})
