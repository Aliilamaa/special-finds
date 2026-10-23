import { alertEvent, SECURITY_SIGNALS, signalCondition } from '../security/events.js'

/** The Admin security card (security sweep B6.4): each signal against its threshold, and the latest events. */
export function createSecurityService(db, { securityEvents } = {}) {
  return Object.freeze({
    async summary() {
      const signals = []
      for (const [key, signal] of Object.entries(SECURITY_SIGNALS)) {
        const row = (await db.query(
          `SELECT count(*) FILTER (WHERE ${signalCondition(signal)})::int AS count, max(occurred_at) FILTER (WHERE event = $2) AS alerted_at
           FROM security_events WHERE occurred_at > clock_timestamp() - ($1 * interval '1 minute')`,
          [signal.windowMinutes, alertEvent(key)],
        )).rows[0]
        // Stored events plus what this process tallied (rate-limit refusals): the same count the alert uses.
        signals.push({ key, label: signal.label, count: row.count + (securityEvents?.tallied(key) ?? 0), threshold: signal.threshold, windowMinutes: signal.windowMinutes, alertedAt: row.alerted_at?.toISOString() ?? null })
      }
      const recent = (await db.query('SELECT id, event, outcome, occurred_at, ip_prefix FROM security_events ORDER BY id DESC LIMIT 20')).rows
        .map((row) => ({ id: String(row.id), event: row.event, outcome: row.outcome, occurredAt: row.occurred_at.toISOString(), ipPrefix: row.ip_prefix }))
      return { signals, recent }
    },
  })
}
