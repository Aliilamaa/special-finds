// The store keeps Beirut days. Neon sessions run in GMT (local PostgreSQL may not), so day boundaries are
// explicit: STORE_TODAY is today's Beirut date and dayStart(date) that date's Beirut midnight as a timestamptz.
const STORE_TODAY = "(now() AT TIME ZONE 'Asia/Beirut')::date"
const dayStart = (date) => `((${date})::timestamp AT TIME ZONE 'Asia/Beirut')`

const ORDER_COLUMNS = `customer_order.id, customer_order.number, customer_order.tracking_id,
  customer_order.checkout_key, customer_order.status, customer_order.payment_status,
  customer_order.payment_method, customer_order.customer_name, customer_order.customer_email,
  customer_order.customer_phone, customer_order.delivery_zone, customer_order.delivery_area,
  customer_order.delivery_address, customer_order.delivery_building, customer_order.delivery_notes,
  customer_order.subtotal_cents, customer_order.delivery_fee_cents, customer_order.total_cents,
  customer_order.placed_at, customer_order.created_at, customer_order.updated_at`

export async function findOrderByCheckoutKey(db, checkoutKey) {
  return (await db.query(`SELECT ${ORDER_COLUMNS} FROM orders customer_order WHERE checkout_key=$1`, [checkoutKey])).rows[0] ?? null
}

export async function lockProducts(db, productIds) {
  return (await db.query(
    'SELECT id FROM products WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE',
    [productIds],
  )).rows
}

/** Product locks are acquired first; these Variant locks use the same row boundary as Inventory and Product Editor. */
export async function lockCheckoutVariants(db, variantIds) {
  await db.query(
    'SELECT id FROM product_variants WHERE id=ANY($1::bigint[]) ORDER BY id FOR UPDATE',
    [variantIds],
  )
  return (await db.query(
    `SELECT variant.id AS variant_id, variant.product_id, variant.combination_key, variant.sku AS variant_sku,
            variant.price_cents, variant.sale_price_cents, variant.stock, variant.media_id, variant.is_active,
            product.status AS product_status, product.name AS product_name, product.sku AS product_sku,
            product.base_price_cents, product.base_sale_price_cents,
            stock.reserved, stock.available,
            COALESCE(options.option_count, 0)::int AS option_count,
            COALESCE(selection.valid_count, 0)::int AS valid_value_count,
            COALESCE(selection.total_count, 0)::int AS mapped_value_count,
            COALESCE(selection.adjustment_cents, 0)::int AS adjustment_cents,
            COALESCE(selection.options, '[]'::jsonb) AS options,
            image.media_file_id AS image_file_id, image.alt_text AS image_alt, image.storage_key AS image_key
     FROM product_variants variant
     JOIN products product ON product.id=variant.product_id
     JOIN variant_stock stock ON stock.variant_id=variant.id
     LEFT JOIN LATERAL (
       SELECT count(*) AS option_count FROM product_options option
       WHERE option.product_id=product.id AND option.is_active
     ) options ON true
     LEFT JOIN LATERAL (
       SELECT count(*) AS total_count,
              count(*) FILTER (WHERE option.is_active AND value.is_active) AS valid_count,
              sum(value.price_adjustment_cents) FILTER (WHERE option.is_active AND value.is_active) AS adjustment_cents,
              jsonb_agg(jsonb_build_object('name', option.name, 'value', value.label)
                ORDER BY option.position, option.id) FILTER (WHERE option.is_active AND value.is_active) AS options
       FROM variant_option_values mapping
       JOIN product_options option ON option.id=mapping.option_id
       JOIN product_option_values value ON value.id=mapping.option_value_id
       WHERE mapping.variant_id=variant.id
     ) selection ON true
     LEFT JOIN LATERAL (
       SELECT association.media_file_id, association.alt_text, media.storage_key
       FROM product_media association JOIN media_files media ON media.id=association.media_file_id
       WHERE association.product_id=product.id AND association.archived_at IS NULL
         AND (association.id=variant.media_id OR variant.media_id IS NULL)
       ORDER BY (association.id=variant.media_id) DESC, association.position, association.id LIMIT 1
     ) image ON true
     WHERE variant.id=ANY($1::bigint[])
     ORDER BY variant.id`,
    [variantIds],
  )).rows
}

export async function findStoreDeliverySettings(db) {
  return (await db.query('SELECT free_delivery, delivery_fee_inside_cents, delivery_fee_outside_cents, order_notification_email, checkout_paused FROM store_settings WHERE id=1')).rows[0]
}

/**
 * The per-contact order caps (security sweep B5.1): orders placed with this email and with this phone in the last
 * 24 hours. Each contact gets a transaction advisory lock first, taken in a fixed order, so two parallel checkouts
 * for the same contact are counted one after the other and cannot both slip under the cap. No row is locked.
 */
export async function lockAndCountContactOrders(db, { email, phone }) {
  const keys = (await db.query(
    "SELECT hashtextextended('order-contact:' || value, 0) AS key FROM unnest(ARRAY['email:' || order_contact_email($1), 'phone:' || $2::text]) AS value ORDER BY 1",
    [email, phone],
  )).rows.map((row) => row.key)
  for (const key of keys) await db.query('SELECT pg_advisory_xact_lock($1::bigint)', [key])
  return (await db.query(
    // One mailbox counts once (022): case, +tags and Gmail dots share an allowance.
    `SELECT (SELECT count(*)::int FROM orders WHERE order_contact_email(customer_email) = order_contact_email($1) AND placed_at > clock_timestamp() - interval '24 hours') AS by_email,
            (SELECT count(*)::int FROM orders WHERE customer_phone = $2 AND placed_at > clock_timestamp() - interval '24 hours') AS by_phone`,
    [email, phone],
  )).rows[0]
}

export async function setCheckoutPaused(db, paused) {
  return (await db.query('UPDATE store_settings SET checkout_paused = $1 WHERE id = 1 RETURNING checkout_paused', [paused])).rows[0].checkout_paused
}

export async function insertOrder(db, values, trackingId) {
  return (await db.query(
    `INSERT INTO orders (
       tracking_id, checkout_key, status, payment_status, payment_method,
       customer_name, customer_email, customer_phone, delivery_zone, delivery_area,
       delivery_address, delivery_building, delivery_notes, subtotal_cents,
       delivery_fee_cents, total_cents, placed_at
     ) VALUES ($1,$2,'pending_confirmation','unpaid','cod',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,clock_timestamp())
     ON CONFLICT DO NOTHING RETURNING ${ORDER_COLUMNS.replaceAll('customer_order.', '')}`,
    [trackingId, values.checkoutKey, values.customer.name, values.customer.email, values.customer.phone,
      values.delivery.zone, values.delivery.area, values.delivery.address, values.delivery.building,
      values.delivery.notes, values.subtotalCents, values.deliveryFeeCents, values.totalCents],
  )).rows[0] ?? null
}

export async function insertOrderItem(db, orderId, lineNumber, line) {
  await db.query(
    `INSERT INTO order_items (
       order_id,line_number,product_id,variant_id,product_name,sku,options,image_file_id,image_alt,image_url,
       quantity,unit_price_cents,sale_price_cents
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [orderId, lineNumber, line.productId, line.variantId, line.productName, line.sku,
      JSON.stringify(line.options), line.imageFileId, line.imageAlt, line.imageUrl, line.quantity,
      line.regularCents, line.saleCents],
  )
}

export async function insertStatusHistory(db, orderId, fromStatus, toStatus, adminId = null) {
  await db.query(
    'INSERT INTO order_status_history(order_id,from_status,to_status,admin_id) VALUES($1,$2,$3,$4)',
    [orderId, fromStatus, toStatus, adminId],
  )
}

export async function insertOrderNotification(db, orderId) {
  await db.query('INSERT INTO admin_notifications(order_id) VALUES($1) ON CONFLICT(order_id) DO NOTHING', [orderId])
}

export async function findOrderItems(db, orderId) {
  return (await db.query(
    `SELECT item.id,item.product_id,item.variant_id,item.product_name,item.sku,item.options,item.image_alt,item.image_url,
            item.quantity,item.unit_price_cents,item.sale_price_cents,item.line_total_cents,
            media.storage_key AS image_key
     FROM order_items item LEFT JOIN media_files media ON media.id=item.image_file_id
     WHERE item.order_id=$1 ORDER BY item.line_number`, [orderId],
  )).rows
}

export async function findOrderHistory(db, orderId) {
  return (await db.query(
    `SELECT history.id,history.from_status,history.to_status,history.created_at,admin.name AS admin_name
     FROM order_status_history history LEFT JOIN admins admin ON admin.id=history.admin_id
     WHERE history.order_id=$1 ORDER BY history.created_at,history.id`, [orderId],
  )).rows
}

export async function findOrderById(db, orderId, { lock = false } = {}) {
  return (await db.query(
    `SELECT ${ORDER_COLUMNS}, payment.whish_public_id, payment.occurred_at AS paid_at,
            reversal.occurred_at AS reversed_at
     FROM orders customer_order
     LEFT JOIN payment_transactions payment ON payment.order_id=customer_order.id AND payment.kind='payment'
     LEFT JOIN payment_transactions reversal ON reversal.order_id=customer_order.id AND reversal.kind='reversal'
     WHERE customer_order.id=$1${lock ? ' FOR UPDATE OF customer_order' : ''}`,
    [orderId],
  )).rows[0] ?? null
}

export async function findTrackedOrder(db, trackingId, phone) {
  return (await db.query(
    `SELECT ${ORDER_COLUMNS} FROM orders customer_order
     WHERE customer_order.tracking_id=$1 AND customer_order.customer_phone=$2`, [trackingId, phone],
  )).rows[0] ?? null
}

const LIKE = (value) => `%${value.replace(/[\\%_]/g, '\\$&')}%`

export async function findOrders(db, filters) {
  const values = []
  const add = (value) => { values.push(value); return `$${values.length}` }
  const where = []
  if (filters.search) {
    const pattern = add(LIKE(filters.search.toLowerCase()))
    where.push(`lower(concat_ws(' ', customer_order.number::text, customer_order.tracking_id, customer_order.customer_name, customer_order.customer_phone)) LIKE ${pattern}`)
  }
  if (filters.status === 'in_progress') where.push("customer_order.status='confirmed'")
  else if (filters.status) where.push(`customer_order.status=${add(filters.status)}`)
  if (filters.payment === 'unpaid') where.push("customer_order.payment_status='unpaid'")
  else if (filters.payment) where.push(`customer_order.payment_status='paid' AND customer_order.payment_method=${add(filters.payment)}`)
  if (filters.period !== 'all') where.push(`customer_order.placed_at >= ${dayStart(`${STORE_TODAY} - (${add(Number(filters.period))}::int - 1)`)}`)
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const filterValues = [...values]
  const limit = add(filters.pageSize)
  const offset = add((filters.page - 1) * filters.pageSize)
  const [totalResult, rowsResult, countsResult] = await Promise.all([
    db.query(`SELECT count(*)::int AS count FROM orders customer_order ${clause}`, filterValues),
    db.query(
      `SELECT ${ORDER_COLUMNS}, payment.occurred_at AS paid_at, reversal.occurred_at AS reversed_at,
              (SELECT COALESCE(sum(quantity),0)::int FROM order_items WHERE order_id=customer_order.id) AS item_count
       FROM orders customer_order
       LEFT JOIN payment_transactions payment ON payment.order_id=customer_order.id AND payment.kind='payment'
       LEFT JOIN payment_transactions reversal ON reversal.order_id=customer_order.id AND reversal.kind='reversal'
       ${clause} ORDER BY customer_order.placed_at DESC,customer_order.id DESC
       LIMIT ${limit} OFFSET ${offset}`,
      values,
    ),
    db.query('SELECT status,count(*)::int AS count FROM orders GROUP BY status'),
  ])
  const total = totalResult.rows[0].count
  const rows = rowsResult.rows
  const countRows = countsResult.rows
  const counts = { all: 0, pending_confirmation: 0, confirmed: 0, out_for_delivery: 0, delivery_failed: 0, cancelled: 0 }
  for (const row of countRows) { counts[row.status] = row.count; counts.all += row.count }
  return { rows, total, counts }
}

export async function updateOrderStatus(db, orderId, status) {
  await db.query('UPDATE orders SET status=$2 WHERE id=$1', [orderId, status])
}

export async function updateOrderPayment(db, orderId, status, method) {
  await db.query('UPDATE orders SET payment_status=$2,payment_method=$3 WHERE id=$1', [orderId, status, method])
}

export async function lockOrderVariants(db, orderId) {
  await db.query(
    `SELECT variant.id FROM product_variants variant
     WHERE variant.id IN (SELECT item.variant_id FROM order_items item WHERE item.order_id=$1)
     ORDER BY variant.id FOR UPDATE`, [orderId],
  )
  return (await db.query(
    `SELECT variant.id AS variant_id,variant.stock,stock.reserved,sum(item.quantity)::int AS quantity
     FROM order_items item JOIN product_variants variant ON variant.id=item.variant_id
     JOIN variant_stock stock ON stock.variant_id=variant.id
     WHERE item.order_id=$1 GROUP BY variant.id,stock.reserved ORDER BY variant.id`, [orderId],
  )).rows
}

export async function changeVariantStock(db, variantId, stock) {
  await db.query('UPDATE product_variants SET stock=$2 WHERE id=$1', [variantId, stock])
}

export async function insertOrderMovement(db, { variantId, change, stockAfter, reason, orderId, adminId }) {
  await db.query(
    `INSERT INTO stock_movements(variant_id,quantity_change,stock_after,reason,source,order_id,admin_id)
     VALUES($1,$2,$3,$4,'order',$5,$6)`,
    [variantId, change, stockAfter, reason, orderId, adminId],
  )
}

export async function findPayment(db, orderId, kind = 'payment') {
  return (await db.query('SELECT * FROM payment_transactions WHERE order_id=$1 AND kind=$2', [orderId, kind])).rows[0] ?? null
}

export async function insertPayment(db, { orderId, kind, method, amountCents, reversesId = null, whishPublicId = null, adminId }) {
  return (await db.query(
    `INSERT INTO payment_transactions(order_id,kind,method,amount_cents,reverses_id,whish_public_id,admin_id,occurred_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()) RETURNING *`,
    [orderId, kind, method, amountCents, reversesId, whishPublicId, adminId],
  )).rows[0]
}

export async function findTransactions(db, filters) {
  const values = []
  const add = (value) => { values.push(value); return `$${values.length}` }
  const where = []
  if (filters.status) where.push(`ledger.kind=${add(filters.status === 'paid' ? 'payment' : 'reversal')}`)
  if (filters.period !== 'all') where.push(`ledger.occurred_at >= ${dayStart(`${STORE_TODAY} - (${add(Number(filters.period))}::int - 1)`)}`)
  if (filters.search) {
    const compact = filters.search.toLowerCase().replace(/\W/g, '')
    const number = filters.search.match(/^#?0*(\d+)$/)?.[1]
    if (number) where.push(`customer_order.number=${add(Number(number))}`)
    else where.push(`lower(concat('tr',ledger.id::text)) LIKE ${add(`%${compact.replace(/[\\%_]/g, '\\$&')}%`)}`)
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const filterValues = [...values]
  const [count, page, sums] = await Promise.all([db.query(`SELECT count(*)::int AS count FROM payment_transactions ledger JOIN orders customer_order ON customer_order.id=ledger.order_id ${clause}`, filterValues), db.query(
    `SELECT ledger.*,customer_order.number AS order_number
     FROM payment_transactions ledger JOIN orders customer_order ON customer_order.id=ledger.order_id
     ${clause} ORDER BY ledger.occurred_at DESC,ledger.id DESC
     LIMIT ${add(filters.pageSize)} OFFSET ${add((filters.page - 1) * filters.pageSize)}`, values,
  ), db.query(
    `SELECT COALESCE(sum(amount_cents) FILTER(WHERE kind='payment'),0)::bigint AS paid,
            COALESCE(sum(-amount_cents) FILTER(WHERE kind='reversal'),0)::bigint AS reversed
     FROM payment_transactions`,
  )])
  return { rows: page.rows, total: count.rows[0].count, totals: sums.rows[0] }
}

export async function revenueFacts(db, days) {
  const rangeSql = `occurred_at >= ${dayStart(`${STORE_TODAY} - ($1::int - 1)`)} AND occurred_at < ${dayStart(`${STORE_TODAY} + 1`)}`
  const previousSql = `occurred_at >= ${dayStart(`${STORE_TODAY} - ($1::int * 2 - 1)`)} AND occurred_at < ${dayStart(`${STORE_TODAY} - ($1::int - 1)`)}`
  const totals = async (clause) => (await db.query(
    `SELECT COALESCE(sum(amount_cents),0)::bigint AS revenue,
            count(DISTINCT order_id) FILTER(WHERE kind='payment')::int AS paid_orders,
            COALESCE(sum(-amount_cents) FILTER(WHERE kind='reversal'),0)::bigint AS reversed
     FROM payment_transactions WHERE ${clause}`, [days],
  )).rows[0]
  // Six independent reads at once: one round trip, not six.
  const [current, previous, series, payments, orderCounts, top] = await Promise.all([totals(rangeSql), totals(previousSql), db.query(
    `WITH days AS (
       SELECT generate_series(${STORE_TODAY}-($1::int-1),${STORE_TODAY},interval '1 day')::date AS day
     ) SELECT to_char(days.day,'YYYY-MM-DD') AS day,COALESCE(sum(transaction.amount_cents),0)::bigint AS value
     FROM days LEFT JOIN payment_transactions transaction ON (transaction.occurred_at AT TIME ZONE 'Asia/Beirut')::date=days.day
     GROUP BY days.day ORDER BY days.day`, [days],
  ).then(({ rows }) => rows), db.query(
    `SELECT COALESCE(sum(amount_cents) FILTER(WHERE kind='payment' AND method='cod' AND ${rangeSql}),0)::bigint AS cod,
            COALESCE(sum(amount_cents) FILTER(WHERE kind='payment' AND method='whish' AND ${rangeSql}),0)::bigint AS whish,
            COALESCE(sum(-amount_cents) FILTER(WHERE kind='reversal' AND ${rangeSql}),0)::bigint AS reversed
     FROM payment_transactions`, [days],
  ).then(({ rows }) => rows[0]), db.query(
    `SELECT count(*) FILTER(WHERE status='confirmed' AND payment_status='unpaid')::int AS unpaid,
            count(*) FILTER(WHERE status='cancelled' AND placed_at >= ${dayStart(`${STORE_TODAY}-($1::int-1)`)})::int AS cancelled
     FROM orders`, [days],
  ).then(({ rows }) => rows[0]), db.query(
    `SELECT item.product_id,item.product_name,item.image_alt,media.storage_key AS image_key,
            sum(item.quantity)::int AS sold,sum(item.line_total_cents)::bigint AS revenue
     FROM order_items item JOIN payment_transactions payment ON payment.order_id=item.order_id AND payment.kind='payment'
     LEFT JOIN payment_transactions reversal ON reversal.order_id=item.order_id AND reversal.kind='reversal'
     LEFT JOIN media_files media ON media.id=item.image_file_id
     WHERE payment.occurred_at >= ${dayStart(`${STORE_TODAY}-($1::int-1)`)} AND reversal.id IS NULL
     GROUP BY item.product_id,item.product_name,item.image_alt,media.storage_key
     ORDER BY revenue DESC,item.product_name,item.product_id LIMIT 6`, [days],
  ).then(({ rows }) => rows)])
  return { current, previous, series, payments: { ...payments, ...orderCounts }, top }
}

export async function overviewFacts(db) {
  const [counts, recent] = await Promise.all([db.query(
    `SELECT count(*) FILTER(WHERE status='pending_confirmation')::int AS pending,
            count(*) FILTER(WHERE status='confirmed')::int AS confirmed FROM orders`,
  ).then(({ rows }) => rows[0]), db.query(
    `SELECT ${ORDER_COLUMNS},(SELECT COALESCE(sum(quantity),0)::int FROM order_items WHERE order_id=customer_order.id) AS item_count,
            payment.occurred_at AS paid_at,reversal.occurred_at AS reversed_at
     FROM orders customer_order
     LEFT JOIN payment_transactions payment ON payment.order_id=customer_order.id AND payment.kind='payment'
     LEFT JOIN payment_transactions reversal ON reversal.order_id=customer_order.id AND reversal.kind='reversal'
     ORDER BY customer_order.placed_at DESC,customer_order.id DESC LIMIT 5`,
  ).then(({ rows }) => rows)])
  return { counts, recent }
}

export async function findNotifications(db) {
  return (await db.query(
    `SELECT notification.id,notification.read_at,notification.created_at,customer_order.id AS order_id,
            customer_order.number,customer_order.customer_name,customer_order.total_cents,
            (SELECT COALESCE(sum(quantity),0)::int FROM order_items WHERE order_id=customer_order.id) AS item_count
     FROM admin_notifications notification JOIN orders customer_order ON customer_order.id=notification.order_id
     -- Every unread one (the bell counts them all) and the 50 newest: the drawer never grows with order history.
     WHERE notification.read_at IS NULL OR notification.id IN (
       SELECT id FROM admin_notifications ORDER BY created_at DESC,id DESC LIMIT 50
     )
     ORDER BY notification.created_at DESC,notification.id DESC`,
  )).rows
}

export async function setNotificationRead(db, id, read) {
  return (await db.query(
    `UPDATE admin_notifications SET read_at=CASE WHEN $2 THEN COALESCE(read_at,clock_timestamp()) ELSE NULL END
     WHERE id=$1 RETURNING id`, [id, read],
  )).rowCount
}

export async function deleteNotification(db, id) {
  return (await db.query('DELETE FROM admin_notifications WHERE id=$1', [id])).rowCount
}

export async function markAllNotificationsRead(db) {
  await db.query('UPDATE admin_notifications SET read_at=COALESCE(read_at,clock_timestamp())')
}
