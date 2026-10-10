import express from 'express'

export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'")
  next()
}

/**
 * Every JSON body: strict, bounded, and a `__proto__` key is refused as
 * malformed (400) — assigning it never records an error, so the validators'
 * unknown-field check would otherwise miss it.
 */
export const jsonBody = () => express.json({
  limit: '100kb',
  strict: true,
  reviver(key, value) {
    if (key === '__proto__') throw new SyntaxError('Unexpected "__proto__" key.')
    return value
  },
})
