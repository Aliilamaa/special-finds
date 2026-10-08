export async function findLatestContent(db) {
  const result = await db.query(
    `SELECT DISTINCT ON (section)
            section, version, is_enabled, title, body, published_at
     FROM content_versions
     ORDER BY section, version DESC`,
  )
  return result.rows
}

export async function lockContentSection(db, section) {
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtext('special-finds-content'), hashtext($1))",
    [section],
  )
}

export async function findLatestVersion(db, section) {
  const result = await db.query(
    `SELECT version
     FROM content_versions
     WHERE section = $1
     ORDER BY version DESC
     LIMIT 1`,
    [section],
  )
  return result.rows[0]?.version ?? 0
}

export async function insertContentVersion(db, { section, version, isEnabled, title, body, adminId }) {
  const result = await db.query(
    `INSERT INTO content_versions (section, version, is_enabled, title, body, published_at, admin_id)
     VALUES ($1, $2, $3, $4, $5, clock_timestamp(), $6)
     RETURNING section, version, is_enabled, title, body, published_at`,
    [section, version, isEnabled, title, body, adminId],
  )
  return result.rows[0]
}
