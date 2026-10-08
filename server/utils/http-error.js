export class HttpError extends Error {
  constructor(status, code, message, { fields, cause } = {}) {
    super(message, { cause })
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.fields = fields
  }
}
