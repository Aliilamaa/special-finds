import { randomUUID } from 'node:crypto'
import path from 'node:path'
import sharp from 'sharp'
import { MAX_UPLOAD_BYTES } from '../../shared/limits.js'
import { findMediaByStorageKey, insertMediaFile } from '../repositories/mediaRepository.js'
import { validMediaKey } from '../storage/localMediaStorage.js'
import { HttpError } from '../utils/http-error.js'

const FORMATS = Object.freeze({
  jpeg: { extension: 'jpg', contentType: 'image/jpeg' },
  png: { extension: 'png', contentType: 'image/png' },
  webp: { extension: 'webp', contentType: 'image/webp' },
})
const MAX_INPUT_PIXELS = 40_000_000
// Longest stored edge: the PDP gallery is at most 448 CSS px wide (4:5), so 1600 covers ~3x screens.
// Phone originals (4000 px+) would otherwise reach every product card and Admin thumbnail as-is.
export const MAX_IMAGE_EDGE = 1600

function invalidImage(message = 'Upload a valid JPEG, PNG, or WebP image.') {
  return new HttpError(415, 'unsupported_media_type', message)
}

export function safeFilename(value, extension) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new HttpError(422, 'validation_error', 'The request contains invalid file metadata.', {
      fields: { fileName: 'Send the original filename in X-File-Name.' },
    })
  }
  const base = path.win32.basename(value.replaceAll('/', '\\'))
  // Informational filenames cannot retain terminal/HTTP control characters.
  // eslint-disable-next-line no-control-regex
  const clean = Array.from(base.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, 255).join('')
  return clean || `upload.${extension}`
}

export async function processImage(source) {
  let metadata
  try {
    metadata = await sharp(source, { animated: true, limitInputPixels: MAX_INPUT_PIXELS }).metadata()
  } catch {
    throw invalidImage()
  }
  const format = FORMATS[metadata.format]
  if (!format) throw invalidImage()
  if ((metadata.pages ?? 1) !== 1) throw invalidImage('Animated or multi-page images are not supported.')

  let pipeline = sharp(source, { limitInputPixels: MAX_INPUT_PIXELS }).rotate()
    .resize({ width: MAX_IMAGE_EDGE, height: MAX_IMAGE_EDGE, fit: 'inside', withoutEnlargement: true })
  if (metadata.format === 'jpeg') pipeline = pipeline.jpeg({ quality: 88, mozjpeg: true })
  if (metadata.format === 'png') pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true })
  if (metadata.format === 'webp') pipeline = pipeline.webp({ quality: 88, effort: 4 })
  try {
    return { bytes: await pipeline.toBuffer(), ...format }
  } catch {
    throw invalidImage()
  }
}

function mediaDto(row, baseUrl) {
  return {
    id: String(row.id),
    url: `${baseUrl}/${row.storage_key}`,
    fileName: row.original_filename,
    contentType: row.content_type,
    byteSize: Number(row.byte_size),
  }
}

export function createMediaService({ db, storage, baseUrl, logger = console }) {
  return Object.freeze({
    async upload({ bytes, fileName }) {
      if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
        throw new HttpError(422, 'invalid_media', 'Upload image bytes in the request body.')
      }
      if (bytes.length > MAX_UPLOAD_BYTES) {
        throw new HttpError(413, 'payload_too_large', 'The uploaded image exceeds the 3 MB limit.')
      }
      const processed = await processImage(bytes)
      const originalFilename = safeFilename(fileName, processed.extension)
      const storageKey = `${randomUUID()}.${processed.extension}`
      let written = false
      try {
        await storage.write(storageKey, processed.bytes, { contentType: processed.contentType })
        written = true
        const row = await insertMediaFile(db, {
          storageKey,
          originalFilename,
          contentType: processed.contentType,
          byteSize: processed.bytes.length,
        })
        return mediaDto(row, baseUrl)
      } catch (error) {
        if (written) {
          try {
            await storage.delete(storageKey)
          } catch (cleanupError) {
            logger.error({ event: 'media_cleanup_failed', storageKey, code: cleanupError?.code ?? 'unknown' })
          }
        }
        throw error
      }
    },
    async find(storageKey) {
      if (!validMediaKey(storageKey)) return null
      const row = await findMediaByStorageKey(db, storageKey)
      if (!row) return null
      return {
        contentType: row.content_type,
        byteSize: Number(row.byte_size),
        storageKey: row.storage_key,
      }
    },
  })
}
