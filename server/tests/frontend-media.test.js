import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, test } from 'node:test'
import { ACTIVE_IMAGES_PER_PRODUCT, MAX_UPLOAD_BYTES } from '../../shared/limits.js'
import { ApiError, setUnauthorizedHandler } from '../../src/api/client.js'
import { mediaUploadMessage, uploadMedia, uploadMediaBatch } from '../../src/api/media.js'
import {
  MAX_MEDIA_BYTES,
  MAX_PRODUCT_IMAGES,
  mergeUploadedProductMedia,
  releaseProductMedia,
  selectProductMedia,
} from '../../src/utils/product-media.js'

const originalFetch = globalThis.fetch
const file = (name, type, size = 100) => ({ name, type, size })
const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  globalThis.fetch = originalFetch
  setUnauthorizedHandler(null)
})

test('product media selection accepts JPEG, PNG, and WebP in order and rejects invalid or oversized files', () => {
  const created = []
  const revoked = []
  const objectUrls = {
    createObjectURL(value) {
      const url = `blob:${value.name}`
      created.push(url)
      return url
    },
    revokeObjectURL(url) {
      revoked.push(url)
    },
  }
  const selected = selectProductMedia([
    file('first.jpg', 'image/jpeg'),
    file('bad.svg', 'image/svg+xml'),
    file('second.png', 'image/png'),
    file('large.webp', 'image/webp', MAX_MEDIA_BYTES + 1),
    file('third.webp', 'image/webp'),
  ], MAX_PRODUCT_IMAGES, objectUrls)

  assert.deepEqual(selected.pending.map((item) => item.file.name), ['first.jpg', 'second.png', 'third.webp'])
  assert.deepEqual(selected.pending.map((item) => item.status), ['pending', 'pending', 'pending'])
  assert.match(selected.refused[0], /bad\.svg.*choose a JPEG, PNG, or WebP/)
  assert.match(selected.refused[1], /large\.webp.*larger than 3 MB/)
  assert.deepEqual(created, ['blob:first.jpg', 'blob:second.png', 'blob:third.webp'])

  releaseProductMedia([selected.pending[0]], objectUrls)
  releaseProductMedia(selected.pending.slice(1), objectUrls)
  assert.deepEqual(revoked, created)
})

test('product media selection enforces the remaining eight-image gallery capacity', () => {
  const selected = selectProductMedia(
    [file('one.jpg', 'image/jpeg'), file('two.png', 'image/png'), file('three.webp', 'image/webp')],
    2,
    { createObjectURL: ({ name }) => `blob:${name}` },
  )
  assert.deepEqual(selected.pending.map((item) => item.file.name), ['one.jpg', 'two.png'])
  assert.deepEqual(selected.refused, ['1 image not added: a product can have up to 8 active images.'])
  assert.equal(MAX_PRODUCT_IMAGES, ACTIVE_IMAGES_PER_PRODUCT)
  assert.equal(MAX_MEDIA_BYTES, MAX_UPLOAD_BYTES)
})

test('uploadMedia uses the shared client with the raw-file API contract', async () => {
  const source = file('device photo.webp', 'image/webp', 512)
  let request
  globalThis.fetch = async (url, options) => {
    request = { url, options }
    return json({
      media: { id: '91', url: '/media/server-key.webp', fileName: source.name, contentType: source.type, byteSize: 400 },
    }, 201)
  }

  const result = await uploadMedia(source)
  assert.equal(request.url, '/api/v1/admin/media')
  assert.equal(request.options.method, 'POST')
  assert.equal(request.options.credentials, 'same-origin')
  assert.equal(request.options.headers['Content-Type'], source.type)
  assert.equal(request.options.headers['X-File-Name'], source.name)
  assert.equal(request.options.body, source)
  assert.equal(result.media.url, '/media/server-key.webp')
})

test('Vite proxies both the Admin API and returned public media URLs', async () => {
  const { default: config } = await import('../../vite.config.js')
  assert.deepEqual(config.server.proxy['/api'], { target: 'http://localhost:3000', ws: true })
  assert.equal(config.server.proxy['/media'], 'http://localhost:3000')
})

test('bounded batch upload keeps selection order, preserves successes, and leaves a failed file retryable', async () => {
  const items = ['one.jpg', 'two.jpg', 'three.jpg', 'four.jpg'].map((name) => ({
    file: file(name, 'image/jpeg'),
    src: `blob:${name}`,
    status: 'pending',
    error: '',
  }))
  const calls = new Map()
  const events = []
  let active = 0
  let maximumActive = 0
  const delays = { 'one.jpg': 12, 'two.jpg': 2, 'three.jpg': 7, 'four.jpg': 1 }
  const upload = async (source) => {
    calls.set(source.name, (calls.get(source.name) ?? 0) + 1)
    active += 1
    maximumActive = Math.max(maximumActive, active)
    await new Promise((resolve) => setTimeout(resolve, delays[source.name]))
    active -= 1
    if (source.name === 'two.jpg') throw new ApiError(415, 'unsupported_media_type', 'Upload a valid JPEG, PNG, or WebP image.')
    return { media: { id: source.name, url: `/media/${source.name}`, fileName: source.name } }
  }

  const results = await uploadMediaBatch(items, {
    upload,
    onState: (item, status, error) => events.push({ name: item.file.name, status, error }),
  })
  assert.ok(maximumActive <= 3)
  assert.deepEqual([...calls.values()], [1, 1, 1, 1])
  assert.deepEqual(results.map((result) => result.media?.id ?? 'error'), ['one.jpg', 'error', 'three.jpg', 'four.jpg'])
  assert.ok(events.some((event) => event.name === 'two.jpg' && event.status === 'error'))

  const { images, added } = mergeUploadedProductMedia([], results, 'Test product')
  assert.deepEqual(images.map((image) => image.id), ['one.jpg', 'three.jpg', 'four.jpg'])
  assert.equal(images[0].src, '/media/one.jpg')
  assert.equal(images[0].alt, 'Test product')
  assert.equal(images[0], added[0])

  const retry = await uploadMediaBatch([results[1].item], {
    upload: async (source) => ({ media: { id: 'retry-id', url: '/media/retry.jpg', fileName: source.name } }),
  })
  assert.equal(retry[0].media.id, 'retry-id')
})

test('media upload errors retain safe backend messages and protected 401 uses global Auth handling', async () => {
  let unauthorized = 0
  setUnauthorizedHandler(() => { unauthorized += 1 })
  globalThis.fetch = async () => json({ error: { code: 'unauthorized', message: 'Authentication required.' } }, 401)
  await assert.rejects(() => uploadMedia(file('photo.jpg', 'image/jpeg')), (error) => error.status === 401)
  assert.equal(unauthorized, 1)

  for (const [status, code, message] of [
    [413, 'payload_too_large', 'The uploaded image exceeds the 3 MB limit.'],
    [415, 'unsupported_media_type', 'Upload a valid JPEG, PNG, or WebP image.'],
  ]) {
    globalThis.fetch = async () => json({ error: { code, message } }, status)
    let caught
    try {
      await uploadMedia(file('photo.jpg', 'image/jpeg'))
    } catch (error) {
      caught = error
    }
    assert.equal(mediaUploadMessage(caught), message)
  }
  assert.equal(mediaUploadMessage(new TypeError('private network detail')), 'The image could not be uploaded. Check your connection and try again.')
})

test('a 401 stops queued batch uploads while keeping every unsent file retryable', async () => {
  const items = Array.from({ length: 8 }, (_, index) => ({
    file: file(`${index}.jpg`, 'image/jpeg'),
    src: `blob:${index}`,
    status: 'pending',
    error: '',
  }))
  const calls = []
  const events = []
  const results = await uploadMediaBatch(items, {
    upload: async (source) => {
      calls.push(source.name)
      throw new ApiError(401, 'unauthorized', 'Authentication required.')
    },
    onState: (item, status, error) => events.push([item.file.name, status, error]),
  })

  assert.ok(calls.length > 0 && calls.length <= 3)
  assert.equal(new Set(calls).size, calls.length)
  assert.equal(results.length, items.length)
  assert.ok(results.every((result) => result.error?.status === 401 && !result.media))
  assert.deepEqual(
    events.filter(([, status]) => status === 'error').map(([name]) => name).sort(),
    items.map((item) => item.file.name).sort(),
  )
})

test('Product Media stages selected files with stable keys, persists drafts, cleans previews, and has no preset picker', async () => {
  const source = await readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /\buploadImage\b|preset (?:photo|image)|mock photo library/i)
  assert.match(source, /releaseProductMedia\(\[pending\]\)/)
  assert.match(source, /releaseProductMedia\(media\.pending\)/)
  assert.match(source, /mediaPreviews\.current\.forEach\(\(src\) => URL\.revokeObjectURL\(src\)\)/)
  assert.match(source, /const clientImageKey = crypto\.randomUUID\(\)/)
  assert.match(source, /stagedImageKey: clientImageKey/)
  assert.match(source, /uploadProductSaveImage\(key, image\)/)
  assert.match(source, /commitProductSaveOperation\(key, payload\)/)
  assert.match(source, /readProductDraft\(draftScope\)/)
  assert.match(source, /\{room > 0 && \(/)
  assert.doesNotMatch(source, /dangerouslySetInnerHTML|innerHTML\s*=/)
  assert.match(source, /media\.pending\.find\(\(item\) => item\.clientImageKey === target\.stagedImageKey\)/)
  assert.match(source, /const images = form\.images\.filter\(\(_, i\) => i !== index\)/)
})
