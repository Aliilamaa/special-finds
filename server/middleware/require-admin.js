import { readSessionToken } from '../security/session.js'

export function createRequireAdmin({ authService, cookie }) {
  return async (req, _res, next) => {
    try {
      req.admin = await authService.authenticate(readSessionToken(req, cookie))
      next()
    } catch (error) {
      next(error)
    }
  }
}
