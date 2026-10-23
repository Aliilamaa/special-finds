import { Router } from 'express'
import { SECURITY_EVENTS } from '../security/events.js'
import { clearSessionCookie, readSessionToken, setSessionCookie } from '../security/session.js'
import { limitKey } from '../utils/ip.js'
import { validateLogin, validatePasswordReset, validatePasswordResetRequest, validateUsername } from '../validation/auth.js'
import { ROUTER_OPTIONS } from './options.js'

const limited = (res, retryAfter, message) => res.set('Retry-After', String(retryAfter)).status(429).json({ error: { code: 'rate_limited', message } })

export function createAuthRouter({ authService, cookie, rateLimiter, resetRateLimiter, resetGlobalRateLimiter, securityEvents }) {
  const router = Router(ROUTER_OPTIONS)
  // One event per limit window, not one per refused request.
  const reportLimit = (limiter, key, event, req) => limiter.reportable(key) && securityEvents.record({ event, outcome: 'refused', req })

  router.post('/login', async (req, res, next) => {
    const ipKey = `ip:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`
    const username = validateUsername(req.body?.username)
    const usernameKey = username ? `account:${username}` : null
    try {
      const ipRetryAfter = rateLimiter.consume(ipKey)
      const usernameRetryAfter = usernameKey ? rateLimiter.consume(usernameKey) : 0
      const retryAfter = Math.max(ipRetryAfter, usernameRetryAfter)
      if (retryAfter) {
        await reportLimit(rateLimiter, ipRetryAfter ? ipKey : usernameKey, SECURITY_EVENTS.loginRateLimited, req)
        return limited(res, retryAfter, 'Too many login attempts. Try again later.')
      }
      const input = validateLogin(req.body)
      const result = await authService.login({ ...input, existingToken: readSessionToken(req, cookie) }, { req })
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
      await authService.logout(readSessionToken(req, cookie), { req })
      clearSessionCookie(res, cookie)
      res.json({ success: true })
    } catch (error) {
      next(error)
    }
  })

  // Signs the Admin out on every device, this one included.
  router.post('/logout-all', async (req, res, next) => {
    try {
      await authService.logoutAll(readSessionToken(req, cookie), { req })
      clearSessionCookie(res, cookie)
      res.json({ success: true })
    } catch (error) {
      next(error)
    }
  })

  router.post('/forgot-password', async (req, res, next) => {
    const ipKey = `reset-ip:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`
    try {
      const retryAfter = rateLimiter.consume(ipKey)
      if (retryAfter) {
        await reportLimit(rateLimiter, ipKey, SECURITY_EVENTS.resetRateLimited, req)
        return limited(res, retryAfter, 'Too many reset attempts. Try again later.')
      }
      const { email } = validatePasswordResetRequest(req.body)
      await authService.requestPasswordReset(email, { req })
      res.json({ message: 'If this email matches the Admin account, a reset link has been sent.' })
    } catch (error) {
      next(error)
    }
  })

  // Every redemption attempt counts, per client network and in total, before the token is even read (R01).
  router.post('/reset-password', async (req, res, next) => {
    const clientKey = `reset-token:${limitKey(req.ip ?? req.socket.remoteAddress)}`
    try {
      const clientRetry = resetRateLimiter.consume(clientKey)
      const globalRetry = clientRetry ? 0 : resetGlobalRateLimiter.consume('reset-token:global')
      if (clientRetry || globalRetry) {
        await reportLimit(clientRetry ? resetRateLimiter : resetGlobalRateLimiter, clientRetry ? clientKey : 'reset-token:global', SECURITY_EVENTS.resetRateLimited, req)
        return limited(res, clientRetry || globalRetry, 'Too many reset attempts. Try again later.')
      }
      await authService.resetPassword(validatePasswordReset(req.body), { req })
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
