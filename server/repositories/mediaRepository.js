export async function insertMediaFile(db, values) {
  const result = await db.query(
    `INSERT INTO media_files (storage_key, original_filename, content_type, byte_size)
     VALUES ($1, $2, $3, $4)
     RETURNING id, storage_key, original_filename, content_type, byte_size, created_at`,
    [values.storageKey, values.originalFilename, values.contentType, values.byteSize],
  )
  return result.rows[0]
}

export async function findMediaByStorageKey(db, storageKey) {
  const result = await db.query(
    `SELECT id, storage_key, original_filename, content_type, byte_size, created_at
     FROM media_files
     WHERE storage_key = $1`,
    [storageKey],
  )
  return result.rows[0] ?? null
}
