import { randomUUID } from 'node:crypto'
import {
  EMAIL_TEMPLATE_VERSION,
  claimDueEmails,
  expireStaleEmails,
  findOrderEmailSnapshot,
  hasDelayedEmail,
  markEmailFailed,
  markEmailSent,
  nextEmailDueInMs,
  renewEmailLease,
} from '../repositories/emailOutboxRepository.js'
import { SECURITY_EVENTS } from '../security/events.js'
import { renderOrderEmail } from './templates.js'
import { EmailTransportError } from './transport.js'

const safeProviderId = (value) => {
  const normalized = Array.from(String(value ?? ''), (character) => {
    const code = character.charCodeAt(0)
    return code <= 31 || (code >= 127 && code <= 159) ? '' : character
  }).join('').trim()
  return normalized ? normalized.slice(0, 255) : null
}

const retryDelay = (attempt) => Math.min(60 * (2 ** Math.max(0, attempt - 1)), 6 * 60 * 60)

// A hung transport must not hold its claim (and this worker's cycle) forever.
function sendWithTimeout(send, timeoutMs) {
  let timer
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new EmailTransportError('transport_timeout')), timeoutMs)
  })
  return Promise.race([Promise.resolve().then(send), timeout]).finally(() => clearTimeout(timer))
}

function failure(error) {
  if (error instanceof EmailTransportError) return { code: error.code, retryable: error.retryable }
  return { code: 'transport_error', retryable: true }
}

export function createEmailDispatcher({
  db,
  transport,
  appOrigin,
  logger = console,
  failureRetryMs = 30_000,
  leaseSeconds = 30,
  maxAttempts = 5,
  batchSize = 10,
  sendTimeoutMs = 30_000,
  securityEvents, // B6.4: failures, expiries and delays feed the email_delivery signal
}) {
  if (!db || typeof transport?.send !== 'function') throw new TypeError('Email dispatcher requires a database and transport.')
  if (!appOrigin) throw new TypeError('Email dispatcher requires the application origin.')

  let started = false
  let timer = null
  let active = null
  let delayReportedAt = 0
  const record = (entry) => securityEvents?.record(entry)

  async function processMessage(message, claimToken) {
    const heartbeat = setInterval(() => void renewEmailLease(db, {
      id: message.id, claimToken, leaseSeconds,
    }).catch(() => {}), Math.max(1_000, Math.floor(leaseSeconds * 500)))
    heartbeat.unref?.()
    try {
      // A reclaim after a crash still counts as an attempt, so the limit holds without a send.
      if (message.attempt_count > maxAttempts) throw new EmailTransportError('attempts_exhausted', { retryable: false })
      // Render only the version the row was queued with; never upgrade it silently.
      if (EMAIL_TEMPLATE_VERSION[message.message_type] !== message.template_version) {
        throw new EmailTransportError('unsupported_template', { retryable: false })
      }
      const snapshot = await findOrderEmailSnapshot(db, message.order_id)
      if (!snapshot) throw new EmailTransportError('snapshot_missing', { retryable: false })
      const rendered = renderOrderEmail({ messageType: message.message_type, snapshot, appOrigin })
      // At-least-once, not exactly-once: a crash after the provider accepts but before markEmailSent
      // re-sends on lease expiry. The stable idempotencyKey lets a provider that supports it drop the duplicate.
      const result = await sendWithTimeout(() => transport.send({
        idempotencyKey: message.idempotency_key,
        to: message.recipient_email,
        ...rendered,
        signal: AbortSignal.timeout(sendTimeoutMs),
      }), sendTimeoutMs)
      await markEmailSent(db, {
        id: message.id, claimToken, providerMessageId: safeProviderId(result?.providerMessageId),
      })
      return 'sent'
    } catch (error) {
      const { code, retryable } = failure(error)
      const terminal = !retryable || message.attempt_count >= maxAttempts
      await markEmailFailed(db, {
        id: message.id,
        claimToken,
        errorCode: code,
        retryable,
        terminal,
        retryDelaySeconds: retryDelay(message.attempt_count),
      })
      logger.warn?.('Order email delivery failed.', {
        event: 'order_email_delivery_failed', outboxId: String(message.id), code, retryable, terminal,
      })
      if (terminal) await record({ event: SECURITY_EVENTS.emailDeliveryFailed, outcome: 'failure', orderId: message.order_id })
      return terminal ? 'failed' : 'retrying'
    } finally {
      clearInterval(heartbeat)
    }
  }

  async function drainOnce() {
    // Older than 24 hours: never sent, whatever retries remained (B5.3).
    if (await expireStaleEmails(db)) await record({ event: SECURITY_EVENTS.emailDeliveryExpired, outcome: 'failure' })
    const claimToken = randomUUID()
    const messages = await claimDueEmails(db, { limit: batchSize, leaseSeconds, claimToken })
    const results = await Promise.all(messages.map((message) => processMessage(message, claimToken)))
    // A message waiting over an hour is a signal; recorded at most hourly by this process.
    if (Date.now() - delayReportedAt > 3_600_000 && await hasDelayedEmail(db)) {
      delayReportedAt = Date.now()
      await record({ event: SECURITY_EVENTS.emailDeliveryDelayed, outcome: 'info' })
    }
    return {
      claimed: messages.length,
      sent: results.filter((result) => result === 'sent').length,
      retrying: results.filter((result) => result === 'retrying').length,
      failed: results.filter((result) => result === 'failed').length,
    }
  }

  function runOnce() {
    if (active) return active
    active = drainOnce().finally(() => { active = null })
    return active
  }

  function schedule(delayMs) {
    clearTimeout(timer)
    timer = null
    if (!started || delayMs == null) return
    timer = setTimeout(wake, Math.min(delayMs, 2_147_483_647))
    timer.unref?.()
  }

  // No fixed polling: the database is touched at start, when an Order enqueues email (wake), and
  // when a retry or an expired lease is next due. An idle store lets Neon scale to zero.
  function wake() {
    if (!started) return
    void runOnce().then(() => (started ? nextEmailDueInMs(db) : null)).then(schedule, () => {
      logger.error?.('Order email dispatcher cycle failed.', { event: 'order_email_dispatcher_failed' })
      schedule(failureRetryMs)
    })
  }

  function start() {
    if (started) return
    started = true
    wake()
  }

  async function stop() {
    started = false
    schedule(null)
    await active
  }

  return Object.freeze({ runOnce, start, stop, wake })
}
