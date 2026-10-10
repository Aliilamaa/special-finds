import { HttpError } from '../utils/http-error.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

// Exact match only. Outside production a missing Origin (non-browser tools) is allowed.
export const isAllowedOrigin = (config, origin) => origin === config.appOrigin || (!origin && config.nodeEnv !== 'production')

export function requireSameOrigin(config) {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next()
    if (isAllowedOrigin(config, req.get('origin'))) return next()
    next(new HttpError(403, 'invalid_origin', 'Request origin is not allowed.'))
  }
}
