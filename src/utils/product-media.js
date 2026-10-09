import { ACTIVE_IMAGES_PER_PRODUCT, MAX_UPLOAD_BYTES } from '../../shared/limits.js'

export const PRODUCT_MEDIA_TYPES = Object.freeze(['image/jpeg', 'image/png', 'image/webp'])
export const MAX_PRODUCT_IMAGES = ACTIVE_IMAGES_PER_PRODUCT
export const MAX_MEDIA_BYTES = MAX_UPLOAD_BYTES

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const PRODUCT_MEDIA_NAME = /\.(?:jpe?g|png|webp)$/i

export function selectProductMedia(files, room, objectUrls = URL) {
  const refused = []
  const valid = []
  for (const file of files) {
    if (!PRODUCT_MEDIA_TYPES.includes(file.type) || !PRODUCT_MEDIA_NAME.test(file.name)) {
      refused.push(`${file.name}: choose a JPEG, PNG, or WebP file.`)
    }
    else if (file.size > MAX_MEDIA_BYTES) refused.push(`${file.name} is larger than 3 MB.`)
    else valid.push(file)
  }

  const kept = valid.slice(0, Math.max(room, 0))
  if (valid.length > kept.length) {
    refused.push(`${plural(valid.length - kept.length, 'image')} not added: a product can have up to ${MAX_PRODUCT_IMAGES} active images.`)
  }
  return {
    pending: kept.map((file) => ({ file, src: objectUrls.createObjectURL(file), status: 'pending', error: '' })),
    refused,
  }
}

export function releaseProductMedia(items, objectUrls = URL) {
  items.forEach((item) => objectUrls.revokeObjectURL(item.src))
}

export function mergeUploadedProductMedia(images, results, alt) {
  const added = results.flatMap(({ media }) =>
    media ? [{ id: media.id, src: media.url, fileName: media.fileName, alt }] : [],
  )
  return { images: [...images, ...added], added }
}

export function summarizeMediaUpload(results) {
  const uploaded = results.filter((result) => result.media).length
  const failed = results.length - uploaded
  if (uploaded && failed) {
    return { tone: 'warning', text: `${plural(uploaded, 'image')} uploaded. ${plural(failed, 'image')} failed and can be retried.` }
  }
  if (failed) return { tone: 'error', text: `${plural(failed, 'image')} failed. Retry below.` }
  return uploaded ? { tone: 'success', text: `${plural(uploaded, 'image')} uploaded.` } : null
}
