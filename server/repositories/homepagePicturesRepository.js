export async function findHomepagePictures(db) {
  return (await db.query(
    `SELECT picture.media_file_id, picture.position, picture.alt_text, media.storage_key
       FROM homepage_pictures picture
       JOIN media_files media ON media.id = picture.media_file_id
      ORDER BY picture.position, picture.media_file_id`,
  )).rows
}

export async function saveHomepagePictures(db, pictures) {
  const ids = pictures.map(({ mediaId }) => mediaId)
  if (ids.length) {
    const found = await db.query("SELECT id FROM media_files WHERE id = ANY($1::bigint[]) AND content_type IN ('image/jpeg','image/png','image/webp') FOR KEY SHARE", [ids])
    if (found.rowCount !== ids.length) return false
  }
  await db.query('DELETE FROM homepage_pictures')
  if (pictures.length) await db.query(
    `INSERT INTO homepage_pictures (media_file_id, position, alt_text)
     SELECT item.media_id, item.position, item.alt_text
       FROM unnest($1::bigint[], $2::int[], $3::text[]) AS item(media_id, position, alt_text)`,
    [ids, pictures.map(({ position }) => position), pictures.map(({ alt }) => alt)],
  )
  return true
}
