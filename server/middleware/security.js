import express from 'express'

export function securityHeaders(_req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'")
  next()
}

/**
 * body-parser 2.4 also decodes zstd request bodies; 2.3 refused them. Nothing here sends zstd, so it stays an
 * unsupported encoding (415, as body-parser's own refusal) for JSON and media bodies alike: no extra decoder on the
 * public endpoints (T-F07).
 */
export function refuseZstd(req, _res, next) {
  if (req.headers['content-encoding']?.toLowerCase() !== 'zstd') return next()
  next(Object.assign(new Error('unsupported content encoding "zstd"'), { status: 415, expose: true, type: 'encoding.unsupported' }))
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
