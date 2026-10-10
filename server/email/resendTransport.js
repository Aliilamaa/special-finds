import { EmailTransportError } from './transport.js'

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails'

// Resend's documented failures mapped onto the outbox's safe codes. Only these codes are ever stored;
// the provider's message and body are never kept or logged.
function classify(status, name) {
  if (status === 429) return new EmailTransportError(/quota/.test(name ?? '') ? 'resend_quota_exceeded' : 'resend_rate_limited')
  if (status === 409) {
    // Same key, different body: the first request owns the key, so a retry can never succeed.
    if (name === 'invalid_idempotent_request') return new EmailTransportError('resend_idempotency_conflict', { retryable: false })
    return new EmailTransportError('resend_busy')
  }
  if (status === 401 || status === 403) {
    return new EmailTransportError(name === 'validation_error' ? 'resend_sender_rejected' : 'resend_unauthorized', { retryable: false })
  }
  if (status === 400 || status === 422) return new EmailTransportError('resend_invalid_request', { retryable: false })
  if (status >= 500) return new EmailTransportError('resend_unavailable')
  return new EmailTransportError('resend_error')
}

/**
 * The Step 6 transport for Resend: one already-rendered message to one recipient.
 * The outbox's stable key goes in Resend's Idempotency-Key header (24-hour window), so a
 * retry or a crash-recovery resend of the same message is dropped by Resend instead of delivered twice.
 */
export function createResendTransport({ apiKey, from, fetchImpl = globalThis.fetch }) {
  if (!apiKey || !from || typeof fetchImpl !== 'function') throw new TypeError('Resend transport requires an API key, a sender and fetch.')
  return Object.freeze({
    async send({ idempotencyKey, to, subject, text, html, signal }) {
      let response
      try {
        response = await fetchImpl(RESEND_EMAILS_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({ from, to, subject, text, html }),
          signal,
          // The API never redirects; refusing keeps the Authorization header on api.resend.com only.
          redirect: 'error',
        })
      } catch (error) {
        throw new EmailTransportError(['AbortError', 'TimeoutError'].includes(error?.name) ? 'transport_timeout' : 'resend_unreachable')
      }
      const body = await response.json().catch(() => null)
      if (!response.ok) throw classify(response.status, typeof body?.name === 'string' ? body.name : null)
      return { providerMessageId: typeof body?.id === 'string' ? body.id : null }
    },
  })
}
