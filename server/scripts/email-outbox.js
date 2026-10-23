import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConfigError, getConfig } from '../config.js'
import { createPool, withTransaction } from '../db/pool.js'
import { DatabaseSafetyError } from '../db/safety.js'
import { cancelEmails, holdEmails, releaseEmails } from '../repositories/emailOutboxRepository.js'
import { insertSecurityEvent, SECURITY_EVENTS } from '../security/events.js'

/**
 * Outbox quarantine for the operator (security sweep B5.3, runbooks in server/PRODUCTION.md):
 *   list               held, pending and processing messages (recipient domain only)
 *   hold   [--ids …]   pending and processing → held (before a restore, an environment change or re-enabling email)
 *   release [--ids …]  held → pending after review; anything older than 24 hours expires instead of sending
 *   cancel [--ids …]   held → cancelled after review: never sent
 * Without --ids a command applies to every eligible message. Each changed row is recorded as a security event.
 */
export async function runOutboxCommand(pool, command, ids = null) {
  if (command === 'list') {
    return (await pool.query(
      `SELECT id, order_reference, message_type, status, created_at, split_part(recipient_email, '@', 2) AS recipient_domain
       FROM email_outbox WHERE status IN ('held', 'pending', 'processing') ORDER BY id`,
    )).rows.map((row) => ({ ...row, id: String(row.id), created_at: row.created_at.toISOString() }))
  }
  const action = { hold: [holdEmails, SECURITY_EVENTS.emailHeld], release: [releaseEmails, SECURITY_EVENTS.emailReleased], cancel: [cancelEmails, SECURITY_EVENTS.emailCancelled] }[command]
  if (!action) throw new ConfigError('Use one of: list, hold, release, cancel (optionally --ids 1,2,3).')
  return withTransaction(pool, async (client) => {
    const changed = await action[0](client, ids)
    for (const row of changed) {
      const orderId = (await client.query('SELECT order_id FROM email_outbox WHERE id = $1', [row.id ?? row])).rows[0].order_id
      // A release of a message past 24 hours expires it instead; record what actually happened.
      const event = row.status === 'expired' ? SECURITY_EVENTS.emailDeliveryExpired : action[1]
      await insertSecurityEvent(client, { event, outcome: row.status === 'expired' ? 'failure' : 'info', orderId })
    }
    return changed
  })
}

function parseIds(argv) {
  const index = argv.indexOf('--ids')
  if (index < 0) return null
  const ids = (argv[index + 1] ?? '').split(',').map((value) => value.trim()).filter(Boolean)
  if (!ids.length || ids.some((id) => !/^[1-9]\d{0,17}$/.test(id))) throw new ConfigError('--ids takes a comma-separated list of outbox ids.')
  return ids
}

async function main() {
  const [command] = process.argv.slice(2)
  const ids = parseIds(process.argv)
  const pool = createPool({ ...getConfig(), pgPoolMax: 1 })
  try {
    const result = await runOutboxCommand(pool, command, ids)
    console.info(JSON.stringify(result, null, 2))
  } finally {
    await pool.end()
  }
}

const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href
if (entry === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof ConfigError || error instanceof DatabaseSafetyError ? error.message : 'The outbox command failed.')
    process.exitCode = 1
  })
}
