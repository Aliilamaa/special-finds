const PRODUCT_SELECT = `
  SELECT product.*, product.updated_at::text AS revision, brand.name AS brand_name, brand.slug AS brand_slug,
         category.name AS category_name, category.slug AS category_slug
  FROM products AS product
  LEFT JOIN brands AS brand ON brand.id = product.brand_id
  LEFT JOIN categories AS category ON category.id = product.category_id`

export async function findProduct(db, id, { lock = false } = {}) {
  return (await db.query(
    `${lock ? "WITH catalog_lock AS (SELECT pg_advisory_xact_lock(hashtext('special-finds-catalog-status'))) " : ''}
     ${PRODUCT_SELECT}${lock ? ' CROSS JOIN catalog_lock' : ''}
     WHERE product.id = $1${lock ? ' FOR UPDATE OF product' : ''}`,
    [id],
  )).rows[0] ?? null
}

export async function findProductParts(db, id, { parallel = false } = {}) {
  const queries = [
    () => db.query(
      `SELECT association.id, association.media_file_id, association.alt_text, association.position,
              association.archived_at, media.storage_key, media.original_filename,
              media.content_type, media.byte_size
       FROM product_media AS association
       JOIN media_files AS media ON media.id = association.media_file_id
       WHERE association.product_id = $1
       ORDER BY association.archived_at NULLS FIRST, association.position, association.id`,
      [id],
    ),
    () => db.query('SELECT * FROM product_options WHERE product_id = $1 ORDER BY position, id', [id]),
    () => db.query(
      `SELECT value.* FROM product_option_values AS value
       JOIN product_options AS option ON option.id = value.option_id
       WHERE option.product_id = $1 ORDER BY option.position, value.position, value.id`,
      [id],
    ),
    () => db.query(
      `SELECT variant.*, stock.reserved, stock.available
       FROM product_variants AS variant
       JOIN variant_stock AS stock ON stock.variant_id = variant.id
       WHERE variant.product_id = $1 ORDER BY variant.id`,
      [id],
    ),
    () => db.query(
      `SELECT mapping.variant_id, mapping.option_id, mapping.option_value_id
       FROM variant_option_values AS mapping
       JOIN product_variants AS variant ON variant.id = mapping.variant_id
       WHERE variant.product_id = $1 ORDER BY mapping.variant_id, mapping.option_id`,
      [id],
    ),
  ]
  const results = []
  if (parallel) {
    results.push(...await Promise.all(queries.map((query) => query())))
  } else {
    for (const query of queries) results.push(await query())
  }
  const [media, options, values, variants, mappings] = results
  return {
    media: media.rows,
    options: options.rows,
    values: values.rows,
    variants: variants.rows,
    mappings: mappings.rows,
  }
}

export async function findProducts(db, filters) {
  const where = []
  const values = []
  const add = (value) => { values.push(value); return `$${values.length}` }
  if (filters.search) {
    const at = add(`%${filters.search}%`)
    where.push(`(product.name ILIKE ${at} OR product.sku ILIKE ${at})`)
  }
  if (filters.status) where.push(`product.status = ${add(filters.status)}`)
  if (filters.category) {
    const category = add(filters.category)
    where.push(`product.category_id IN (
      WITH RECURSIVE category_scope(id) AS (
        SELECT id FROM categories WHERE slug = ${category}
        UNION ALL
        SELECT child.id FROM categories child JOIN category_scope parent ON child.parent_id = parent.id
      ) SELECT id FROM category_scope
    )`)
  }
  if (filters.brand) where.push(`brand.slug = ${add(filters.brand)}`)
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const filterValues = [...values]
  const limit = add(filters.pageSize)
  const offset = add((filters.page - 1) * filters.pageSize)
  const [count, result] = await Promise.all([
    db.query(`SELECT count(*)::int AS count FROM products AS product LEFT JOIN brands AS brand ON brand.id = product.brand_id LEFT JOIN categories AS category ON category.id = product.category_id ${clause}`, filterValues),
    db.query(
      `${PRODUCT_SELECT}
       ${clause}
       ORDER BY product.created_at DESC, product.id DESC
       LIMIT ${limit} OFFSET ${offset}`,
      values,
    ),
  ])
  return { rows: result.rows, total: count.rows[0].count }
}

export async function productListFacts(db, ids) {
  if (!ids.length) return { media: [], stock: [] }
  const [media, stock] = await Promise.all([
    db.query(
      `SELECT DISTINCT ON (association.product_id) association.product_id, association.alt_text,
              media.storage_key
       FROM product_media AS association
       JOIN media_files AS media ON media.id = association.media_file_id
       WHERE association.product_id = ANY($1::bigint[]) AND association.archived_at IS NULL
       ORDER BY association.product_id, association.position, association.id`,
      [ids],
    ),
    db.query(
      `SELECT variant.product_id,
              sum(stock.on_hand)::bigint AS on_hand,
              sum(stock.reserved)::bigint AS reserved,
              sum(stock.available)::bigint AS available
       FROM product_variants AS variant
       JOIN variant_stock AS stock ON stock.variant_id = variant.id
       WHERE variant.product_id = ANY($1::bigint[]) AND variant.is_active
       GROUP BY variant.product_id`,
      [ids],
    ),
  ])
  return { media: media.rows, stock: stock.rows }
}

export async function productCounts(db) {
  const rows = (await db.query('SELECT status, count(*)::int AS count FROM products GROUP BY status')).rows
  const counts = { all: 0, draft: 0, active: 0, archived: 0 }
  for (const row of rows) { counts[row.status] = row.count; counts.all += row.count }
  return counts
}
