import { hashSessionToken, readSessionToken } from '../security/session.js'

export function createRequireAdmin({ authService, cookie }) {
  return async (req, _res, next) => {
    try {
      const token = readSessionToken(req, cookie)
      req.admin = await authService.authenticate(token)
      req.sessionTokenHash = hashSessionToken(token) // the session making a change keeps working after it
      next()
    } catch (error) {
      next(error)
    }
  }
}
