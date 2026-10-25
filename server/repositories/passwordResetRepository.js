export async function replacePasswordReset(db, adminId, tokenHash, lifetimeMinutes) {
  await db.query('DELETE FROM admin_password_resets WHERE admin_id = $1 OR expires_at <= clock_timestamp()', [adminId])
  return (await db.query(
    `INSERT INTO admin_password_resets (admin_id, token_hash, expires_at)
     VALUES ($1, $2, clock_timestamp() + ($3 * interval '1 minute'))
     RETURNING id`,
    [adminId, tokenHash, lifetimeMinutes],
  )).rows[0]
}

export async function deletePasswordReset(db, id) {
  await db.query('DELETE FROM admin_password_resets WHERE id = $1', [id])
}

export async function consumePasswordReset(db, tokenHash) {
  return (await db.query(
    `UPDATE admin_password_resets
     SET used_at = clock_timestamp()
     WHERE token_hash = $1
       AND used_at IS NULL
       AND expires_at > clock_timestamp()
     RETURNING admin_id`,
    [tokenHash],
  )).rows[0] ?? null
}

// A read-only check, so a guessed token is refused before any password hashing; consumePasswordReset still decides.
export async function findUsablePasswordReset(db, tokenHash) {
  return (await db.query(
    'SELECT admin_id FROM admin_password_resets WHERE token_hash = $1 AND used_at IS NULL AND expires_at > clock_timestamp()',
    [tokenHash],
  )).rows[0] ?? null
}

export async function deletePasswordResetsForAdmin(db, adminId) {
  await db.query('DELETE FROM admin_password_resets WHERE admin_id = $1', [adminId])
}

// Reset requests this Admin made in the last hour, the current one included (each is a security event).
export async function countRecentResetRequests(db, adminId) {
  const result = await db.query(
    `SELECT count(*)::int AS n FROM security_events
     WHERE event = 'password_reset_requested' AND admin_id = $1 AND occurred_at > clock_timestamp() - interval '1 hour'`,
    [adminId],
  )
  return result.rows[0].n
}
