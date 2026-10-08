import { Router } from 'express'
import { clearSessionCookie, readSessionToken, setSessionCookie } from '../security/session.js'
import { validateLogin, validateUsername } from '../validation/auth.js'

const rateLimitBody = {
  error: { code: 'rate_limited', message: 'Too many login attempts. Try again later.' },
}

export function createAuthRouter({ authService, cookie, rateLimiter }) {
  const router = Router()

  router.post('/login', async (req, res, next) => {
    const ipKey = `ip:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`
    const username = validateUsername(req.body?.username)
    const usernameKey = username ? `account:${username}` : null
    try {
      const ipRetryAfter = rateLimiter.consume(ipKey)
      const usernameRetryAfter = usernameKey ? rateLimiter.consume(usernameKey) : 0
      const retryAfter = Math.max(ipRetryAfter, usernameRetryAfter)
      if (retryAfter) return res.set('Retry-After', String(retryAfter)).status(429).json(rateLimitBody)
      const input = validateLogin(req.body)
      const result = await authService.login({
        ...input,
        existingToken: readSessionToken(req, cookie),
      })
      rateLimiter.reset(ipKey)
      if (usernameKey) rateLimiter.reset(usernameKey)
      setSessionCookie(res, cookie, result.token)
      res.json({ admin: result.admin })
    } catch (error) {
      next(error)
    }
  })

  router.post('/logout', async (req, res, next) => {
    try {
      await authService.logout(readSessionToken(req, cookie))
      clearSessionCookie(res, cookie)
      res.json({ success: true })
    } catch (error) {
      next(error)
    }
  })

  router.get('/me', async (req, res, next) => {
    try {
      const admin = await authService.authenticate(readSessionToken(req, cookie))
      res.json({ admin })
    } catch (error) {
      next(error)
    }
  })

  return router
}
