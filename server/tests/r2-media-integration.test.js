import { draftProduct } from './product-fixture.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createR2MediaStorage } from '../storage/r2MediaStorage.js'
import { resetTestDatabase } from './database.js'

const PUBLIC_BASE_URL = 'https://media.specialfindslb.com'
const BUCKET = 'special-finds-media'
const secretMarker = 'R2_TEST_SECRET_MUST_NOT_LEAK'
let baseUrl, config, cookie, pool, server
let failWrites = false
let objects
let commands
let logEvents

const client = {
  async send(command) {
    commands.push(command)
    if (command instanceof PutObjectCommand) {
      if (failWrites) throw new Error(`synthetic R2 failure ${secretMarker}`)
      objects.set(command.input.Key, {
        bytes: Buffer.from(command.input.Body),
        contentType: command.input.ContentType,
      })
      return {}
    }
    if (command instanceof GetObjectCommand) {
      const object = objects.get(command.input.Key)
      if (!object) throw new Error('NoSuchKey')
      return { Body: Readable.from(object.bytes), ContentLength: object.bytes.length, ContentType: object.contentType }
    }
    if (command instanceof DeleteObjectCommand) {
      objects.delete(command.input.Key)
      return {}
    }
    throw new Error('Unexpected S3 command')
  },
}

async function json(method, route, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'application/json', ...(method === 'POST' && route === '/api/v1/admin/products' ? { 'Idempotency-Key': randomUUID() } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return response
}

async function upload() {
  const bytes = await sharp({
    create: { width: 5, height: 4, channels: 3, background: '#c97f73' },
  }).withMetadata({ orientation: 6 }).png().toBuffer()
  return fetch(`${baseUrl}/api/v1/admin/media`, {
    method: 'POST',
    headers: { Cookie: cookie, Origin: config.appOrigin, 'Content-Type': 'text/plain', 'X-File-Name': '../../unsafe.jpg' },
    body: bytes,
  })
}

before(async () => {
  config = { ...loadConfig(process.env), mediaStorage: 'r2' }
  pool = createPool(config, { error() {} })
  await assertTestDatabase(pool)
  const storage = createR2MediaStorage({ client, bucketName: BUCKET, publicBaseUrl: PUBLIC_BASE_URL })
  const app = createApp({
    db: pool,
    config,
    mediaStorage: storage,
    logger: { error(event) { logEvents.push(event) } },
  })
  server = await new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
  baseUrl = `http://127.0.0.1:${server.address().port}`
})

beforeEach(async () => {
  await resetTestDatabase(pool)
  objects = new Map()
  commands = []
  logEvents = []
  failWrites = false
  const adminId = (await pool.query(
    "INSERT INTO admins(username,email,name,password_hash) VALUES('r2_admin','r2@example.com','R2 Admin','unused') RETURNING id",
  )).rows[0].id
  const token = createSessionToken()
  await pool.query(
    "INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')",
    [adminId, hashSessionToken(token)],
  )
  cookie = `sf_admin=${token}`
})

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  await pool?.end()
})

test('R2 upload feeds Product, Category, Brand, and storefront DTOs through the existing boundaries', async () => {
  const uploaded = await upload()
  assert.equal(uploaded.status, 201, await uploaded.clone().text())
  const media = (await uploaded.json()).media
  assert.match(media.url, /^https:\/\/media\.specialfindslb\.com\/[0-9a-f-]{36}\.png$/)
  assert.equal(media.fileName, 'unsafe.jpg')
  assert.equal(objects.size, 1)
  const put = commands.find((command) => command instanceof PutObjectCommand)
  assert.equal(put.input.Bucket, BUCKET)
  assert.equal(put.input.Key, media.url.slice(`${PUBLIC_BASE_URL}/`.length))
  assert.equal(put.input.ContentType, 'image/png')
  assert.equal((await sharp(objects.get(put.input.Key).bytes).metadata()).orientation, undefined)

  const categoryResponse = await json('POST', '/api/v1/admin/categories', {
    name: 'R2 Category', parentId: null, imageMediaId: media.id, position: 1,
  })
  assert.equal(categoryResponse.status, 201, await categoryResponse.clone().text())
  const category = (await categoryResponse.json()).category
  assert.equal(category.image.url, media.url)

  const brandResponse = await json('POST', '/api/v1/admin/brands', {
    name: 'R2 Brand', logoMediaId: media.id, position: 1,
  })
  assert.equal(brandResponse.status, 201, await brandResponse.clone().text())
  const brand = (await brandResponse.json()).brand
  assert.equal(brand.logo.url, media.url)

  const draftResponse = await json('POST', '/api/v1/admin/products', draftProduct({ categoryId: category.id, brandId: brand.id }))
  assert.equal(draftResponse.status, 201)
  const draft = (await draftResponse.json()).product
  const productResponse = await json('PUT', `/api/v1/admin/products/${draft.id}`, {
    name: 'R2 Product', description: 'Stored in R2', productSku: 'R2-PRODUCT',
    categoryId: category.id, brandId: brand.id, basePriceCents: 2500, salePriceCents: null,
    isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null,
    media: [{ id: null, key: 'primary', mediaId: media.id, position: 1, isActive: true, description: 'R2 image' }],
    options: [],
    variants: [{ id: draft.variants[0].id, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 2, threshold: null, mediaKey: null, isActive: true }],
    acknowledgeStockBelowReserved: false,
  })
  assert.equal(productResponse.status, 200, await productResponse.clone().text())
  const product = (await productResponse.json()).product
  assert.equal(product.media[0].src, media.url)
  assert.equal((await json('PATCH', `/api/v1/admin/products/${draft.id}/status`, { status: 'active' })).status, 200)

  const storefront = await fetch(`${baseUrl}/api/v1/storefront`).then((response) => response.json())
  assert.equal(storefront.categories[0].image.url, media.url)
  assert.equal(storefront.brands[0].logo.url, media.url)
  const catalogue = await fetch(`${baseUrl}/api/v1/storefront/products`).then((response) => response.json())
  assert.equal(catalogue.products[0].primaryImage.url, media.url)
  assert.equal((await fetch(`${baseUrl}/media/${put.input.Key}`)).status, 404, 'R2 mode does not proxy public reads through Express')
  assert.doesNotMatch(JSON.stringify({ media, category, brand, product, storefront, catalogue }), /r2\.cloudflarestorage\.com|0123456789abcdef|ACCESS_KEY|SECRET/)
})

test('an R2 write failure is safe and creates no media row or association', async () => {
  assert.equal((await json('POST', '/api/v1/admin/categories', {
    name: 'Unchanged Category', parentId: null, imageMediaId: null, position: 1,
  })).status, 201)
  assert.equal((await json('POST', '/api/v1/admin/brands', {
    name: 'Unchanged Brand', logoMediaId: null, position: 1,
  })).status, 201)
  assert.equal((await json('POST', '/api/v1/admin/products', draftProduct({ categoryId: '1', brandId: '1' }))).status, 201)
  failWrites = true
  const response = await upload()
  const body = await response.text()
  assert.equal(response.status, 500)
  assert.doesNotMatch(body, new RegExp(secretMarker))
  // The error class and code only (security sweep R13), never the message.
  assert.deepEqual(logEvents, [{ requestId: logEvents[0].requestId, code: 'internal_error', status: 500, errorClass: 'Error', errorCode: undefined }])
  assert.doesNotMatch(JSON.stringify(logEvents), new RegExp(secretMarker))
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files')).rows[0].count, 0)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM product_media')).rows[0].count, 0)
  assert.deepEqual((await pool.query('SELECT image_file_id FROM categories')).rows, [{ image_file_id: null }])
  assert.deepEqual((await pool.query('SELECT logo_file_id FROM brands')).rows, [{ logo_file_id: null }])
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM products')).rows[0].count, 1)
  assert.equal(objects.size, 0)
  assert.equal(commands.filter((command) => command instanceof DeleteObjectCommand).length, 0)
})
