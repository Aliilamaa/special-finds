import { randomUUID } from 'node:crypto'
import { normalizeEmailAddress } from '../../shared/email.js'

export class EmailTransportError extends Error {
  constructor(code, { retryable = true } = {}) {
    super('Email delivery failed.')
    this.name = 'EmailTransportError'
    this.code = /^[a-z0-9_]{1,64}$/.test(code) ? code : 'transport_error'
    this.retryable = retryable
  }
}

// EMAIL_DELIVERY=sink: every message "succeeds" with a sink: id. No key, no client, no network; only the
// outbox key is logged (it carries no address, name or reset token).
export function createSinkTransport({ logger = console } = {}) {
  return Object.freeze({
    async send({ idempotencyKey }) {
      logger.info?.('Email simulated by the sink transport.', { event: 'email_sink_simulated', idempotencyKey })
      return { providerMessageId: `sink:${randomUUID()}` }
    },
  })
}

// Real delivery outside production: anyone not on the exact allowlist is refused before the provider is called.
export function withRecipientAllowlist(transport, allowlist) {
  const allowed = new Set(allowlist)
  return Object.freeze({
    async send(message) {
      if (!allowed.has(normalizeEmailAddress(message.to))) throw new EmailTransportError('recipient_not_allowed', { retryable: false })
      return transport.send(message)
    },
  })
}
