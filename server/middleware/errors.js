import { HttpError } from '../utils/http-error.js'

export function notFound(req, _res, next) {
  next(new HttpError(404, 'not_found', `No route exists for ${req.method} ${req.path}.`))
}

function normalized(error) {
  if (error instanceof HttpError) return error
  if (error?.type === 'entity.parse.failed') return new HttpError(400, 'invalid_json', 'The request body contains invalid JSON.')
  if (error?.type === 'entity.too.large') return new HttpError(413, 'payload_too_large', 'The request body is too large.')
  return new HttpError(500, 'internal_error', 'An unexpected error occurred.')
}

export function errorHandler(logger = console) {
  return (error, req, res, _next) => {
    const safe = normalized(error)
    if (safe.status >= 500) logger.error({ requestId: req.id, code: safe.code, status: safe.status })
    const body = { error: { code: safe.code, message: safe.message } }
    if (safe.fields && Object.keys(safe.fields).length > 0) body.error.fields = safe.fields
    if (safe.details) body.error.details = safe.details
    res.status(safe.status).json(body)
  }
}
