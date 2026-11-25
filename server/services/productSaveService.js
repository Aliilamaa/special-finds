import { createHash, randomUUID } from 'node:crypto'
import { withTransaction } from '../db/pool.js'
import { insertMediaFile } from '../repositories/mediaRepository.js'
import { processImage, safeFilename } from './mediaService.js'
import { HttpError } from '../utils/http-error.js'

const CLEANUP_GRACE_MS = 15 * 60_000
const STORAGE_TIMEOUT_MS = 2 * 60_000
const MAX_STAGED_IMAGES = 8
const MAX_OPEN_OPERATIONS_PER_ADMIN = 5
const CLEANUP_BATCH = 25
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const conflict = (code, message, details) => new HttpError(409, code, message, details ? { details } : undefined)
const unavailable = () => new HttpError(503, 'staging_storage_unavailable', 'Private image staging is not configured.')
const operationNotFound = () => new HttpError(404, 'save_operation_not_found', 'Save operation not found.')
const operationExpired = () => new HttpError(410, 'save_operation_expired', 'This save operation expired. Start a new save and select its images again.')

function storageKey(extension) { return `${randomUUID()}.${extension}` }

async function readStored(storage, key) {
  const object = await storage.open(key)
  const chunks = []
  let byteSize = 0
  for await (const chunk of object.stream) {
    byteSize += chunk.length
    chunks.push(chunk)
  }
  return { bytes: Buffer.concat(chunks), byteSize }
}

async function writeImmutable(storage, key, bytes, contentType, expectedHash, timeoutMs) {
  try {
    await storage.write(key, bytes, { contentType, signal: AbortSignal.timeout(timeoutMs) })
  } catch (error) {
    try {
      const existing = await readStored(storage, key)
      if (existing.byteSize === bytes.length && sha256(existing.bytes) === expectedHash) return
    } catch {
      // No complete matching object exists; preserve the original write failure.
    }
    throw error
  }
}

function checkOwner(operation, adminId) {
  if (!operation || String(operation.admin_id) !== String(adminId)) throw operationNotFound()
}

function operationDto(operation, images = []) {
  return {
    key: operation.operation_key,
    type: operation.operation_type,
    state: operation.state,
    productId: operation.result_product_id == null ? null : String(operation.result_product_id),
    expectedRevision: operation.expected_revision ?? null,
    expiresAt: operation.expires_at,
    images: images.map((row) => ({ key: row.client_image_key, state: row.state })),
  }
}

function normalizedProductHash(product, expectedRevision) {
  return sha256(Buffer.from(JSON.stringify({ product, expectedRevision: expectedRevision ?? null })))
}

function stageReferences(product) {
  const refs = []
  const seen = new Set()
  for (const [index, item] of product.media.entries()) {
    if (!item.stagedImageKey) continue
    if (item.id != null || item.mediaId != null || item.key !== item.stagedImageKey) {
      throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', {
        fields: { [`media.${index}`]: 'A staged image must use its temporary key as the gallery key and have no permanent ID.' },
      })
    }
    if (seen.has(item.stagedImageKey)) {
      throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', {
        fields: { [`media.${index}.stagedImageKey`]: 'Each staged image may be added to the gallery once.' },
      })
    }
    seen.add(item.stagedImageKey)
    refs.push(item.stagedImageKey)
  }
  return refs
}

export function createProductSaveService({ db, productService, stagingStorage, publicStorage, logger = console, clock = () => Date.now(), storageTimeoutMs = STORAGE_TIMEOUT_MS }) {
  // In-flight I/O stays pinned until its DB fence is finalized. This closes the same-process race where cleanup could
  // delete an object while a bounded upload is still writing it. The durable lease/grace handles process restarts.
  const activeStorageAttempts = new Set()
  async function loadOwnedOperation(client, operationKey, adminId, { lock = false } = {}) {
    const result = await client.query(
      `SELECT * FROM product_save_operations WHERE operation_key=$1${lock ? ' FOR UPDATE' : ''}`,
      [operationKey],
    )
    const operation = result.rows[0]
    checkOwner(operation, adminId)
    return operation
  }

  function requireStorage() {
    if (!stagingStorage || !publicStorage) throw unavailable()
  }

  async function publishCommittedImage(operationKey, image) {
    if (activeStorageAttempts.has(image.attemptKey)) throw new HttpError(409, 'save_in_progress', 'This Product save is already finishing. Retry Save Product.', { retryAfter: 3 })
    activeStorageAttempts.add(image.attemptKey)
    try {
      const staged = await readStored(stagingStorage, image.quarantine_storage_key)
      if (staged.byteSize !== Number(image.byte_size) || sha256(staged.bytes) !== image.source_sha256) {
        throw new HttpError(500, 'staged_image_corrupt', 'A staged image failed its integrity check.')
      }
      await writeImmutable(publicStorage, image.publicKey, staged.bytes, image.content_type, image.source_sha256, storageTimeoutMs)
      const finalized = await withTransaction(db, async (client) => {
        const linked = await client.query(
          `SELECT attempt.attempt_key FROM product_save_storage_attempts attempt
             JOIN product_save_stage_media stage USING(operation_key,client_image_key)
             JOIN product_save_operations operation USING(operation_key)
             JOIN media_files media ON media.id=stage.media_file_id
            WHERE attempt.attempt_key=$1 AND attempt.operation_key=$2 AND attempt.fence_token=$3
              AND attempt.state='writing' AND operation.state='completed' AND stage.state='attached'
              AND stage.published_storage_key=attempt.storage_key AND media.storage_key=attempt.storage_key
            FOR UPDATE OF attempt`,
          [image.attemptKey, operationKey, image.fence],
        )
        if (!linked.rowCount) return false
        await client.query('DELETE FROM product_save_storage_attempts WHERE attempt_key=$1', [image.attemptKey])
        return true
      })
      if (!finalized) throw conflict('stale_promotion', 'This image publication was superseded. Retry Save Product.')
    } finally {
      activeStorageAttempts.delete(image.attemptKey)
    }
  }

  async function pendingPromotions(operationKey, adminId, keys) {
    if (!keys.length) return []
    return (await db.query(
      `SELECT stage.quarantine_storage_key,stage.byte_size,stage.content_type,stage.source_sha256,
              stage.published_storage_key AS public_key,attempt.fence_token AS fence,
              attempt.attempt_key,attempt.storage_key
         FROM product_save_operations operation
         JOIN product_save_stage_media stage USING(operation_key)
         JOIN product_save_storage_attempts attempt USING(operation_key,client_image_key)
         JOIN media_files media ON media.id=stage.media_file_id AND media.storage_key=attempt.storage_key
        WHERE operation.operation_key=$1 AND operation.admin_id=$2 AND operation.state='completed'
          AND stage.client_image_key=ANY($3::uuid[]) AND stage.state='attached'
          AND attempt.purpose='public_promotion' AND attempt.state='writing'
          AND attempt.storage_key=stage.published_storage_key`,
      [operationKey, adminId, keys],
    )).rows.map((row) => ({ ...row, publicKey: row.public_key, attemptKey: row.attempt_key }))
  }

  async function updateActivity(client, operationKey) {
    await client.query(
      `UPDATE product_save_operations SET last_activity_at=now(), expires_at=LEAST(created_at + interval '7 days', now() + interval '24 hours')
       WHERE operation_key=$1 AND state='open'`,
      [operationKey],
    )
  }

  return Object.freeze({
    async open({ operationKey, adminId, productId = null, expectedRevision = null }) {
      const type = productId == null ? 'create' : 'edit'
      return withTransaction(db, async (client) => {
        const owner = (await client.query('SELECT id FROM admins WHERE id=$1 AND is_enabled=true FOR UPDATE', [adminId])).rows[0]
        if (!owner) throw operationNotFound()
        let operation = (await client.query('SELECT * FROM product_save_operations WHERE operation_key=$1 FOR UPDATE', [operationKey])).rows[0]
        if (!operation) {
          const active = Number((await client.query("SELECT count(*)::int AS count FROM product_save_operations WHERE admin_id=$1 AND state='open' AND expires_at>now()", [adminId])).rows[0].count)
          if (active >= MAX_OPEN_OPERATIONS_PER_ADMIN) throw new HttpError(429, 'too_many_save_operations', 'Finish or discard an open Product save before starting another.')
          if (type === 'edit') {
            const product = (await client.query('SELECT id, updated_at::text AS revision FROM products WHERE id=$1 FOR UPDATE', [productId])).rows[0]
            if (!product) throw new HttpError(404, 'product_not_found', 'Product not found.')
            if (product.revision !== expectedRevision) throw conflict('product_changed', 'This Product changed after you opened it. Review the latest version before saving your draft.', { revision: product.revision })
          }
          operation = (await client.query(
            `INSERT INTO product_save_operations (operation_key,admin_id,operation_type,target_product_id,expected_revision,expires_at)
             VALUES ($1,$2,$3,$4,$5,now()+interval '24 hours') RETURNING *`,
            [operationKey, adminId, type, productId, expectedRevision],
          )).rows[0]
        } else {
          checkOwner(operation, adminId)
          if (operation.operation_type !== type || (type === 'edit' && (String(operation.target_product_id) !== String(productId) || operation.expected_revision !== expectedRevision))) {
            throw conflict('save_operation_conflict', 'This save operation key is already bound to different product details.')
          }
          if (operation.state === 'expired') throw operationExpired()
          if (operation.state === 'completed' && operation.result_product_id == null) {
            throw new HttpError(410, 'product_deleted', 'The product from this completed save was deleted.')
          }
          if (operation.state === 'open') await updateActivity(client, operationKey)
        }
        const images = (await client.query(
          'SELECT client_image_key,state FROM product_save_stage_media WHERE operation_key=$1 ORDER BY created_at,client_image_key',
          [operationKey],
        )).rows
        return { operation: operationDto(operation, images) }
      })
    },

    async rebase({ operationKey, adminId, expectedRevision }) {
      return withTransaction(db, async (client) => {
        const operation = await loadOwnedOperation(client, operationKey, adminId, { lock: true })
        if (operation.operation_type !== 'edit' || operation.state !== 'open') throw conflict('save_operation_closed', 'This edit can no longer be rebased.')
        const product = (await client.query('SELECT id,updated_at::text AS revision FROM products WHERE id=$1 FOR UPDATE', [operation.target_product_id])).rows[0]
        if (!product) throw new HttpError(404, 'product_not_found', 'Product not found.')
        if (product.revision !== expectedRevision) throw conflict('product_changed', 'The Product changed again. Review the latest version before retrying.', { revision: product.revision })
        await client.query(
          `UPDATE product_save_operations SET expected_revision=$2,last_activity_at=now(),expires_at=LEAST(created_at+interval '7 days',now()+interval '24 hours')
           WHERE operation_key=$1`,
          [operationKey, expectedRevision],
        )
        return { operation: { ...operationDto(operation), expectedRevision } }
      })
    },

    async status({ operationKey, adminId }) {
      const operation = await loadOwnedOperation(db, operationKey, adminId)
      const images = (await db.query(
        'SELECT client_image_key,state FROM product_save_stage_media WHERE operation_key=$1 ORDER BY created_at,client_image_key',
        [operationKey],
      )).rows
      const result = { operation: operationDto(operation, images) }
      if (operation.state === 'completed' && operation.result_product_id == null) {
        throw new HttpError(410, 'product_deleted', 'The product from this completed save was deleted.')
      }
      if (operation.state === 'completed') result.product = await productService.get(String(operation.result_product_id))
      return result
    },

    async stageImage({ operationKey, clientImageKey, adminId, bytes, fileName }) {
      requireStorage()
      if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(422, 'invalid_media', 'Upload image bytes in the request body.')
      const prepared = await processImage(bytes)
      const digest = sha256(prepared.bytes)
      const originalFilename = safeFilename(fileName, prepared.extension)
      const currentTime = clock()
      const fence = randomUUID()
      const attemptKey = randomUUID()
      const quarantineKey = storageKey(prepared.extension)

      let reservation
      try {
        reservation = await withTransaction(db, async (client) => {
        const operation = await loadOwnedOperation(client, operationKey, adminId, { lock: true })
        if (operation.state === 'completed') throw conflict('save_operation_completed', 'This save operation is already complete.')
        if (operation.state !== 'open' || new Date(operation.expires_at).getTime() <= currentTime) throw operationExpired()
        const existing = (await client.query(
          'SELECT * FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2 FOR UPDATE',
          [operationKey, clientImageKey],
        )).rows[0]
        if (existing) {
          if (existing.source_sha256 !== digest) throw conflict('image_key_reused', 'This temporary image key already belongs to different image content.')
          if (existing.state === 'staged') return { ready: true }
          if (existing.state === 'promoting' && new Date(existing.upload_lease_until).getTime() > currentTime) throw new HttpError(409, 'image_in_progress', 'This image is already being saved.', { retryAfter: 3 })
          if (existing.state === 'promoting') return { ready: true }
          if (existing.state === 'attached') throw conflict('image_in_progress', 'This image is already saved.')
          if (existing.state === 'cleanup_pending') throw conflict('image_expired', 'This staged image is being cleaned up. Select it again to start a new upload.')
          if (new Date(existing.upload_lease_until).getTime() > currentTime) throw new HttpError(409, 'upload_in_progress', 'This image upload is still in progress.', { retryAfter: 3 })
          await client.query(
            `UPDATE product_save_stage_media SET quarantine_storage_key=$3,state='uploading',upload_fence=$4,upload_lease_until=now()+interval '3 minutes',
              content_type=$5,byte_size=$6,original_filename=$7 WHERE operation_key=$1 AND client_image_key=$2`,
            [operationKey, clientImageKey, quarantineKey, fence, prepared.contentType, prepared.bytes.length, originalFilename],
          )
        } else {
          const count = Number((await client.query("SELECT count(*)::int AS count FROM product_save_stage_media WHERE operation_key=$1 AND state<>'cleanup_pending'", [operationKey])).rows[0].count)
          if (count >= MAX_STAGED_IMAGES) throw new HttpError(422, 'too_many_images', 'A save operation can stage at most eight images.')
          await client.query(
            `INSERT INTO product_save_stage_media
              (operation_key,client_image_key,quarantine_storage_key,state,source_sha256,content_type,byte_size,original_filename,upload_fence,upload_lease_until)
             VALUES ($1,$2,$3,'uploading',$4,$5,$6,$7,$8,now()+interval '3 minutes')`,
            [operationKey, clientImageKey, quarantineKey, digest, prepared.contentType, prepared.bytes.length, originalFilename, fence],
          )
        }
        await client.query(
          `INSERT INTO product_save_storage_attempts
            (attempt_key,operation_key,client_image_key,purpose,storage_key,state,fence_token,lease_until)
           VALUES ($1,$2,$3,'quarantine_upload',$4,'writing',$5,now()+interval '3 minutes')`,
          [attemptKey, operationKey, clientImageKey, quarantineKey, fence],
        )
        await updateActivity(client, operationKey)
        activeStorageAttempts.add(attemptKey)
        return { ready: false }
        })
      } catch (error) {
        activeStorageAttempts.delete(attemptKey)
        throw error
      }
      if (reservation.ready) return { image: { key: clientImageKey, state: 'staged' } }

      let finalized
      try {
        await writeImmutable(stagingStorage, quarantineKey, prepared.bytes, prepared.contentType, digest, storageTimeoutMs)
        finalized = await withTransaction(db, async (client) => {
        const operation = await loadOwnedOperation(client, operationKey, adminId, { lock: true })
        const stage = (await client.query(
          'SELECT * FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2 FOR UPDATE',
          [operationKey, clientImageKey],
        )).rows[0]
        const attempt = (await client.query('SELECT * FROM product_save_storage_attempts WHERE attempt_key=$1 FOR UPDATE', [attemptKey])).rows[0]
        if (!stage || !attempt) return false
        if (operation.state !== 'open' || stage.upload_fence !== fence || new Date(stage.upload_lease_until).getTime() <= clock()) return false
        await client.query("UPDATE product_save_storage_attempts SET state='stored',stored_at=now() WHERE attempt_key=$1 AND fence_token=$2", [attemptKey, fence])
        await client.query("UPDATE product_save_stage_media SET state='staged',staged_at=COALESCE(staged_at,now()) WHERE operation_key=$1 AND client_image_key=$2", [operationKey, clientImageKey])
        await updateActivity(client, operationKey)
        return true
        })
      } finally {
        activeStorageAttempts.delete(attemptKey)
      }
      if (!finalized) throw conflict('stale_upload', 'This upload was superseded. Retry the image upload.')
      return { image: { key: clientImageKey, state: 'staged' } }
    },

    async preview({ operationKey, clientImageKey, adminId }) {
      requireStorage()
      return withTransaction(db, async (client) => {
        const operation = await loadOwnedOperation(client, operationKey, adminId)
        if (operation.state !== 'open') throw operationExpired()
        const stage = (await client.query(
          `SELECT * FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2 AND state='staged'`,
          [operationKey, clientImageKey],
        )).rows[0]
        if (!stage) throw new HttpError(404, 'staged_image_not_found', 'Staged image not found.')
        return { object: await stagingStorage.open(stage.quarantine_storage_key), contentType: stage.content_type, byteSize: Number(stage.byte_size) }
      })
    },

    async discardImage({ operationKey, clientImageKey, adminId }) {
      return withTransaction(db, async (client) => {
        const operation = await loadOwnedOperation(client, operationKey, adminId, { lock: true })
        if (operation.state !== 'open') throw conflict('save_operation_closed', 'This save operation is no longer open.')
        const stage = (await client.query(
          'SELECT * FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2 FOR UPDATE',
          [operationKey, clientImageKey],
        )).rows[0]
        if (!stage) return { removed: true }
        if (stage.state === 'promoting' && new Date(stage.upload_lease_until).getTime() > clock()) {
          throw new HttpError(409, 'image_in_progress', 'This image is currently being saved.', { retryAfter: 3 })
        }
        await client.query(
          `UPDATE product_save_stage_media SET state='cleanup_pending',upload_fence=gen_random_uuid(),upload_lease_until=now(),cleanup_fence=gen_random_uuid(),cleanup_lease_until=now()+interval '15 minutes'
           WHERE operation_key=$1 AND client_image_key=$2`,
          [operationKey, clientImageKey],
        )
        await updateActivity(client, operationKey)
        return { removed: true }
      })
    },

    async commit({ operationKey, adminId, product }) {
      requireStorage()
      const keys = stageReferences(product)
      if (keys.length > MAX_STAGED_IMAGES) throw new HttpError(422, 'too_many_images', 'A save operation can use at most eight staged images.')
      const initial = await loadOwnedOperation(db, operationKey, adminId)
      const requestHash = normalizedProductHash(product, initial.expected_revision)
      if (initial.state === 'expired') throw operationExpired()
      if (initial.state === 'completed') {
        if (initial.payload_sha256 !== requestHash) throw conflict('save_operation_conflict', 'This save operation was already completed with different product details.')
        if (initial.result_product_id == null) throw new HttpError(410, 'product_deleted', 'The product from this completed save was deleted.')
        for (const image of await pendingPromotions(operationKey, adminId, keys)) await publishCommittedImage(operationKey, image)
        return { operation: operationDto(initial), product: await productService.get(String(initial.result_product_id)) }
      }

      const claim = await withTransaction(db, async (client) => {
        const operation = await loadOwnedOperation(client, operationKey, adminId, { lock: true })
        if (operation.state === 'completed') {
          if (operation.payload_sha256 !== requestHash) throw conflict('save_operation_conflict', 'This save operation was already completed with different product details.')
          if (operation.result_product_id == null) throw new HttpError(410, 'product_deleted', 'The product from this completed save was deleted.')
          return { completed: true, operation, promoted: [] }
        }
        if (operation.state !== 'open' || new Date(operation.expires_at).getTime() <= clock()) throw operationExpired()
        if (operation.operation_type === 'edit') {
          const row = (await client.query('SELECT id,updated_at::text AS revision FROM products WHERE id=$1 FOR UPDATE', [operation.target_product_id])).rows[0]
          if (!row) throw new HttpError(404, 'product_not_found', 'Product not found.')
          if (row.revision !== operation.expected_revision) throw conflict('product_changed', 'This Product changed after you opened it. Review the latest version before saving your draft.', { revision: row.revision })
        }
        const stageRows = keys.length ? (await client.query(
          `SELECT * FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=ANY($2::uuid[]) ORDER BY client_image_key FOR UPDATE`,
          [operationKey, keys],
        )).rows : []
        if (stageRows.length !== keys.length || stageRows.some((row) => row.state !== 'staged' && row.state !== 'promoting')) {
          throw new HttpError(422, 'staged_image_missing', 'Upload every selected image before saving the Product.')
        }
        const promoted = []
        for (const row of stageRows) {
          if (row.state === 'promoting' && new Date(row.upload_lease_until).getTime() > clock()) {
            throw new HttpError(409, 'save_in_progress', 'This Product save is already in progress.', { retryAfter: 3 })
          }
          const fence = randomUUID()
          const attemptKey = randomUUID()
          const publicKey = storageKey(row.content_type === 'image/jpeg' ? 'jpg' : row.content_type.split('/')[1])
          await client.query(
            `UPDATE product_save_stage_media SET state='promoting',published_storage_key=$3,upload_fence=$4,upload_lease_until=now()+interval '3 minutes'
             WHERE operation_key=$1 AND client_image_key=$2`,
            [operationKey, row.client_image_key, publicKey, fence],
          )
          await client.query(
            `INSERT INTO product_save_storage_attempts (attempt_key,operation_key,client_image_key,purpose,storage_key,state,fence_token,lease_until)
             VALUES ($1,$2,$3,'public_promotion',$4,'writing',$5,now()+interval '3 minutes')`,
            [attemptKey, operationKey, row.client_image_key, publicKey, fence],
          )
          promoted.push({ ...row, publicKey, fence, attemptKey })
        }
        await updateActivity(client, operationKey)
        return { operation, promoted }
      })
      if (claim.completed) {
        for (const image of await pendingPromotions(operationKey, adminId, keys)) await publishCommittedImage(operationKey, image)
        return { operation: operationDto(claim.operation), product: await productService.get(String(claim.operation.result_product_id)) }
      }

      const productDto = await withTransaction(db, async (client) => {
        const operation = await loadOwnedOperation(client, operationKey, adminId, { lock: true })
        if (operation.state !== 'open' || new Date(operation.expires_at).getTime() <= clock()) throw operationExpired()
        const stageRows = keys.length ? (await client.query(
          `SELECT * FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=ANY($2::uuid[]) ORDER BY client_image_key FOR UPDATE`,
          [operationKey, keys],
        )).rows : []
        if (stageRows.length !== keys.length || stageRows.some((row) => row.state !== 'promoting' || new Date(row.upload_lease_until).getTime() <= clock())) {
          throw conflict('stale_promotion', 'This save attempt was superseded. Retry Save Product.')
        }
        const attemptRows = keys.length ? (await client.query(
          `SELECT attempt.* FROM product_save_storage_attempts attempt
             JOIN product_save_stage_media stage USING(operation_key,client_image_key)
            WHERE attempt.operation_key=$1 AND attempt.client_image_key=ANY($2::uuid[])
              AND attempt.purpose='public_promotion' AND attempt.state='writing'
              AND attempt.storage_key=stage.published_storage_key AND attempt.fence_token=stage.upload_fence
            FOR UPDATE OF attempt`,
          [operationKey, keys],
        )).rows : []
        if (attemptRows.length !== keys.length) throw conflict('staged_image_missing', 'A selected image is no longer ready to save.')
        const mediaIds = new Map()
        for (const stage of stageRows) {
          const media = await insertMediaFile(client, {
            storageKey: stage.published_storage_key,
            originalFilename: stage.original_filename,
            contentType: stage.content_type,
            byteSize: Number(stage.byte_size),
          })
          mediaIds.set(stage.client_image_key, String(media.id))
        }
        const resolved = {
          ...product,
          media: product.media.map((item) => item.stagedImageKey
            ? { ...item, mediaId: mediaIds.get(item.stagedImageKey), stagedImageKey: null }
            : item),
        }
        const saved = operation.operation_type === 'create'
          ? await productService.createInTransaction(client, resolved, adminId, operationKey)
          : await productService.updateInTransaction(client, String(operation.target_product_id), resolved, adminId, operation.expected_revision)
        const resultId = String(saved.id)
        await client.query(
          `UPDATE product_save_operations SET state='completed',payload_sha256=$2,result_product_id=$3,completed_at=now(),
             expires_at=CASE WHEN operation_type='create' THEN NULL ELSE now()+interval '30 days' END,last_activity_at=now()
           WHERE operation_key=$1`,
          [operationKey, requestHash, resultId],
        )
        for (const stage of stageRows) {
          await client.query(
            `UPDATE product_save_stage_media SET state='attached',media_file_id=$3,attached_at=now()
             WHERE operation_key=$1 AND client_image_key=$2`,
            [operationKey, stage.client_image_key, mediaIds.get(stage.client_image_key)],
          )
          // Keep the durable attempt until the public object is written after this transaction commits.
        }
        await client.query(
          `UPDATE product_save_stage_media SET state='cleanup_pending',upload_fence=gen_random_uuid(),upload_lease_until=now(),cleanup_fence=gen_random_uuid(),cleanup_lease_until=now()+interval '15 minutes'
           WHERE operation_key=$1 AND state IN ('uploading','staged','promoting') AND NOT (client_image_key=ANY($2::uuid[]))`,
          [operationKey, keys],
        )
        return saved
      })
      for (const image of claim.promoted) await publishCommittedImage(operationKey, image)
      return { operation: { key: operationKey, type: claim.operation.operation_type, state: 'completed', productId: productDto.id }, product: productDto }
    },

    async cleanup({ limit = CLEANUP_BATCH } = {}) {
      requireStorage()
      const bounded = Math.max(1, Math.min(CLEANUP_BATCH, Number.isInteger(limit) ? limit : CLEANUP_BATCH))
      const now = clock()
      await withTransaction(db, async (client) => {
        const expired = (await client.query(
          `SELECT operation_key FROM product_save_operations WHERE state='open' AND expires_at<=now()
           ORDER BY expires_at,operation_key LIMIT $1 FOR UPDATE SKIP LOCKED`,
          [bounded],
        )).rows
        for (const { operation_key: key } of expired) {
          await client.query("UPDATE product_save_operations SET state='expired' WHERE operation_key=$1 AND state='open'", [key])
          await client.query(
            `UPDATE product_save_stage_media SET state='cleanup_pending',upload_fence=gen_random_uuid(),upload_lease_until=now(),cleanup_fence=gen_random_uuid(),cleanup_lease_until=now()+interval '15 minutes'
             WHERE operation_key=$1 AND state<>'attached'`,
            [key],
          )
        }
      })

      const publicationRetries = await withTransaction(db, async (client) => {
        const pending = (await client.query(
          `SELECT attempt.attempt_key,attempt.operation_key,attempt.fence_token,attempt.storage_key,
                  stage.quarantine_storage_key,stage.byte_size,stage.content_type,stage.source_sha256,
                  stage.published_storage_key AS public_key
             FROM product_save_storage_attempts attempt
             JOIN product_save_operations operation USING(operation_key)
             JOIN product_save_stage_media stage USING(operation_key,client_image_key)
             JOIN media_files media ON media.id=stage.media_file_id AND media.storage_key=attempt.storage_key
            WHERE attempt.purpose='public_promotion' AND attempt.state='writing'
              AND attempt.lease_until < now()-interval '15 minutes'
              AND operation.state='completed' AND stage.state='attached'
              AND attempt.storage_key=stage.published_storage_key
            ORDER BY attempt.lease_until,attempt.attempt_key
            LIMIT $1 FOR UPDATE OF operation,stage,attempt SKIP LOCKED`,
          [bounded],
        )).rows
        for (const attempt of pending) {
          await client.query(
            "UPDATE product_save_storage_attempts SET lease_until=now()+interval '15 minutes' WHERE attempt_key=$1 AND fence_token=$2",
            [attempt.attempt_key, attempt.fence_token],
          )
        }
        return pending.map((attempt) => ({
          ...attempt, attemptKey: attempt.attempt_key, publicKey: attempt.public_key, fence: attempt.fence_token,
        }))
      })
      let promotionsCompleted = 0
      let failures = 0
      for (const image of publicationRetries) {
        try {
          await publishCommittedImage(image.operation_key, image)
          promotionsCompleted += 1
        } catch (error) {
          failures += 1
          logger.error({ event: 'staged_media_promotion_retry_failed', attempt: sha256(Buffer.from(image.attempt_key)).slice(0, 12), code: error?.code ?? 'unknown' })
          await db.query(
            `UPDATE product_save_storage_attempts SET lease_until=now()+interval '15 minutes'
             WHERE attempt_key=$1 AND fence_token=$2 AND state='writing'`,
            [image.attempt_key, image.fence],
          ).catch(() => {})
        }
      }

      const claims = await withTransaction(db, async (client) => {
        const candidates = (await client.query(
          `SELECT attempt.attempt_key,attempt.operation_key,attempt.client_image_key
             FROM product_save_storage_attempts attempt
             JOIN product_save_operations operation USING(operation_key)
             JOIN product_save_stage_media stage USING(operation_key,client_image_key)
            WHERE (attempt.state='cleanup_pending' AND (attempt.cleanup_lease_until IS NULL OR attempt.cleanup_lease_until<=now()))
               OR (attempt.state='writing' AND attempt.lease_until < now()-interval '15 minutes')
               OR (attempt.state='stored' AND (stage.state='cleanup_pending' OR operation.state='expired'
                    OR (operation.state='completed' AND attempt.purpose='quarantine_upload')
                    OR (operation.state='completed' AND attempt.purpose='public_promotion')))
            ORDER BY attempt.lease_until,attempt.attempt_key
            LIMIT $1 FOR UPDATE OF operation,stage,attempt SKIP LOCKED`,
          [bounded],
        )).rows
        const result = []
        for (const candidate of candidates) {
          if (activeStorageAttempts.has(candidate.attempt_key)) continue
          const stage = (await client.query('SELECT state FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2', [candidate.operation_key, candidate.client_image_key])).rows[0]
          const attempt = (await client.query('SELECT * FROM product_save_storage_attempts WHERE attempt_key=$1', [candidate.attempt_key])).rows[0]
          if (!stage || !attempt || attempt.state === 'attached') continue
          if (attempt.purpose === 'public_promotion') {
            const linked = await client.query('SELECT 1 FROM media_files WHERE storage_key=$1', [attempt.storage_key])
            if (linked.rowCount) {
              if (attempt.state === 'stored') await client.query("UPDATE product_save_storage_attempts SET state='attached',attached_at=COALESCE(attached_at,now()) WHERE attempt_key=$1", [attempt.attempt_key])
              continue
            }
            if (attempt.state === 'writing' && new Date(attempt.lease_until).getTime() > now - CLEANUP_GRACE_MS) continue
          }
          const cleanupFence = randomUUID()
          await client.query(
            `UPDATE product_save_storage_attempts SET state='cleanup_pending',cleanup_fence=$2,cleanup_lease_until=now()+interval '15 minutes'
             WHERE attempt_key=$1`,
            [attempt.attempt_key, cleanupFence],
          )
          result.push({ ...attempt, cleanup_fence: cleanupFence })
        }
        return result
      })

      let deleted = 0
      for (const attempt of claims) {
        const storage = attempt.purpose === 'public_promotion' ? publicStorage : stagingStorage
        try {
          if (attempt.purpose === 'public_promotion') {
            const referenced = await db.query('SELECT 1 FROM media_files WHERE storage_key=$1', [attempt.storage_key])
            if (referenced.rowCount) continue
          }
          await storage.delete(attempt.storage_key)
          await withTransaction(db, async (client) => {
            const current = (await client.query('SELECT * FROM product_save_storage_attempts WHERE attempt_key=$1 FOR UPDATE', [attempt.attempt_key])).rows[0]
            if (!current || current.cleanup_fence !== attempt.cleanup_fence || current.state !== 'cleanup_pending') return
            if (current.purpose === 'public_promotion' && (await client.query('SELECT 1 FROM media_files WHERE storage_key=$1', [current.storage_key])).rowCount) {
              await client.query("UPDATE product_save_storage_attempts SET state='attached',attached_at=COALESCE(attached_at,now()),cleanup_fence=NULL,cleanup_lease_until=NULL WHERE attempt_key=$1", [current.attempt_key])
              return
            }
            await client.query('DELETE FROM product_save_storage_attempts WHERE attempt_key=$1 AND cleanup_fence=$2', [current.attempt_key, attempt.cleanup_fence])
          })
          deleted += 1
        } catch (error) {
          failures += 1
          logger.error({ event: 'staged_media_cleanup_failed', attempt: sha256(Buffer.from(attempt.attempt_key)).slice(0, 12), code: error?.code ?? 'unknown' })
          await db.query(
            `UPDATE product_save_storage_attempts SET cleanup_lease_until=now()+interval '15 minutes'
             WHERE attempt_key=$1 AND cleanup_fence=$2 AND state='cleanup_pending'`,
            [attempt.attempt_key, attempt.cleanup_fence],
          ).catch(() => {})
        }
      }

      const remaining = await db.query(
        `SELECT stage.operation_key,stage.client_image_key FROM product_save_stage_media stage
         JOIN product_save_operations operation USING(operation_key)
         WHERE NOT EXISTS (SELECT 1 FROM product_save_storage_attempts attempt WHERE attempt.operation_key=stage.operation_key AND attempt.client_image_key=stage.client_image_key)
           AND (operation.state='expired' OR stage.state='cleanup_pending' OR (operation.state='completed' AND (operation.operation_type='edit' AND operation.expires_at<=now() OR stage.state='attached')))
         ORDER BY stage.updated_at LIMIT $1`,
        [bounded],
      )
      let stagesRemoved = 0
      for (const row of remaining.rows) {
        const deletedStage = await db.query(
          `DELETE FROM product_save_stage_media WHERE operation_key=$1 AND client_image_key=$2
             AND NOT EXISTS (SELECT 1 FROM product_save_storage_attempts WHERE operation_key=$1 AND client_image_key=$2)`,
          [row.operation_key, row.client_image_key],
        )
        stagesRemoved += deletedStage.rowCount
      }
      const operationsRemoved = await db.query(
        `WITH candidates AS (
           SELECT operation.operation_key FROM product_save_operations operation
            WHERE (operation.state='expired' OR (operation.state='completed' AND
                   ((operation.operation_type='edit' AND operation.expires_at<=now()) OR (operation.result_deleted_at IS NOT NULL AND operation.expires_at<=now()))))
              AND NOT EXISTS (SELECT 1 FROM product_save_stage_media stage WHERE stage.operation_key=operation.operation_key)
              AND NOT EXISTS (SELECT 1 FROM product_save_storage_attempts attempt WHERE attempt.operation_key=operation.operation_key)
            ORDER BY operation.expires_at,operation.operation_key LIMIT $1
         )
         DELETE FROM product_save_operations operation USING candidates
          WHERE operation.operation_key=candidates.operation_key RETURNING operation.operation_key`,
        [bounded],
      )
      const summary = { claims: claims.length, objectsDeleted: deleted, promotionsCompleted, stagesRemoved, operationsRemoved: operationsRemoved.rowCount, failures }
      logger.info({ event: 'staged_media_cleanup_completed', ...summary })
      return summary
    },
  })
}
