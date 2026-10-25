import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { withTransaction } from '../db/pool.js'
import { findAdminByEmail, findAdminById, findAdminByIdForUpdate, findAdminByUsername, findEnabledAdminEmails, updateAdminAccount, updateAdminPassword, updateLastLogin } from '../repositories/adminRepository.js'
import {
  authenticateSession,
  createAdminSession,
  deleteExpiredSessions,
  deleteOtherSessionsForAdmin,
  deleteSessionByHash,
  findValidSession,
  deleteSessionsForAdmin,
} from '../repositories/adminSessionRepository.js'
import { consumePasswordReset, countRecentResetRequests, deletePasswordReset, deletePasswordResetsForAdmin, findUsablePasswordReset, replacePasswordReset } from '../repositories/passwordResetRepository.js'
import { ADMIN_RESET_EMAILS_PER_HOUR } from '../../shared/limits.js'
import { createLoginRateLimiter } from '../rate-limit/login.js'
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from '../security/password.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createSecurityEvents, insertSecurityEvent, SECURITY_EVENTS } from '../security/events.js'
import { HttpError } from '../utils/http-error.js'
import { renderPasswordResetEmail, renderSecurityNotice } from '../email/templates.js'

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

/**
 * Admin authentication. `emailTransport` is the configured transport (sink or allowlist outside production), used for
 * reset links, security notices and alerts alike. `context.req` lets each call record its security event through
 * `securityEvents` (createSecurityEvents), which also raises the B6.4 threshold alerts.
 */
export function createAuthService(db, { emailTransport, appOrigin, logger = console, stepUpRateLimiter = createLoginRateLimiter(), securityEvents = createSecurityEvents({ db, logger }) } = {}) {
  // A notice is best effort: the change it reports is already committed. A failed or impossible send is recorded.
  async function notify(to, kind, req) {
    try {
      if (!emailTransport || !to) throw new Error('No email transport.')
      await emailTransport.send({ idempotencyKey: `security-notice-${kind}-${randomUUID()}`, to, ...renderSecurityNotice(kind), signal: AbortSignal.timeout(30_000) })
    } catch {
      logger.warn?.('Security notice was not delivered.', { event: 'security_notice_failed', notice: kind })
      await securityEvents.record({ event: SECURITY_EVENTS.noticeFailed, outcome: 'failure', req })
    }
  }

  // Current-password step-up for sensitive changes (security sweep R05, B2.1), limited per Admin so a stolen session
  // cannot guess the password through it.
  async function verifyStepUp(adminId, currentPassword, req) {
    const key = `step-up:${adminId}`
    const retryAfter = stepUpRateLimiter.consume(key)
    if (retryAfter) {
      if (stepUpRateLimiter.reportable(key)) await securityEvents.record({ event: SECURITY_EVENTS.stepUpRateLimited, outcome: 'refused', adminId, req })
      throw new HttpError(429, 'rate_limited', 'Too many password attempts. Try again later.', { retryAfter })
    }
    const admin = await findAdminById(db, adminId)
    if (!admin?.is_enabled || typeof currentPassword !== 'string' || !await verifyPassword(currentPassword, admin.password_hash)) {
      await securityEvents.record({ event: SECURITY_EVENTS.stepUpFailed, outcome: 'failure', adminId, req })
      throw new HttpError(403, 'current_password_invalid', 'The current password is incorrect.', { fields: { currentPassword: 'The current password is incorrect.' } })
    }
    stepUpRateLimiter.reset(key)
    return admin
  }

  return Object.freeze({
    notify,
    verifyStepUp,

    // A B6.4 threshold alert to every enabled Admin (createSecurityEvents calls this once per window).
    async alertAdmins(signal) {
      for (const email of await findEnabledAdminEmails(db)) await notify(email, `alert_${signal}`)
    },

    async login({ username, password, existingToken }, { req } = {}) {
      const admin = await findAdminByUsername(db, username)
      const passwordValid = await verifyPassword(password, admin?.password_hash ?? DUMMY_PASSWORD_HASH)
      if (!passwordValid || !admin?.is_enabled) {
        await securityEvents.record({ event: SECURITY_EVENTS.login, outcome: 'failure', adminId: admin?.id ?? null, req })
        throw invalidCredentials()
      }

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
        await insertSecurityEvent(client, { event: SECURITY_EVENTS.login, outcome: 'success', adminId: locked.id, req })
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

    async logout(token, { req } = {}) {
      const tokenHash = hashSessionToken(token)
      const session = await findValidSession(db, tokenHash)
      await deleteSessionByHash(db, tokenHash)
      if (session) await securityEvents.record({ event: SECURITY_EVENTS.logout, outcome: 'success', adminId: session.admin_id, req })
    },

    // Signs this Admin out everywhere, this browser included; open realtime sockets close at their next re-check.
    async logoutAll(token, { req } = {}) {
      const session = await findValidSession(db, hashSessionToken(token))
      if (!session) throw unauthorized()
      await withTransaction(db, async (client) => {
        await deleteSessionsForAdmin(client, session.admin_id)
        await insertSecurityEvent(client, { event: SECURITY_EVENTS.logoutAll, outcome: 'success', adminId: session.admin_id, req })
      })
    },

    /**
     * Username or email change, behind the current password. A real change signs out every other session, cancels
     * unused reset links (they would otherwise still reach the old address's owner) and notifies the old address.
     */
    async updateAccount(adminId, { username, email, currentPassword }, { sessionTokenHash, req } = {}) {
      await verifyStepUp(adminId, currentPassword, req)
      let result
      try {
        result = await withTransaction(db, async (client) => {
          const before = await findAdminByIdForUpdate(client, adminId)
          const admin = before?.is_enabled ? await updateAdminAccount(client, adminId, { username, email }) : null
          if (!admin) throw unauthorized()
          const changed = admin.username !== before.username || admin.email !== before.email
          if (changed) {
            await deleteOtherSessionsForAdmin(client, adminId, sessionTokenHash)
            await deletePasswordResetsForAdmin(client, adminId)
            await insertSecurityEvent(client, { event: SECURITY_EVENTS.accountChanged, outcome: 'success', adminId, req })
          }
          return { admin, changed, previousEmail: before.email }
        })
      } catch (error) {
        if (error?.code === '23505') {
          const duplicateUsername = error.constraint === 'admins_username_unique'
          throw new HttpError(409, 'admin_account_conflict', duplicateUsername ? 'This username is already in use.' : 'This email is already in use.', {
            fields: duplicateUsername ? { username: 'Choose a different username.' } : { email: 'Choose a different email address.' },
          })
        }
        throw error
      }
      if (result.changed) await notify(result.previousEmail, 'account_changed', req)
      return safeAdmin(result.admin)
    },

    /**
     * Issues a reset link. Issuance takes the Admin row lock that every account change takes (updateAccount,
     * admin:create), then re-reads the email and enabled state under it: an email change that commits first wins, and
     * one that commits later deletes this link. The link goes only to the email it was issued for, after commit.
     * The route replies before calling this, so its duration is never visible to the requester.
     */
    async requestPasswordReset(email, { req } = {}) {
      const candidate = await findAdminByEmail(db, email)
      if (!candidate?.is_enabled) return securityEvents.record({ event: SECURITY_EVENTS.resetRequested, outcome: 'info', req })
      const token = randomBytes(32).toString('base64url')
      const issued = await withTransaction(db, async (client) => {
        const admin = await findAdminByIdForUpdate(client, candidate.id)
        // Recorded and counted under the Admin row lock, so parallel requests see each other: at most
        // ADMIN_RESET_EMAILS_PER_HOUR links per Admin per hour, keyed on the account, not the typed address. Beyond it
        // nothing is sent (the reply never differs).
        await insertSecurityEvent(client, { event: SECURITY_EVENTS.resetRequested, outcome: 'info', adminId: admin?.id ?? null, req })
        if (!admin?.is_enabled || admin.email.toLowerCase() !== email) return null
        if (await countRecentResetRequests(client, admin.id) > ADMIN_RESET_EMAILS_PER_HOUR) return { limited: true }
        return { reset: await replacePasswordReset(client, admin.id, hashResetToken(token), RESET_LIFETIME_MINUTES), to: admin.email }
      })
      if (issued?.limited) {
        await securityEvents.record({ event: SECURITY_EVENTS.resetRateLimited, outcome: 'refused', adminId: candidate.id, req })
        return
      }
      if (!issued || !emailTransport || !appOrigin) return
      const { reset, to } = issued
      const resetUrl = `${appOrigin}/admin/reset-password?token=${encodeURIComponent(token)}`
      try {
        await emailTransport.send({
          idempotencyKey: `admin-password-reset-${reset.id}-${randomUUID()}`,
          to,
          ...renderPasswordResetEmail({ resetUrl }),
          signal: AbortSignal.timeout(30_000),
        })
      } catch {
        await deletePasswordReset(db, reset.id).catch(() => {})
        logger.warn?.('Admin password reset email delivery failed.', { event: 'admin_password_reset_email_failed' })
      }
    },

    /**
     * Redeems a reset link. The token is checked before the expensive hash, so guessed tokens cost one indexed read;
     * the transaction then consumes it atomically (single use, also under parallel redemption), replaces the password,
     * ends every session and removes every other reset link.
     */
    async resetPassword({ token, password }, { req } = {}) {
      const tokenHash = hashResetToken(token)
      const rejected = async () => {
        await securityEvents.record({ event: SECURITY_EVENTS.resetRejected, outcome: 'failure', req })
        return invalidReset()
      }
      if (!tokenHash || !await findUsablePasswordReset(db, tokenHash)) throw await rejected()
      const passwordHash = await hashPassword(password)
      const adminId = await withTransaction(db, async (client) => {
        const reset = await consumePasswordReset(client, tokenHash)
        if (!reset) return null
        if (!await updateAdminPassword(client, reset.admin_id, passwordHash)) return null
        await deleteSessionsForAdmin(client, reset.admin_id)
        await deletePasswordResetsForAdmin(client, reset.admin_id)
        await insertSecurityEvent(client, { event: SECURITY_EVENTS.resetCompleted, outcome: 'success', adminId: reset.admin_id, req })
        return reset.admin_id
      })
      if (!adminId) throw await rejected()
      await notify((await findAdminById(db, adminId))?.email, 'password_changed', req)
    },
  })
}
