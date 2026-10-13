// Inventory: one row per active Variant (the unit of stock), across every
// Product lifecycle, as the Admin Inventory page has always listed them.
// On hand is product_variants.stock; Reserved and Available come from the
// variant_stock view (pending_confirmation + confirmed order lines).

const STATE = `CASE
  WHEN stock.available = 0 THEN 'out_of_stock'
  WHEN variant.low_stock_threshold IS NOT NULL AND stock.available <= variant.low_stock_threshold THEN 'low_stock'
  ELSE 'in_stock' END`

const ROWS = `
  SELECT variant.id AS variant_id, product.id AS product_id, product.name AS product_name, product.status AS product_status,
         product.created_at AS product_created_at, product.category_id,
         CASE WHEN variant.combination_key = '' THEN product.sku ELSE variant.sku END AS sku,
         COALESCE((
           SELECT string_agg(value.label, ' / ' ORDER BY option.position, option.id)
           FROM variant_option_values map
           JOIN product_options option ON option.id = map.option_id
           JOIN product_option_values value ON value.id = map.option_value_id
           WHERE map.variant_id = variant.id
         ), '') AS options,
         (SELECT media.storage_key FROM product_media association JOIN media_files media ON media.id = association.media_file_id
          WHERE association.product_id = product.id AND association.archived_at IS NULL
          ORDER BY association.position, association.id LIMIT 1) AS image_key,
         variant.stock AS on_hand, stock.reserved, stock.available, variant.low_stock_threshold AS threshold,
         ${STATE} AS stock_state
  FROM product_variants variant
  JOIN products product ON product.id = variant.product_id
  JOIN variant_stock stock ON stock.variant_id = variant.id
  WHERE variant.is_active`

const LIKE = (value) => `%${value.replace(/[\\%_]/g, '\\$&')}%`

/** `filters`: { page, pageSize, search, category, status } (validated). */
export async function findInventory(db, filters) {
  const values = []
  const add = (value) => { values.push(value); return `$${values.length}` }
  const where = []
  for (const word of filters.search.toLowerCase().split(/\s+/).filter(Boolean)) {
    where.push(`lower(concat_ws(' ', row.product_name, row.sku, row.options)) LIKE ${add(LIKE(word))}`)
  }
  if (filters.category) {
    where.push(`row.category_id IN (
      WITH RECURSIVE scope AS (
        SELECT id FROM categories WHERE slug = ${add(filters.category)}
        UNION ALL SELECT child.id FROM categories child JOIN scope ON child.parent_id = scope.id
      ) SELECT id FROM scope)`)
  }
  const scoped = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const status = filters.status === 'alerts'
    ? "row.stock_state <> 'in_stock'"
    : filters.status ? `row.stock_state = ${add(filters.status)}` : 'true'
  const countValues = [...values]
  // Low stock leads the alerts (still sellable, worth restocking first).
  const order = filters.status === 'alerts' ? "CASE row.stock_state WHEN 'low_stock' THEN 0 ELSE 1 END, " : ''
  // The counts and the page are independent: one round trip, not two.
  const [counts, rows] = await Promise.all([db.query(
    `WITH row AS (${ROWS}) SELECT
       count(*)::int AS all_rows,
       count(*) FILTER (WHERE row.stock_state = 'in_stock')::int AS in_stock,
       count(*) FILTER (WHERE row.stock_state = 'low_stock')::int AS low_stock,
       count(*) FILTER (WHERE row.stock_state = 'out_of_stock')::int AS out_of_stock,
       count(*) FILTER (WHERE ${status})::int AS total
     FROM row ${scoped}`,
    countValues,
  ).then((result) => result.rows[0]), db.query(
    `WITH row AS (${ROWS}) SELECT row.* FROM row ${scoped ? `${scoped} AND` : 'WHERE'} ${status}
     ORDER BY ${order}row.product_created_at DESC, row.product_id DESC, row.variant_id
     LIMIT ${add(filters.pageSize)} OFFSET ${add((filters.page - 1) * filters.pageSize)}`,
    values,
  ).then((result) => result.rows)])
  return { rows, counts }
}

/** The same rows' state counts over the whole Inventory (Overview's Restock needed = out_of_stock). */
export async function inventoryCounts(db) {
  return (await db.query(
    `WITH row AS (${ROWS}) SELECT
       count(*)::int AS all_rows,
       count(*) FILTER (WHERE row.stock_state = 'in_stock')::int AS in_stock,
       count(*) FILTER (WHERE row.stock_state = 'low_stock')::int AS low_stock,
       count(*) FILTER (WHERE row.stock_state = 'out_of_stock')::int AS out_of_stock
     FROM row`,
  )).rows[0]
}

export async function findInventoryRow(db, variantId) {
  return (await db.query(`WITH row AS (${ROWS}) SELECT * FROM row WHERE variant_id = $1`, [variantId])).rows[0] ?? null
}

/** Locks one active Variant's stock for an adjustment; Reserved is read after the lock. */
export async function lockVariantStock(db, variantId) {
  const variant = (await db.query('SELECT id, stock FROM product_variants WHERE id = $1 AND is_active FOR UPDATE', [variantId])).rows[0]
  if (!variant) return null
  const { reserved } = (await db.query('SELECT reserved FROM variant_stock WHERE variant_id = $1', [variantId])).rows[0]
  return { stock: variant.stock, reserved: Number(reserved) }
}

export async function setVariantStock(db, variantId, stock) {
  await db.query('UPDATE product_variants SET stock = $2 WHERE id = $1', [variantId, stock])
}

export async function setVariantThreshold(db, variantId, threshold) {
  return (await db.query('UPDATE product_variants SET low_stock_threshold = $2 WHERE id = $1 AND is_active RETURNING id', [variantId, threshold])).rowCount
}

/**
 * The one writer of stock history, for the Product Editor ('product_editor',
 * reason 'correction') and Inventory Adjust ('inventory', a chosen reason).
 * Order movements (order_dispatch, delivery_failed_return) arrive with Step 5.
 */
export async function insertStockMovement(db, { variantId, change, after, reason, source, note = null, adminId = null }) {
  await db.query(
    'INSERT INTO stock_movements (variant_id, quantity_change, stock_after, reason, source, note, admin_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [variantId, change, after, reason, source, note, adminId],
  )
}

export async function findMovements(db, variantId, { page, pageSize }) {
  const [total, rows] = await Promise.all([db.query('SELECT count(*)::int AS count FROM stock_movements WHERE variant_id = $1', [variantId]).then((result) => result.rows[0].count), db.query(
    `SELECT movement.id, movement.quantity_change, movement.stock_after, movement.reason, movement.source, movement.note, movement.created_at,
            admin.name AS admin_name, customer_order.number AS order_number
     FROM stock_movements movement
     LEFT JOIN admins admin ON admin.id = movement.admin_id
     LEFT JOIN orders customer_order ON customer_order.id = movement.order_id
     WHERE movement.variant_id = $1
     ORDER BY movement.created_at DESC, movement.id DESC
     LIMIT $2 OFFSET $3`,
    [variantId, pageSize, (page - 1) * pageSize],
  ).then((result) => result.rows)])
  return { rows, total }
}
