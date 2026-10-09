import { constants } from 'node:fs'
import { lstat, mkdir, open, rm } from 'node:fs/promises'
import path from 'node:path'

export const MEDIA_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png|webp)$/

export function validMediaKey(key) {
  return typeof key === 'string' && MEDIA_KEY_PATTERN.test(key)
}

export function createLocalMediaStorage(directory) {
  const root = path.resolve(directory)
  const filePath = (key) => {
    if (!validMediaKey(key)) throw new TypeError('Invalid media storage key.')
    const target = path.resolve(root, key)
    if (path.dirname(target) !== root) throw new TypeError('Media path escaped its storage directory.')
    return target
  }

  return Object.freeze({
    root,
    async write(key, bytes) {
      await mkdir(root, { recursive: true })
      const target = filePath(key)
      let handle
      let created = false
      try {
        handle = await open(target, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
        created = true
        await handle.writeFile(bytes)
        await handle.close()
        handle = null
      } catch (error) {
        await handle?.close().catch(() => {})
        if (created) await rm(target, { force: true }).catch(() => {})
        throw error
      }
    },
    async open(key) {
      const target = filePath(key)
      const pathDetails = await lstat(target)
      if (!pathDetails.isFile()) throw new Error('Media storage object is not a regular file.')
      const handle = await open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
      try {
        const details = await handle.stat()
        if (!details.isFile() || details.dev !== pathDetails.dev || details.ino !== pathDetails.ino) {
          throw new Error('Media storage object changed while opening.')
        }
        return { stream: handle.createReadStream(), byteSize: details.size }
      } catch (error) {
        await handle.close().catch(() => {})
        throw error
      }
    },
    async delete(key) {
      await rm(filePath(key), { force: true })
    },
  })
}
