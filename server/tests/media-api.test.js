import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import sharp from 'sharp'
import { MAX_UPLOAD_BYTES } from '../../shared/limits.js'
import { createApp } from '../app.js'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createMediaService } from '../services/mediaService.js'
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
let sessionToken
let storage

async function fixture(format = 'jpeg', options = {}) {
  let image = sharp({
    create: {
      width: options.width ?? 8,
      height: options.height ?? 6,
      channels: 3,
      background: options.background ?? '#c97f73',
    },
  })
  if (options.orientation) image = image.withMetadata({ orientation: options.orientation })
  if (options.exif) {
    image = image.withExifMerge({
      IFD0: { Artist: 'Synthetic test device' },
      IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '33/1 53/1 37/1' },
    })
  }
  if (options.xmp) {
    image = image.withXmp(
      '<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/" exif:GPSLatitude="33.8938"/></rdf:RDF></x:xmpmeta><?xpacket end="w"?>',
    )
  }
  if (format === 'jpeg') return image.jpeg().toBuffer()
  if (format === 'png') return image.png().toBuffer()
  if (format === 'webp') return image.webp().toBuffer()
  if (format === 'gif') return image.gif().toBuffer()
  if (format === 'tiff') return image.tiff().toBuffer()
  throw new Error(`Unknown fixture format: ${format}`)
}

async function animatedFixture(format) {
  const red = await fixture('png', { width: 2, height: 2, background: 'red' })
  const blue = await fixture('png', { width: 2, height: 2, background: 'blue' })
  const image = sharp([red, blue], { join: { animated: true } })
  return image[format]({ delay: [100, 100], loop: 0 }).toBuffer()
}

async function issueSession() {
  sessionToken = createSessionToken()
  await pool.query(
    `INSERT INTO admin_sessions (admin_id, token_hash, last_seen_at, expires_at)
     VALUES ($1, $2, now(), now() + interval '30 days')`,
    [adminId, hashSessionToken(sessionToken)],
  )
  cookie = `sf_admin=${sessionToken}`
}

async function createAdmin() {
  adminId = (
    await pool.query(
      `INSERT INTO admins (username, email, name, password_hash)
       VALUES ('media_admin', 'media@example.com', 'Media Admin', 'not-used')
       RETURNING id`,
    )
  ).rows[0].id
  await issueSession()
}

async function upload(bytes, {
  authenticated = true,
  contentType = 'image/jpeg',
  fileName = 'photo.jpg',
  origin = config.appOrigin,
  session = cookie,
} = {}) {
  const headers = {}
  if (authenticated) headers.Cookie = session
  if (contentType !== null) headers['Content-Type'] = contentType
  if (fileName !== null) headers['X-File-Name'] = fileName
  if (origin !== null) headers.Origin = origin
  return fetch(`${baseUrl}/api/v1/admin/media`, { method: 'POST', headers, body: bytes })
}

async function mediaCount() {
  return (await pool.query('SELECT count(*)::int AS count FROM media_files')).rows[0].count
}

async function assertNoMedia() {
  assert.equal(await mediaCount(), 0)
  assert.deepEqual(await readdir(mediaDir), [])
}

async function listen(app) {
  return new Promise((resolve, reject) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    listening.once('error', reject)
  })
}

before(async () => {
  mediaDir = await mkdtemp(path.join(os.tmpdir(), 'special-finds-media-test-'))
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

test('Admin media upload enforces authentication and Origin protection', async () => {
  const jpeg = await fixture('jpeg')
  assert.equal((await upload(jpeg, { authenticated: false })).status, 401)
  await assertNoMedia()
  assert.equal((await upload(jpeg, { session: `sf_admin=${createSessionToken()}` })).status, 401)
  await assertNoMedia()

  await pool.query(
    "UPDATE admin_sessions SET created_at = now() - interval '31 days', expires_at = now() - interval '1 second'",
  )
  assert.equal((await upload(jpeg)).status, 401)
  await assertNoMedia()
  await issueSession()
  await pool.query('DELETE FROM admin_sessions')
  assert.equal((await upload(jpeg)).status, 401)
  await assertNoMedia()
  await issueSession()
  await pool.query('UPDATE admins SET is_enabled = false WHERE id = $1', [adminId])
  assert.equal((await upload(jpeg)).status, 401)
  await assertNoMedia()

  await pool.query('UPDATE admins SET is_enabled = true WHERE id = $1', [adminId])
  await issueSession()
  assert.equal((await upload(jpeg, { origin: 'https://evil.example' })).status, 403)
  await assertNoMedia()
  assert.equal((await upload(jpeg)).status, 201)
  assert.equal(await mediaCount(), 1)
})

test('production upload accepts only the exact configured Origin', async () => {
  const productionConfig = { ...config, nodeEnv: 'production', appOrigin: 'https://shop.example' }
  const productionApp = createApp({ db: pool, config: productionConfig, logger: silent, mediaStorage: storage })
  const productionServer = await listen(productionApp)
  const productionUrl = `http://127.0.0.1:${productionServer.address().port}`
  const jpeg = await fixture('jpeg')
  const request = (origin) => {
    const headers = { Cookie: `__Host-sf_admin=${sessionToken}`, 'Content-Type': 'image/jpeg', 'X-File-Name': 'photo.jpg' }
    if (origin !== undefined) headers.Origin = origin
    return fetch(`${productionUrl}/api/v1/admin/media`, { method: 'POST', headers, body: jpeg })
  }

  try {
    assert.equal((await request('https://shop.example')).status, 201)
    for (const origin of ['https://evil.example', 'https://shop.example.evil.test', 'https://shop-example', 'null', undefined]) {
      assert.equal((await request(origin)).status, 403)
    }
    assert.equal(await mediaCount(), 1)
    assert.equal((await readdir(mediaDir)).length, 1)
  } finally {
    await new Promise((resolve, reject) => productionServer.close((error) => (error ? reject(error) : resolve())))
  }
})

test('actual JPEG, PNG, and WebP bytes are accepted and determine stored type', async () => {
  for (const format of ['jpeg', 'png', 'webp']) {
    const response = await upload(await fixture(format), {
      contentType: format === 'png' ? 'application/octet-stream' : 'image/not-authoritative',
      fileName: `same-name.${format}`,
    })
    assert.equal(response.status, 201)
    const { media } = await response.json()
    assert.equal(media.contentType, `image/${format}`)
    assert.match(media.url, new RegExp(`/media/[0-9a-f-]+\\.${format === 'jpeg' ? 'jpg' : format}$`))
    assert.ok(media.byteSize > 0)
  }
})

test('claimed filename and Content-Type cannot override detected image bytes', async () => {
  const cases = [
    [await fixture('jpeg'), 'image/png', 'disguised.png', 'image/jpeg', 'jpg'],
    [await fixture('png'), 'image/jpeg', 'disguised.jpg', 'image/png', 'png'],
    [await fixture('webp'), 'text/html', '<script>.jpg', 'image/webp', 'webp'],
  ]
  for (const [bytes, contentType, fileName, expectedType, extension] of cases) {
    const response = await upload(bytes, { contentType, fileName })
    assert.equal(response.status, 201)
    const { media } = await response.json()
    assert.equal(media.contentType, expectedType)
    assert.match(media.url, new RegExp(`\\.${extension}$`))
  }
})

test('invalid, unsupported, empty, and malformed uploads fail safely', async () => {
  const cases = [
    [Buffer.from('not an image'), 'image/jpeg', 'random.jpg', 415],
    [Buffer.from('<html><script>alert(1)</script></html>'), 'image/jpeg', 'page.jpg', 415],
    [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>'), 'image/png', 'vector.png', 415],
    [await animatedFixture('gif'), 'image/jpeg', 'animation.jpg', 415],
    [await animatedFixture('tiff'), 'image/jpeg', 'document.jpg', 415],
    [await animatedFixture('webp'), 'image/webp', 'animation.webp', 415],
    [Buffer.from('%PDF-1.7 synthetic'), 'image/jpeg', 'document.jpg', 415],
    [Buffer.alloc(0), 'image/jpeg', 'empty.jpg', 422],
  ]
  for (const [bytes, contentType, fileName, status] of cases) {
    const response = await upload(bytes, { contentType, fileName })
    assert.equal(response.status, status)
    assert.doesNotMatch(JSON.stringify(await response.json()), /sharp|libvips|SELECT|\\Users\\|special_finds_test/i)
  }
  assert.equal((await upload(await fixture(), { fileName: null })).status, 422)
  assert.equal((await upload(await fixture(), { contentType: null })).status, 422)
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM media_files')).rows[0].count, 0)
  assert.deepEqual(await readdir(mediaDir), [])
})

test('the incoming source limit accepts 3 MB and rejects anything larger', async () => {
  const jpeg = await fixture('jpeg')
  const atLimit = Buffer.concat([jpeg, Buffer.alloc(MAX_UPLOAD_BYTES - jpeg.length)])
  assert.equal((await upload(atLimit)).status, 201)
  const oversized = Buffer.alloc(MAX_UPLOAD_BYTES + 1)
  const response = await upload(oversized)
  assert.equal(response.status, 413)
  assert.deepEqual(await response.json(), {
    error: { code: 'payload_too_large', message: 'The request body is too large.' },
  })
  assert.equal((await upload(Buffer.alloc(MAX_UPLOAD_BYTES * 2))).status, 413)
  assert.equal(await mediaCount(), 1)
  assert.equal((await readdir(mediaDir)).length, 1)
})

test('the 40-million-pixel decode bound rejects extreme and malformed dimensions without persistence', async () => {
  const extreme = await fixture('png', { width: 10_000, height: 4_001 })
  assert.ok(extreme.length < MAX_UPLOAD_BYTES)
  assert.equal((await upload(extreme, { contentType: 'image/png', fileName: 'extreme.png' })).status, 415)

  const malformed = Buffer.from(await fixture('png', { width: 1, height: 1 }))
  malformed.writeUInt32BE(250_000, 16)
  malformed.writeUInt32BE(250_000, 20)
  assert.equal((await upload(malformed, { contentType: 'image/png', fileName: 'malformed.png' })).status, 415)
  await assertNoMedia()
})

test('re-encoding removes appended source payloads', async () => {
  const marker = Buffer.from('<script>polyglot-marker-4a</script>')
  const source = Buffer.concat([await fixture('jpeg'), marker])
  const response = await upload(source, { fileName: 'polyglot.jpg' })
  assert.equal(response.status, 201)
  const { media } = await response.json()
  const stored = await readFile(path.join(mediaDir, media.url.split('/').at(-1)))
  assert.equal(stored.includes(marker), false)
  assert.doesNotMatch(stored.toString('latin1'), /polyglot-marker-4a/)
  assert.equal((await sharp(stored).metadata()).format, 'jpeg')
})

test('large photos are stored at most 1600 px on the long edge, after orientation; small ones are never enlarged', async () => {
  const wide = await upload(await fixture('jpeg', { width: 2400, height: 1200 }), { fileName: 'wide.jpg' })
  const tall = await upload(await fixture('jpeg', { width: 1200, height: 2000, orientation: 6 }), { fileName: 'rotated.jpg' })
  for (const [response, width, height] of [[wide, 1600, 800], [tall, 1600, 960]]) {
    assert.equal(response.status, 201)
    const { media } = await response.json()
    const stored = await sharp(await readFile(path.join(mediaDir, media.url.split('/').at(-1)))).metadata()
    assert.deepEqual([stored.width, stored.height], [width, height])
  }
  const small = await (await upload(await fixture('png', { width: 40, height: 30 }), { fileName: 'small.png' })).json()
  const stored = await sharp(await readFile(path.join(mediaDir, small.media.url.split('/').at(-1)))).metadata()
  assert.deepEqual([stored.width, stored.height], [40, 30])
})

test('orientation is applied before EXIF and XMP metadata are stripped', async () => {
  const source = await fixture('jpeg', { width: 2, height: 3, orientation: 6, exif: true, xmp: true })
  const sourceMetadata = await sharp(source).metadata()
  assert.equal(sourceMetadata.orientation, 6)
  assert.ok(sourceMetadata.exif)
  assert.ok(sourceMetadata.xmp)

  const response = await upload(source, { fileName: 'phone-photo.jpg' })
  assert.equal(response.status, 201)
  const { media } = await response.json()
  const stored = await readFile(path.join(mediaDir, media.url.split('/').at(-1)))
  const metadata = await sharp(stored).metadata()
  assert.equal(metadata.width, 3)
  assert.equal(metadata.height, 2)
  assert.equal(metadata.orientation, undefined)
  assert.equal(metadata.exif, undefined)
  assert.equal(metadata.xmp, undefined)
  assert.equal(media.byteSize, stored.length)
})

test('hostile and unusual filenames remain informational and cannot choose storage paths', async () => {
  const jpeg = await fixture('jpeg')
  const names = [
    ['../../secret.jpg', 'secret.jpg'],
    ['..\\..\\secret.jpg', 'secret.jpg'],
    ['C:\\Windows\\secret.jpg', 'secret.jpg'],
    ['/foo/bar.jpg', 'bar.jpg'],
    ['quo"te.jpg', 'quo"te.jpg'],
    ['<img src=x onerror=alert(1)>.jpg', '<img src=x onerror=alert(1)>.jpg'],
    ['caf\u00e9.jpg', 'caf\u00e9.jpg'],
    [`${'a'.repeat(300)}.jpg`, 'a'.repeat(255)],
  ]
  const responses = []
  for (const [fileName, expected] of names) {
    const response = await upload(jpeg, { fileName })
    assert.equal(response.status, 201)
    const body = await response.json()
    assert.equal(body.media.fileName, expected)
    responses.push(body)
  }

  const direct = createMediaService({ db: pool, storage, baseUrl: '/media', logger: silent })
  const control = await direct.upload({ bytes: jpeg, fileName: 'bad\u0000\tname.jpg' })
  assert.equal(control.fileName, 'badname.jpg')
  await assert.rejects(
    () => direct.upload({ bytes: jpeg, fileName: '   ' }),
    (error) => error.status === 422 && error.code === 'validation_error',
  )
  assert.equal(new Set(responses.map(({ media }) => media.url)).size, names.length)
  assert.equal((await readdir(mediaDir)).length, names.length + 1)
  assert.doesNotMatch(JSON.stringify([...responses, control]), /MEDIA_DIR|AppData|\\Users\\|special-finds-media-test/i)
})

test('public delivery is database-backed, immutable, and traversal-safe', async () => {
  const response = await upload(await fixture('png'), { contentType: 'image/jpeg', fileName: 'image.png' })
  const { media } = await response.json()
  const key = media.url.split('/').at(-1)
  const stored = await readFile(path.join(mediaDir, key))
  const delivered = await fetch(`${baseUrl}${media.url}`)
  assert.equal(delivered.status, 200)
  assert.equal(delivered.headers.get('content-type'), 'image/png')
  assert.equal(delivered.headers.get('content-length'), String(stored.length))
  assert.equal(delivered.headers.get('cache-control'), 'public, max-age=31536000, immutable')
  assert.equal(delivered.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(delivered.headers.get('content-disposition'), null)
  assert.deepEqual(Buffer.from(await delivered.arrayBuffer()), stored)

  await storage.delete(key)
  assert.equal((await fetch(`${baseUrl}${media.url}`)).status, 404)

  assert.equal((await fetch(`${baseUrl}/media/${randomUUID()}.jpg`)).status, 404)
  const diskOnlyKey = `${randomUUID()}.png`
  await storage.write(diskOnlyKey, stored)
  assert.equal((await fetch(`${baseUrl}/media/${diskOnlyKey}`)).status, 404)
  for (const attempt of [
    '..', '%2e%2e', '..%2F.env', '%2e%2e%2F.env', '%252e%252e',
    'C:%5CWindows%5Csystem.ini', '%2Fetc%2Fpasswd', `${randomUUID()}.jpg.exe`,
    `${randomUUID()}.jpg%00.png`, `${randomUUID()}.jpg%5C..%5Csecret`,
  ]) {
    assert.ok([400, 404].includes((await fetch(`${baseUrl}/media/${attempt}`)).status))
  }
})

test('public delivery fails generically when a database-backed object is inconsistent', async () => {
  const response = await upload(await fixture('png'), { contentType: 'image/png', fileName: 'image.png' })
  const { media } = await response.json()
  const key = media.url.split('/').at(-1)
  await writeFile(path.join(mediaDir, key), Buffer.from('x'))
  const delivered = await fetch(`${baseUrl}${media.url}`)
  assert.equal(delivered.status, 500)
  const body = JSON.stringify(await delivered.json())
  assert.match(body, /internal_error/)
  assert.doesNotMatch(body, /MEDIA_DIR|special-finds-media-test|\\Users\\|stored media size/i)
})

test('file writes and database inserts clean up across failures', async () => {
  const jpeg = await fixture('jpeg')
  const rollbackDir = path.join(mediaDir, 'rollback')
  const rollbackStorage = createLocalMediaStorage(rollbackDir)
  const dbFailure = createMediaService({
    db: { async query() { throw new Error('synthetic database failure') } },
    storage: rollbackStorage,
    baseUrl: '/media',
  })
  await assert.rejects(() => dbFailure.upload({ bytes: jpeg, fileName: 'photo.jpg' }), /synthetic database failure/)
  assert.deepEqual(await readdir(rollbackDir), [])

  let queries = 0
  const storageFailure = createMediaService({
    db: { async query() { queries += 1 } },
    storage: {
      async write() { throw new Error('synthetic storage failure') },
      async delete() { throw new Error('delete must not run') },
    },
    baseUrl: '/media',
  })
  await assert.rejects(() => storageFailure.upload({ bytes: jpeg, fileName: 'photo.jpg' }), /synthetic storage failure/)
  assert.equal(queries, 0)
})

test('cleanup failure is logged safely while the original database failure remains generic', async () => {
  const events = []
  const jpeg = await fixture('jpeg')
  const service = createMediaService({
    db: { async query() { throw new Error('synthetic database failure') } },
    storage: {
      async write() {},
      async delete() {
        const error = new Error('C:\\private\\media cleanup failed')
        error.code = 'EIO'
        throw error
      },
    },
    baseUrl: '/media',
    logger: { error(event) { events.push(event) } },
  })
  await assert.rejects(() => service.upload({ bytes: jpeg, fileName: 'photo.jpg' }), /synthetic database failure/)
  assert.equal(events.length, 1)
  assert.equal(events[0].event, 'media_cleanup_failed')
  assert.equal(events[0].code, 'EIO')
  assert.match(events[0].storageKey, /^[0-9a-f-]+\.jpg$/)
  assert.doesNotMatch(JSON.stringify(events), /private|media cleanup failed/i)
})

test('exclusive storage writes preserve an existing object and serving does not follow symlinks', async (t) => {
  const isolatedDir = path.join(mediaDir, 'storage-safety')
  const isolated = createLocalMediaStorage(isolatedDir)
  const key = `${randomUUID()}.jpg`
  const original = Buffer.from('original object')
  await isolated.write(key, original)
  await assert.rejects(() => isolated.write(key, Buffer.from('replacement')))
  assert.deepEqual(await readFile(path.join(isolatedDir, key)), original)

  const target = path.join(isolatedDir, 'outside.txt')
  const linkKey = `${randomUUID()}.jpg`
  await writeFile(target, 'private target')
  try {
    await symlink(target, path.join(isolatedDir, linkKey), 'file')
  } catch (error) {
    if (error.code === 'EPERM') {
      t.diagnostic('Windows symlink creation is unavailable; collision and key safety still ran.')
      return
    }
    throw error
  }
  await assert.rejects(() => isolated.open(linkKey), /not a regular file|ELOOP/)
})

test('concurrent uploads never overwrite, including identical bytes and filenames', async () => {
  const jpeg = await fixture('jpeg')
  const png = await fixture('png')
  const requests = Array.from({ length: 9 }, (_, index) =>
    upload(index % 3 === 0 ? png : jpeg, {
      contentType: 'image/jpeg',
      fileName: index < 6 ? 'same-name.jpg' : `image-${index}.jpg`,
    }),
  )
  const responses = await Promise.all(requests)
  assert.deepEqual(responses.map(({ status }) => status), Array(9).fill(201))
  const bodies = await Promise.all(responses.map((response) => response.json()))
  const urls = bodies.map(({ media }) => media.url)
  assert.equal(new Set(urls).size, 9)
  assert.equal(await mediaCount(), 9)
  assert.equal((await readdir(mediaDir)).length, 9)
})

test('upload response is limited to the approved public DTO', async () => {
  const response = await upload(await fixture('jpeg'), { fileName: 'phone.jpg' })
  assert.equal(response.status, 201)
  const body = await response.json()
  assert.deepEqual(Object.keys(body), ['media'])
  assert.deepEqual(Object.keys(body.media).sort(), ['byteSize', 'contentType', 'fileName', 'id', 'url'])
  const serialized = JSON.stringify(body)
  assert.doesNotMatch(serialized, /storage_key|MEDIA_DIR|special-finds-media-test|\\Users\\|exif|session|cookie|SELECT/i)
})
