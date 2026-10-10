export class EmailTransportError extends Error {
  constructor(code, { retryable = true } = {}) {
    super('Email delivery failed.')
    this.name = 'EmailTransportError'
    this.code = /^[a-z0-9_]{1,64}$/.test(code) ? code : 'transport_error'
    this.retryable = retryable
  }
}
