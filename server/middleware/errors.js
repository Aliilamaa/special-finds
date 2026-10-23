import { HttpError } from '../utils/http-error.js'

export function notFound(req, _res, next) {
  next(new HttpError(404, 'not_found', `No route exists for ${req.method} ${req.path}.`))
}

const CLIENT_ERRORS = {
  415: ['unsupported_media_type', 'The request body uses an unsupported character set or encoding.'],
}

function normalized(error) {
  if (error instanceof HttpError) return error
  if (error?.type === 'entity.parse.failed') return new HttpError(400, 'invalid_json', 'The request body contains invalid JSON.')
  if (error?.type === 'entity.too.large') return new HttpError(413, 'payload_too_large', 'The request body is too large.')
  // Other typed client errors (body-parser's charset and encoding refusals, an aborted body...) stay 4xx (R32).
  const status = Number(error?.status ?? error?.statusCode)
  if (error?.expose === true && status >= 400 && status < 500) {
    const [code, message] = CLIENT_ERRORS[status] ?? ['bad_request', 'The request could not be processed.']
    return new HttpError(status, code, message)
  }
  return new HttpError(500, 'internal_error', 'An unexpected error occurred.')
}

export function errorHandler(logger = console) {
  return (error, req, res, _next) => {
    const safe = normalized(error)
    // A 5xx log names the failure's class and machine code (e.g. a PostgreSQL SQLSTATE), never its message, which
    // can carry data.
    if (safe.status >= 500) {
      logger.error({ requestId: req.id, code: safe.code, status: safe.status, errorClass: error?.constructor?.name ?? typeof error, errorCode: typeof error?.code === 'string' ? error.code.slice(0, 64) : undefined })
    }
    if (safe.retryAfter) res.set('Retry-After', String(safe.retryAfter))
    const body = { error: { code: safe.code, message: safe.message } }
    if (safe.fields && Object.keys(safe.fields).length > 0) body.error.fields = safe.fields
    if (safe.details) body.error.details = safe.details
    res.status(safe.status).json(body)
  }
}
