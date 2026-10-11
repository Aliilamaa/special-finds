import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { validMediaKey } from './localMediaStorage.js'

const CACHE_CONTROL = 'public, max-age=31536000, immutable'
const CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp'])

export function createR2Client(config) {
  return new S3Client({
    region: 'auto',
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  })
}

export function createR2MediaStorage({ client, bucketName, publicBaseUrl }) {
  if (!client?.send) throw new TypeError('R2 media storage requires an S3 client.')
  const url = (key) => {
    if (!validMediaKey(key)) throw new TypeError('Invalid media storage key.')
    return `${publicBaseUrl}/${key}`
  }

  return Object.freeze({
    publicBaseUrl,
    publicUrl: url,
    async write(key, bytes, { contentType } = {}) {
      url(key)
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw new TypeError('R2 media storage requires image bytes.')
      if (!CONTENT_TYPES.has(contentType)) throw new TypeError('Invalid media content type.')
      await client.send(new PutObjectCommand({
        Bucket: bucketName,
        Key: key,
        Body: bytes,
        ContentType: contentType,
        CacheControl: CACHE_CONTROL,
        IfNoneMatch: '*',
      }))
    },
    async open(key) {
      url(key)
      const object = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: key }))
      if (!object.Body || typeof object.Body.pipe !== 'function' || !Number.isSafeInteger(object.ContentLength) || object.ContentLength < 0) {
        object.Body?.destroy?.()
        throw new Error('R2 returned an invalid media object.')
      }
      return { stream: object.Body, byteSize: object.ContentLength }
    },
    async delete(key) {
      url(key)
      await client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: key }))
    },
  })
}

export { CACHE_CONTROL as R2_MEDIA_CACHE_CONTROL }
