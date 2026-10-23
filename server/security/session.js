import { createHash, randomBytes } from 'node:crypto'

// Security sweep B2.1: idle at most 12 h, absolute at most 7 d (with Access and its MFA in front on production).
export const SESSION_HARD_LIFETIME_SECONDS = 7 * 24 * 60 * 60
export const SESSION_IDLE_LIFETIME_SECONDS = 12 * 60 * 60
export const SESSION_REFRESH_MINUTES = 5

export function sessionCookie(config) {
  const production = config.nodeEnv === 'production'
  return Object.freeze({ name: production ? '__Host-sf_admin' : 'sf_admin', secure: production })
}

export function createSessionToken() {
  return randomBytes(32).toString('base64url')
}

export function hashSessionToken(token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null
  return createHash('sha256').update(token).digest()
}

export function readSessionToken(req, cookie) {
  const values = (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookie.name}=`))
    .map((part) => part.slice(cookie.name.length + 1))
  return values.length === 1 ? values[0] : null
}

export function setSessionCookie(res, cookie, token) {
  const secure = cookie.secure ? '; Secure' : ''
  res.setHeader(
    'Set-Cookie',
    `${cookie.name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HARD_LIFETIME_SECONDS}${secure}`,
  )
}

export function clearSessionCookie(res, cookie) {
  const secure = cookie.secure ? '; Secure' : ''
  res.setHeader(
    'Set-Cookie',
    `${cookie.name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${secure}`,
  )
}
