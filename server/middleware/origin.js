import { HttpError } from '../utils/http-error.js'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export function requireSameOrigin(config) {
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next()
    const origin = req.get('origin')
    if (origin === config.appOrigin || (!origin && config.nodeEnv !== 'production')) return next()
    next(new HttpError(403, 'invalid_origin', 'Request origin is not allowed.'))
  }
}
