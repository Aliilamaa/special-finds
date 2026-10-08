export async function findAdminByEmail(db, email) {
  const result = await db.query(
    `SELECT id, username, email, name, password_hash, is_enabled
     FROM admins
     WHERE lower(email) = $1`,
    [email],
  )
  return result.rows[0] ?? null
}

export async function findAdminByUsername(db, username) {
  const result = await db.query(
    `SELECT id, username, email, name, password_hash, is_enabled
     FROM admins
     WHERE lower(username) = $1`,
    [username],
  )
  return result.rows[0] ?? null
}

export async function findAdminByIdForUpdate(db, id) {
  const result = await db.query(
    `SELECT id, username, email, name, password_hash, is_enabled
     FROM admins
     WHERE id = $1
     FOR UPDATE`,
    [id],
  )
  return result.rows[0] ?? null
}

export async function createAdmin(db, { username, email, name, passwordHash }) {
  const result = await db.query(
    `INSERT INTO admins (username, email, name, password_hash)
     VALUES ($1, $2, $3, $4)
     RETURNING id, username, email, name`,
    [username, email, name, passwordHash],
  )
  return result.rows[0]
}

export async function updateAdmin(db, id, { username, email, name, passwordHash }) {
  const result = await db.query(
    `UPDATE admins
     SET username = $2, email = $3, name = $4, password_hash = $5, is_enabled = true
     WHERE id = $1
     RETURNING id, username, email, name`,
    [id, username, email, name, passwordHash],
  )
  return result.rows[0]
}

export async function updateLastLogin(db, id) {
  await db.query('UPDATE admins SET last_login_at = clock_timestamp() WHERE id = $1', [id])
}
