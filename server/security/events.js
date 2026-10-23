import { coarsePrefix } from '../utils/ip.js'

// The only events written to security_events (security sweep B6.4). Each row holds the event, its outcome, the Admin
// or Order it concerns, a coarse IP prefix and the request id: never a password, token, email address or name.
export const SECURITY_EVENTS = Object.freeze({
  login: 'admin_login',
  loginRateLimited: 'admin_login_rate_limited',
  logout: 'admin_logout',
  logoutAll: 'admin_logout_all',
  resetRequested: 'password_reset_requested',
  resetRateLimited: 'password_reset_rate_limited',
  resetCompleted: 'password_reset_completed',
  resetRejected: 'password_reset_rejected',
  stepUpFailed: 'step_up_failed',
  stepUpRateLimited: 'step_up_rate_limited',
  accountChanged: 'admin_account_changed',
  notificationEmailChanged: 'notification_email_changed',
  storeDetailsChanged: 'store_details_changed',
  noticeFailed: 'security_notice_failed',
  // WP3: checkout abuse controls and operator order actions.
  checkoutRateLimited: 'checkout_rate_limited',
  orderLimitReached: 'order_limit_reached',
  checkoutPausedChanged: 'checkout_paused_changed',
  orderSpamCancelled: 'order_spam_cancelled',
  // WP3: the outbox (B5.3).
  emailBudgetHeld: 'email_budget_held',
  emailDeliveryFailed: 'email_delivery_failed',
  emailDeliveryExpired: 'email_delivery_expired',
  emailDeliveryDelayed: 'email_delivery_delayed',
  emailHeld: 'email_held',
  emailReleased: 'email_released',
  emailCancelled: 'email_cancelled',
  // WP7: the post-restore quarantine ran (sessions and reset links deleted, outbox held, checkout paused).
  databaseRestored: 'database_restored',
})
const OUTCOMES = new Set(['success', 'failure', 'refused', 'info'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * B6.4 signals the app itself can see. Each counts its events in a rolling window; at the threshold one alert goes to
 * the Admin (by email, through the configured transport) and is recorded, at most once per window. A successful
 * sign-in never counts.
 */
export const SECURITY_SIGNALS = Object.freeze({
  failed_sign_ins: {
    label: 'Failed sign-ins, password checks and reset attempts',
    events: ['admin_login', 'admin_login_rate_limited', 'step_up_failed', 'step_up_rate_limited', 'password_reset_rejected', 'password_reset_rate_limited'],
    threshold: 10,
    windowMinutes: 60,
  },
  // Every refused attempt counts: rate-limit refusals through tally() (in memory: the event below is logged once per
  // client per window), order-cap refusals through their events.
  checkout_limits: {
    label: 'Checkout attempts refused by a limit',
    events: ['order_limit_reached'],
    threshold: 20,
    windowMinutes: 60,
  },
  email_delivery: {
    label: 'Emails failed, expired, delayed over an hour, or held by the daily budget',
    events: ['email_delivery_failed', 'email_delivery_expired', 'email_delivery_delayed', 'email_budget_held'],
    threshold: 1,
    windowMinutes: 60,
  },
})
// A signal's events as a SQL condition (the names are constants above, never input).
export const signalCondition = (signal) =>
  `event IN (${signal.events.map((name) => `'${name}'`).join(', ')}) AND NOT (event = 'admin_login' AND outcome <> 'failure')`
// The event recording that a signal's alert was raised: security_alert_<signal>.
export const alertEvent = (signal) => `security_alert_${signal}`
const KNOWN = new Set([...Object.values(SECURITY_EVENTS), ...Object.keys(SECURITY_SIGNALS).map(alertEvent)])
const SIGNAL_OF_EVENT = new Map(Object.entries(SECURITY_SIGNALS).flatMap(([name, signal]) => signal.events.map((event) => [event, name])))
// One advisory-lock key per signal, so two requests crossing the threshold together raise one alert.
const ALERT_LOCK = 734_221_000

/** Inserts one event with the caller's client, so an audit can share the transaction of the change it records. */
export async function insertSecurityEvent(db, { event, outcome, adminId = null, orderId = null, req = null }) {
  if (!KNOWN.has(event) || !OUTCOMES.has(outcome)) throw new TypeError(`Unknown security event ${event}/${outcome}.`)
  await db.query(
    'INSERT INTO security_events (event, outcome, admin_id, order_id, ip_prefix, request_id) VALUES ($1, $2, $3, $4, $5, $6)',
    [event, outcome, adminId, orderId, req ? coarsePrefix(req.ip ?? req.socket?.remoteAddress) : null, UUID.test(req?.id ?? '') ? req.id : null],
  )
}

/**
 * The recorder for events that must never break the request they describe (a failed login, a rate-limit hit): a
 * failure to record is logged by class only and swallowed. After a signal's event it checks that signal's threshold;
 * `alert(signal)` delivers the alert (its own failures are its business).
 *
 * `tally(signal)` counts one occurrence that is not stored row by row (a rate-limit refusal), in per-minute buckets
 * held by this process for the signal's window: bounded memory and no database write per occurrence. The signal's
 * count is its events plus its tally. ponytail: per process, reset on restart; matches the in-memory limiters and
 * the single Container instance, move to a shared counter if the app ever runs more than one.
 */
export function createSecurityEvents({ db, logger = console, alert } = {}) {
  const buckets = new Map(Object.keys(SECURITY_SIGNALS).map((name) => [name, new Map()]))
  const checkedAt = new Map()
  function tallied(name, now = Date.now()) {
    const window = SECURITY_SIGNALS[name].windowMinutes * 60_000
    let total = 0
    for (const [minute, count] of buckets.get(name) ?? []) {
      if ((minute + 1) * 60_000 <= now - window) buckets.get(name).delete(minute)
      else total += count
    }
    return total
  }

  async function checkSignal(name) {
    const signal = SECURITY_SIGNALS[name]
    const client = await db.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT pg_advisory_xact_lock($1)', [ALERT_LOCK + Object.keys(SECURITY_SIGNALS).indexOf(name)])
      const { count, alerted } = (await client.query(
        `SELECT count(*) FILTER (WHERE ${signalCondition(signal)})::int AS count, coalesce(bool_or(event = $2), false) AS alerted
         FROM security_events WHERE occurred_at > clock_timestamp() - ($1 * interval '1 minute')`,
        [signal.windowMinutes, alertEvent(name)],
      )).rows[0]
      const due = count + tallied(name) >= signal.threshold && !alerted
      if (due) await insertSecurityEvent(client, { event: alertEvent(name), outcome: 'info' })
      await client.query('COMMIT')
      if (due) await alert?.(name)
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }
  }

  return Object.freeze({
    tallied,
    async tally(name) {
      const now = Date.now()
      const minute = Math.floor(now / 60_000)
      buckets.get(name).set(minute, (buckets.get(name).get(minute) ?? 0) + 1)
      // The database is consulted when the tally alone reaches the threshold, otherwise at most once a minute (to
      // combine it with stored events): bounded work however many requests are refused.
      if (tallied(name, now) !== SECURITY_SIGNALS[name].threshold && now - (checkedAt.get(name) ?? 0) < 60_000) return
      checkedAt.set(name, now)
      try {
        await checkSignal(name)
      } catch (error) {
        logger.error?.('Security signal could not be checked.', { event: 'security_signal_failed', signal: name, errorClass: error?.code ?? error?.name })
      }
    },
    async record(entry) {
      try {
        await insertSecurityEvent(db, entry)
        const signal = SIGNAL_OF_EVENT.get(entry.event)
        if (signal && !(entry.event === 'admin_login' && entry.outcome !== 'failure')) await checkSignal(signal)
      } catch (error) {
        logger.error?.('Security event could not be recorded.', { event: 'security_event_failed', securityEvent: entry.event, errorClass: error?.code ?? error?.name })
      }
    },
  })
}
