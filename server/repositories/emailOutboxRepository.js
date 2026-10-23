import { randomUUID } from 'node:crypto'
import { CUSTOMER_EMAILS_PER_DAY } from '../../shared/limits.js'

export const EMAIL_MESSAGE = Object.freeze({
  CUSTOMER_ACKNOWLEDGMENT: 'customer_order_acknowledgment',
  ADMIN_NEW_ORDER: 'admin_new_order',
  CUSTOMER_CANCELLATION: 'customer_order_cancelled',
})

// Customer templates v2 carry no customer-entered text (security sweep B5.2, owner decision 2026-10-22).
export const EMAIL_TEMPLATE_VERSION = Object.freeze({
  [EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT]: 'customer-order-ack:v2',
  [EMAIL_MESSAGE.ADMIN_NEW_ORDER]: 'admin-new-order:v1',
  [EMAIL_MESSAGE.CUSTOMER_CANCELLATION]: 'customer-order-cancelled:v2',
})

// Unsent mail older than this is never sent automatically: Resend keeps an idempotency key for 24 hours (B5.3).
export const EMAIL_MAX_AGE_HOURS = 24
const BUDGET_LOCK = 734_221_100

/**
 * One outbox row. Its idempotency key is random per row (B5.3), so an Order id reused after a restore can never
 * collide with an earlier Order's key. A second row of the same type for an Order is dropped (unique per Order).
 */
async function enqueue(db, { orderId, reference, messageType, recipient, status = 'pending' }) {
  return (await db.query(
    `INSERT INTO email_outbox (
       order_id,order_reference,message_type,recipient_email,template_version,idempotency_key,status
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT DO NOTHING RETURNING id`,
    [orderId, reference, messageType, recipient, EMAIL_TEMPLATE_VERSION[messageType], `outbox:${randomUUID()}`, status],
  )).rowCount
}

/**
 * The customer-email budget (B5.1): past CUSTOMER_EMAILS_PER_DAY customer messages in 24 hours, new ones are held
 * for review instead of queued. Serialised per database (advisory lock until the caller's transaction ends), so
 * parallel checkouts cannot overshoot it.
 */
async function customerEmailStatus(db) {
  await db.query('SELECT pg_advisory_xact_lock($1)', [BUDGET_LOCK])
  const { count } = (await db.query(
    `SELECT count(*)::int AS count FROM email_outbox
     WHERE message_type <> 'admin_new_order' AND created_at > clock_timestamp() - interval '24 hours'`,
  )).rows[0]
  return count >= CUSTOMER_EMAILS_PER_DAY ? 'held' : 'pending'
}

/** Returns { queued, held }: rows ready to send, and customer rows held by the budget. The Admin email is never held. */
export async function enqueueOrderEmails(db, { orderId, reference, customerEmail, adminEmail }) {
  const status = await customerEmailStatus(db)
  const customer = await enqueue(db, { orderId, reference, recipient: customerEmail, messageType: EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT, status })
  const admin = adminEmail ? await enqueue(db, { orderId, reference, recipient: adminEmail, messageType: EMAIL_MESSAGE.ADMIN_NEW_ORDER }) : 0
  return { queued: (status === 'pending' ? customer : 0) + admin, held: status === 'held' ? customer : 0 }
}

/** In the cancellation's own transaction: one per Order, to the customer email snapshot, within the budget. */
export async function enqueueCancellationEmail(db, { orderId, reference, customerEmail }) {
  const status = await customerEmailStatus(db)
  const inserted = await enqueue(db, { orderId, reference, recipient: customerEmail, messageType: EMAIL_MESSAGE.CUSTOMER_CANCELLATION, status })
  return { queued: status === 'pending' ? inserted : 0, held: status === 'held' ? inserted : 0 }
}

/**
 * Unsent rows older than EMAIL_MAX_AGE_HOURS become expired and are never sent. A row a dispatcher is still sending
 * (live lease) is left to finish. Returns how many expired.
 */
export async function expireStaleEmails(db) {
  return (await db.query(
    `UPDATE email_outbox SET status='expired',claim_token=NULL,lease_expires_at=NULL
     WHERE created_at < clock_timestamp() - ($1 * interval '1 hour')
       AND (status='pending' OR (status='processing' AND lease_expires_at<=clock_timestamp()))`,
    [EMAIL_MAX_AGE_HOURS],
  )).rowCount
}

// Whether any message has waited more than an hour (a B6.4 signal).
export async function hasDelayedEmail(db) {
  return (await db.query(
    "SELECT EXISTS (SELECT 1 FROM email_outbox WHERE status IN ('pending','processing') AND created_at < clock_timestamp() - interval '1 hour') AS delayed",
  )).rows[0].delayed
}

// All rows of a status, or only the given ids among them.
const selected = (ids) => (ids ? 'AND id = ANY($1::bigint[])' : 'AND $1::bigint[] IS NULL')

/** Operator quarantine (B5.3): pending and processing rows (or the given ids among them) become held. */
export async function holdEmails(db, ids = null) {
  return (await db.query(
    `UPDATE email_outbox SET status='held',claim_token=NULL,lease_expires_at=NULL
     WHERE status IN ('pending','processing') ${selected(ids)} RETURNING id`, [ids],
  )).rows.map((row) => String(row.id))
}

/** After review: held rows go back to pending, unless older than the cutoff, which expires them instead. */
export async function releaseEmails(db, ids = null) {
  return (await db.query(
    `UPDATE email_outbox
     SET status=CASE WHEN created_at < clock_timestamp() - ($2 * interval '1 hour') THEN 'expired' ELSE 'pending' END,
         next_attempt_at=clock_timestamp()
     WHERE status='held' ${selected(ids)} RETURNING id,status`, [ids, EMAIL_MAX_AGE_HOURS],
  )).rows.map((row) => ({ id: String(row.id), status: row.status }))
}

/** After review: held rows that must never go out. */
export async function cancelEmails(db, ids = null) {
  return (await db.query(
    `UPDATE email_outbox SET status='cancelled' WHERE status='held' ${selected(ids)} RETURNING id`, [ids],
  )).rows.map((row) => String(row.id))
}

export async function claimDueEmails(db, { limit, leaseSeconds, claimToken }) {
  return (await db.query(
    `WITH due AS (
       SELECT id FROM email_outbox
       WHERE (status='pending' AND next_attempt_at<=clock_timestamp())
          OR (status='processing' AND lease_expires_at<=clock_timestamp())
       ORDER BY next_attempt_at,id
       FOR UPDATE SKIP LOCKED
       LIMIT $1
     )
     UPDATE email_outbox message
     SET status='processing',attempt_count=message.attempt_count+1,claim_token=$2,
         lease_expires_at=clock_timestamp()+($3::int*interval '1 second')
     FROM due WHERE message.id=due.id
     RETURNING message.*`,
    [limit, claimToken, leaseSeconds],
  )).rows
}

// Milliseconds until the next message is claimable (a pending retry or an expired lease), or null if none.
export async function nextEmailDueInMs(db) {
  const delay = (await db.query(
    `SELECT EXTRACT(EPOCH FROM min(
       CASE WHEN status='pending' THEN next_attempt_at ELSE lease_expires_at END
     ) - clock_timestamp()) * 1000 AS delay_ms
     FROM email_outbox WHERE status IN ('pending','processing')`,
  )).rows[0].delay_ms
  // GREATEST(0, NULL) is 0 in SQL, so the "nothing pending" NULL is kept apart here.
  return delay == null ? null : Math.max(0, Math.ceil(Number(delay)))
}

export async function findOrderEmailSnapshot(db, orderId) {
  const order = (await db.query(
    `SELECT number,tracking_id,status,payment_status,payment_method,customer_name,customer_email,customer_phone,
            delivery_zone,delivery_area,delivery_address,delivery_building,delivery_notes,
            subtotal_cents,delivery_fee_cents,total_cents,placed_at
     FROM orders WHERE id=$1`, [orderId],
  )).rows[0]
  if (!order) return null
  const items = (await db.query(
    `SELECT line_number,product_name,sku,options,image_url,quantity,unit_price_cents,sale_price_cents,line_total_cents
     FROM order_items WHERE order_id=$1 ORDER BY line_number`, [orderId],
  )).rows
  return { order, items }
}

export async function findOrderEmailStates(db, orderId) {
  return (await db.query(
    `SELECT message_type,recipient_email,status,attempt_count,sent_at,
            last_error_retryable,last_error_at
     FROM email_outbox WHERE order_id=$1 ORDER BY id`,
    [orderId],
  )).rows
}

export async function renewEmailLease(db, { id, claimToken, leaseSeconds }) {
  return (await db.query(
    `UPDATE email_outbox SET lease_expires_at=clock_timestamp()+($3::int*interval '1 second')
     WHERE id=$1 AND status='processing' AND claim_token=$2 RETURNING id`,
    [id, claimToken, leaseSeconds],
  )).rowCount
}

export async function markEmailSent(db, { id, claimToken, providerMessageId }) {
  return (await db.query(
    `UPDATE email_outbox SET status='sent',sent_at=clock_timestamp(),provider_message_id=$3,
       claim_token=NULL,lease_expires_at=NULL,last_error_code=NULL,last_error_retryable=NULL,last_error_at=NULL
     WHERE id=$1 AND status='processing' AND claim_token=$2 RETURNING id`,
    [id, claimToken, providerMessageId ?? null],
  )).rowCount
}

export async function markEmailFailed(db, {
  id, claimToken, errorCode, retryable, terminal, retryDelaySeconds,
}) {
  return (await db.query(
    `UPDATE email_outbox
     SET status=CASE WHEN $5 THEN 'failed' ELSE 'pending' END,
         next_attempt_at=CASE WHEN $5 THEN next_attempt_at ELSE clock_timestamp()+($6::int*interval '1 second') END,
         claim_token=NULL,lease_expires_at=NULL,last_error_code=$3,last_error_retryable=$4,last_error_at=clock_timestamp()
     WHERE id=$1 AND status='processing' AND claim_token=$2 RETURNING id`,
    [id, claimToken, errorCode, retryable, terminal, retryDelaySeconds],
  )).rowCount
}
