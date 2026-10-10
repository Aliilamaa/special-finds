import { withTransaction } from '../db/pool.js'
import { findAdminByIdForUpdate, findAdminByUsername, updateLastLogin } from '../repositories/adminRepository.js'
import {
  createAdminSession,
  deleteExpiredSessions,
  deleteSessionByHash,
  findValidSession,
  refreshSession,
} from '../repositories/adminSessionRepository.js'
import { DUMMY_PASSWORD_HASH, verifyPassword } from '../security/password.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { HttpError } from '../utils/http-error.js'

const invalidCredentials = () => new HttpError(401, 'invalid_credentials', 'Invalid username or password.')
const unauthorized = () => new HttpError(401, 'unauthorized', 'Authentication required.')

function safeAdmin(row) {
  return { id: String(row.admin_id ?? row.id), username: row.username, name: row.name, email: row.email }
}

export function createAuthService(db) {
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
      const session = await findValidSession(db, hashSessionToken(token))
      if (!session) throw unauthorized()
      await refreshSession(db, session.id)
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
  })
}
