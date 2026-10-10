export class HttpError extends Error {
  /** `details`: safe values a domain error deliberately shares (never derived from internal errors). */
  constructor(status, code, message, { fields, details, cause } = {}) {
    super(message, { cause })
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.fields = fields
    this.details = details
  }
}
