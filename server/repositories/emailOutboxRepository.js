export const EMAIL_MESSAGE = Object.freeze({
  CUSTOMER_ACKNOWLEDGMENT: 'customer_order_acknowledgment',
  ADMIN_NEW_ORDER: 'admin_new_order',
  CUSTOMER_CANCELLATION: 'customer_order_cancelled',
})

export const EMAIL_TEMPLATE_VERSION = Object.freeze({
  [EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT]: 'customer-order-ack:v1',
  [EMAIL_MESSAGE.ADMIN_NEW_ORDER]: 'admin-new-order:v1',
  [EMAIL_MESSAGE.CUSTOMER_CANCELLATION]: 'customer-order-cancelled:v1',
})

const KEY_NAMES = Object.freeze({
  [EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT]: 'customer-order-ack',
  [EMAIL_MESSAGE.ADMIN_NEW_ORDER]: 'admin-new-order',
  [EMAIL_MESSAGE.CUSTOMER_CANCELLATION]: 'customer-order-cancelled',
})

async function enqueue(db, { orderId, reference, messageType, recipient }) {
  const templateVersion = EMAIL_TEMPLATE_VERSION[messageType]
  const idempotencyKey = `order:${orderId}:${KEY_NAMES[messageType]}:v1`
  return (await db.query(
    `INSERT INTO email_outbox (
       order_id,order_reference,message_type,recipient_email,template_version,idempotency_key
     ) VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
    [orderId, reference, messageType, recipient, templateVersion, idempotencyKey],
  )).rowCount
}

export async function enqueueOrderEmails(db, { orderId, reference, customerEmail, adminEmail }) {
  let inserted = await enqueue(db, {
    orderId, reference, recipient: customerEmail, messageType: EMAIL_MESSAGE.CUSTOMER_ACKNOWLEDGMENT,
  })
  if (adminEmail) {
    inserted += await enqueue(db, {
      orderId, reference, recipient: adminEmail, messageType: EMAIL_MESSAGE.ADMIN_NEW_ORDER,
    })
  }
  return inserted
}

/** In the cancellation's own transaction: one per Order (stable key), to the customer email snapshot. */
export async function enqueueCancellationEmail(db, { orderId, reference, customerEmail }) {
  return enqueue(db, { orderId, reference, recipient: customerEmail, messageType: EMAIL_MESSAGE.CUSTOMER_CANCELLATION })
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
