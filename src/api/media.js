import { ApiError, apiRequest } from './client.js'

export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']
const UPLOAD_CONCURRENCY = 3

export const uploadMedia = (file) =>
  apiRequest('/admin/media', {
    method: 'POST',
    headers: {
      'Content-Type': file.type,
      'X-File-Name': file.name,
    },
    rawBody: file,
  })

export function mediaUploadMessage(error) {
  return error instanceof ApiError && error.message
    ? error.message
    : 'The image could not be uploaded. Check your connection and try again.'
}

export async function uploadMediaBatch(items, { upload = uploadMedia, onState = () => {} } = {}) {
  const results = Array(items.length)
  let next = 0
  let authError = null

  async function worker() {
    while (!authError && next < items.length) {
      const index = next++
      const item = items[index]
      onState(item, 'uploading', '')
      try {
        const { media } = await upload(item.file)
        results[index] = { item, media }
        onState(item, 'uploaded', '')
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) authError ??= error
        const message = mediaUploadMessage(error)
        results[index] = { item, error, message }
        onState(item, 'error', message)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, items.length) }, worker))
  if (authError) {
    const message = mediaUploadMessage(authError)
    items.forEach((item, index) => {
      if (results[index]) return
      results[index] = { item, error: authError, message }
      onState(item, 'error', message)
    })
  }
  return results
}
