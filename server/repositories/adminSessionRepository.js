import {
  SESSION_HARD_LIFETIME_SECONDS,
  SESSION_IDLE_LIFETIME_SECONDS,
  SESSION_REFRESH_MINUTES,
} from '../security/session.js'

export async function createAdminSession(db, adminId, tokenHash) {
  await db.query(
    `INSERT INTO admin_sessions (admin_id, token_hash, last_seen_at, expires_at)
     VALUES ($1, $2, clock_timestamp(), clock_timestamp() + ($3 * interval '1 second'))`,
    [adminId, tokenHash, SESSION_HARD_LIFETIME_SECONDS],
  )
}

export async function deleteSessionByHash(db, tokenHash) {
  if (tokenHash) await db.query('DELETE FROM admin_sessions WHERE token_hash = $1', [tokenHash])
}

export async function deleteSessionsForAdmin(db, adminId) {
  await db.query('DELETE FROM admin_sessions WHERE admin_id = $1', [adminId])
}

export async function deleteExpiredSessions(db) {
  await db.query(
    `DELETE FROM admin_sessions
     WHERE expires_at <= clock_timestamp()
        OR created_at <= clock_timestamp() - ($2 * interval '1 second')
        OR last_seen_at < clock_timestamp() - ($1 * interval '1 second')`,
    [SESSION_IDLE_LIFETIME_SECONDS, SESSION_HARD_LIFETIME_SECONDS],
  )
}

export async function findValidSession(db, tokenHash) {
  if (!tokenHash) return null
  const result = await db.query(
    `SELECT session.id, session.last_seen_at,
            admin.id AS admin_id, admin.username, admin.name, admin.email
     FROM admin_sessions AS session
     JOIN admins AS admin ON admin.id = session.admin_id
     WHERE session.token_hash = $1
       AND session.expires_at > clock_timestamp()
       AND session.created_at > clock_timestamp() - ($3 * interval '1 second')
       AND session.last_seen_at >= clock_timestamp() - ($2 * interval '1 second')
       AND admin.is_enabled = true`,
    [tokenHash, SESSION_IDLE_LIFETIME_SECONDS, SESSION_HARD_LIFETIME_SECONDS],
  )
  return result.rows[0] ?? null
}

export async function authenticateSession(db, tokenHash) {
  if (!tokenHash) return null
  const result = await db.query(
    `WITH valid AS MATERIALIZED (
       SELECT session.id, session.last_seen_at,
              admin.id AS admin_id, admin.username, admin.name, admin.email
       FROM admin_sessions AS session
       JOIN admins AS admin ON admin.id = session.admin_id
       WHERE session.token_hash = $1
         AND session.expires_at > clock_timestamp()
         AND session.created_at > clock_timestamp() - ($4 * interval '1 second')
         AND session.last_seen_at >= clock_timestamp() - ($2 * interval '1 second')
         AND admin.is_enabled = true
     ), refreshed AS (
       UPDATE admin_sessions AS session
       SET last_seen_at = clock_timestamp()
       FROM valid
       WHERE session.id = valid.id
         AND valid.last_seen_at < clock_timestamp() - ($3 * interval '1 minute')
       RETURNING valid.id, valid.last_seen_at, valid.admin_id, valid.username, valid.name, valid.email
     )
     SELECT * FROM refreshed
     UNION ALL
     SELECT * FROM valid WHERE NOT EXISTS (SELECT 1 FROM refreshed)
     LIMIT 1`,
    [tokenHash, SESSION_IDLE_LIFETIME_SECONDS, SESSION_REFRESH_MINUTES, SESSION_HARD_LIFETIME_SECONDS],
  )
  return result.rows[0] ?? null
}

export async function refreshSession(db, id) {
  await db.query(
    `UPDATE admin_sessions
     SET last_seen_at = clock_timestamp()
     WHERE id = $1
       AND last_seen_at < clock_timestamp() - ($2 * interval '1 minute')`,
    [id, SESSION_REFRESH_MINUTES],
  )
}

// Every other session of this Admin: an account change keeps only the session that made it.
export async function deleteOtherSessionsForAdmin(db, adminId, keepTokenHash) {
  await db.query('DELETE FROM admin_sessions WHERE admin_id = $1 AND token_hash IS DISTINCT FROM $2', [adminId, keepTokenHash])
}
