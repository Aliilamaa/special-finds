let unauthorizedHandler = () => {}

// Refusals that come without the API's JSON body: from Cloudflare Access or the Worker in front of it.
const FALLBACK_MESSAGES = {
  403: 'Access to the Admin was refused. Reload the page to sign in again.',
  429: 'Too many attempts. Try again in a few minutes.',
  503: 'The Admin is temporarily unavailable. Try again shortly.',
}

export class ApiError extends Error {
  constructor(status, code, message, { fields, details, retryAfter } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
    this.details = details
    this.retryAfter = retryAfter
  }
}

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler ?? (() => {})
}

export async function apiRequest(path, { method = 'GET', body, rawBody, headers: requestHeaders, signal, authFailure = true } = {}) {
  const headers = { Accept: 'application/json', ...requestHeaders }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? rawBody : JSON.stringify(body),
    credentials: 'same-origin',
    signal,
  })
  const payload = response.headers.get('content-type')?.includes('application/json')
    ? await response.json().catch(() => null)
    : null

  if (response.ok) return payload
  const error = payload?.error
  const apiError = new ApiError(
    response.status,
    error?.code ?? 'request_failed',
    error?.message ?? FALLBACK_MESSAGES[response.status] ?? 'The request could not be completed.',
    { fields: error?.fields, details: error?.details, retryAfter: response.headers.get('retry-after') },
  )
  if (response.status === 401 && authFailure) unauthorizedHandler()
  throw apiError
}
