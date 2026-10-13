import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { withTransaction } from '../db/pool.js'
import { findAdminByEmail, findAdminByIdForUpdate, findAdminByUsername, updateAdminAccount, updateAdminPassword, updateLastLogin } from '../repositories/adminRepository.js'
import {
  authenticateSession,
  createAdminSession,
  deleteExpiredSessions,
  deleteSessionByHash,
  findValidSession,
  deleteSessionsForAdmin,
} from '../repositories/adminSessionRepository.js'
import { consumePasswordReset, deletePasswordReset, replacePasswordReset } from '../repositories/passwordResetRepository.js'
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../security/password.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { HttpError } from '../utils/http-error.js'
import { renderPasswordResetEmail } from '../email/templates.js'

const invalidCredentials = () => new HttpError(401, 'invalid_credentials', 'Invalid username or password.')
const unauthorized = () => new HttpError(401, 'unauthorized', 'Authentication required.')
const invalidReset = () => new HttpError(400, 'invalid_reset_token', 'This reset link is invalid, expired, or already used.')
const RESET_LIFETIME_MINUTES = 30

function safeAdmin(row) {
  return { id: String(row.admin_id ?? row.id), username: row.username, name: row.name, email: row.email }
}

const hashResetToken = (token) => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token)
  ? createHash('sha256').update(token).digest()
  : null

export function createAuthService(db, { passwordResetTransport, appOrigin, logger = console } = {}) {
  return Object.freeze({
    async login({ username, password, existingToken }) {
      const admin = await findAdminByUsername(db, username)
      const passwordValid = await verifyPassword(password, admin?.password_hash ?? DUMMY_PASSWORD_HASH)
      if (!passwordValid || !admin?.is_enabled) throw invalidCredentials()

      const token = createSessionToken()
      const tokenHash = hashSessionToken(token)
      const existingHash = hashSessionToken(existingToken)
      const identity = await withTransaction(db, async (client) => {
        const locked = await findAdminByIdForUpdate(client, admin.id)
        if (!locked?.is_enabled || locked.password_hash !== admin.password_hash) throw invalidCredentials()
        await deleteExpiredSessions(client)
        await deleteSessionByHash(client, existingHash)
        await createAdminSession(client, locked.id, tokenHash)
        await updateLastLogin(client, locked.id)
        return safeAdmin(locked)
      })
      return { admin: identity, token }
    },

    async authenticate(token) {
      const session = await authenticateSession(db, hashSessionToken(token))
      if (!session) throw unauthorized()
      return safeAdmin(session)
    },

    // Realtime re-checks the session it holds without refreshing it, so an open socket never extends idle expiry.
    async findSessionAdmin(tokenHash) {
      const session = await findValidSession(db, tokenHash)
      return session ? safeAdmin(session) : null
    },

    async logout(token) {
      await deleteSessionByHash(db, hashSessionToken(token))
    },

    async updateAccount(adminId, values) {
      try {
        const admin = await updateAdminAccount(db, adminId, values)
        if (!admin) throw unauthorized()
        return safeAdmin(admin)
      } catch (error) {
        if (error?.code === '23505') {
          const username = error.constraint === 'admins_username_unique'
          throw new HttpError(409, 'admin_account_conflict', username ? 'This username is already in use.' : 'This email is already in use.', {
            fields: username ? { username: 'Choose a different username.' } : { email: 'Choose a different email address.' },
          })
        }
        throw error
      }
    },

    async requestPasswordReset(email) {
      const admin = await findAdminByEmail(db, email)
      if (!admin?.is_enabled) return
      const token = randomBytes(32).toString('base64url')
      const reset = await withTransaction(db, (client) => replacePasswordReset(client, admin.id, hashResetToken(token), RESET_LIFETIME_MINUTES))
      if (!passwordResetTransport || !appOrigin) return
      const resetUrl = `${appOrigin}/admin/reset-password?token=${encodeURIComponent(token)}`
      try {
        await passwordResetTransport.send({
          idempotencyKey: `admin-password-reset-${reset.id}-${randomUUID()}`,
          to: admin.email,
          ...renderPasswordResetEmail({ resetUrl }),
          signal: AbortSignal.timeout(30_000),
        })
      } catch {
        await deletePasswordReset(db, reset.id).catch(() => {})
        logger.warn?.('Admin password reset email delivery failed.', { event: 'admin_password_reset_email_failed' })
      }
    },

    async resetPassword({ token, password }) {
      const tokenHash = hashResetToken(token)
      if (!tokenHash) throw invalidReset()
      const passwordHash = await hashPassword(password)
      const changed = await withTransaction(db, async (client) => {
        const reset = await consumePasswordReset(client, tokenHash)
        if (!reset) return false
        if (!await updateAdminPassword(client, reset.admin_id, passwordHash)) return false
        await deleteSessionsForAdmin(client, reset.admin_id)
        return true
      })
      if (!changed) throw invalidReset()
    },
  })
}
