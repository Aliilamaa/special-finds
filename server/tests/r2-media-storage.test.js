import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3'
import { createR2Client, createR2MediaStorage, createR2PrivateMediaStorage, R2_MEDIA_CACHE_CONTROL } from '../storage/r2MediaStorage.js'

const KEY = '123e4567-e89b-42d3-a456-426614174000.webp'
const PUBLIC_BASE_URL = 'https://media.specialfindslb.com'

function fakeClient(handler = async () => ({})) {
  const calls = []
  return {
    calls,
    async send(command) {
      calls.push(command)
      return handler(command)
    },
  }
}

test('R2 client derives the fixed Cloudflare S3 endpoint from the account ID', async () => {
  const client = createR2Client({
    accountId: '0123456789abcdef0123456789abcdef',
    accessKeyId: 'TESTONLYACCESSKEY1234567890',
    secretAccessKey: 'test-only-secret-value-1234567890',
  })
  try {
    const endpoint = await client.config.endpoint()
    assert.equal(endpoint.protocol, 'https:')
    assert.equal(endpoint.hostname, '0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com')
    assert.equal(endpoint.path, '/')
  } finally {
    client.destroy()
  }
})

test('R2 writes sanitized bytes to the exact bucket/key with immutable public metadata', async () => {
  const client = fakeClient()
  const storage = createR2MediaStorage({ client, bucketName: 'special-finds-media', publicBaseUrl: PUBLIC_BASE_URL })
  const bytes = Buffer.from('sanitized-webp')
  await storage.write(KEY, bytes, { contentType: 'image/webp' })

  assert.equal(client.calls.length, 1)
  assert.ok(client.calls[0] instanceof PutObjectCommand)
  assert.deepEqual(client.calls[0].input, {
    Bucket: 'special-finds-media',
    Key: KEY,
    Body: bytes,
    ContentType: 'image/webp',
    CacheControl: R2_MEDIA_CACHE_CONTROL,
    IfNoneMatch: '*',
  })
  assert.equal(storage.publicUrl(KEY), `${PUBLIC_BASE_URL}/${KEY}`)
})

test('R2 reads and deletes only opaque media keys through the injected client', async () => {
  const body = Readable.from(Buffer.from('image'))
  const client = fakeClient(async (command) => command instanceof GetObjectCommand
    ? { Body: body, ContentLength: 5 }
    : {})
  const storage = createR2MediaStorage({ client, bucketName: 'special-finds-media', publicBaseUrl: PUBLIC_BASE_URL })

  assert.deepEqual(await storage.open(KEY), { stream: body, byteSize: 5 })
  await storage.delete(KEY)
  assert.ok(client.calls[0] instanceof GetObjectCommand)
  assert.deepEqual(client.calls[0].input, { Bucket: 'special-finds-media', Key: KEY })
  assert.ok(client.calls[1] instanceof DeleteObjectCommand)
  assert.deepEqual(client.calls[1].input, { Bucket: 'special-finds-media', Key: KEY })
  for (const unsafe of ['../../secret.webp', 'photo.webp', `${KEY}/other`]) {
    await assert.rejects(() => storage.write(unsafe, Buffer.from('x'), { contentType: 'image/webp' }), /Invalid media storage key/)
  }
})

test('private R2 staging has no public URL or public cache metadata and restricts operations to opaque keys', async () => {
  const body = Readable.from(Buffer.from('private-image'))
  const client = fakeClient(async (command) => command instanceof GetObjectCommand ? { Body: body, ContentLength: 13 } : {})
  const storage = createR2PrivateMediaStorage({ client, bucketName: 'special-finds-private-stage' })
  const bytes = Buffer.from('sanitized-image')
  await storage.write(KEY, bytes, { contentType: 'image/webp' })
  assert.deepEqual(client.calls[0].input, {
    Bucket: 'special-finds-private-stage', Key: KEY, Body: bytes, ContentType: 'image/webp', IfNoneMatch: '*',
  })
  assert.equal('publicUrl' in storage, false)
  assert.equal('publicBaseUrl' in storage, false)
  assert.deepEqual(await storage.open(KEY), { stream: body, byteSize: 13 })
  await storage.delete(KEY)
  assert.ok(client.calls[1] instanceof GetObjectCommand)
  assert.ok(client.calls[2] instanceof DeleteObjectCommand)
  for (const unsafe of ['../../secret.webp', 'photo.webp', `${KEY}/other`]) {
    await assert.rejects(() => storage.write(unsafe, bytes, { contentType: 'image/webp' }), /Invalid media storage key/)
    await assert.rejects(() => storage.open(unsafe), /Invalid media storage key/)
    await assert.rejects(() => storage.delete(unsafe), /Invalid media storage key/)
  }
  assert.equal(client.calls.length, 3)
})

test('R2 failures propagate and invalid content is rejected before another operation', async () => {
  const secret = 'test-only-secret-value-1234567890'
  const client = fakeClient(async () => {
    const error = new Error(`provider failure ${secret}`)
    error.code = 'AccessDenied'
    throw error
  })
  const storage = createR2MediaStorage({ client, bucketName: 'special-finds-media', publicBaseUrl: PUBLIC_BASE_URL })
  await assert.rejects(() => storage.write(KEY, Buffer.from('clean'), { contentType: 'image/jpeg' }), /provider failure/)
  assert.equal(client.calls.length, 1)
  await assert.rejects(() => storage.write(KEY, Buffer.from('clean'), { contentType: 'text/html' }), /Invalid media content type/)
  assert.equal(client.calls.length, 1)
})
