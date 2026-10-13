const BRAND_SELECT = `
  SELECT brand.id, brand.name, brand.slug, brand.position, brand.is_active, brand.logo_file_id,
         media.storage_key AS logo_storage_key, media.original_filename AS logo_filename,
         media.content_type AS logo_content_type, media.byte_size AS logo_byte_size,
         COALESCE(products.count, 0)::int AS product_count,
         COALESCE(active_products.count, 0)::int AS active_product_count
  FROM brands AS brand
  LEFT JOIN media_files AS media ON media.id = brand.logo_file_id
  LEFT JOIN (
    SELECT brand_id, count(*) AS count
    FROM products
    WHERE brand_id IS NOT NULL
    GROUP BY brand_id
  ) AS products ON products.brand_id = brand.id
  LEFT JOIN (
    SELECT brand_id, count(*) AS count
    FROM products
    WHERE brand_id IS NOT NULL AND status = 'active'
    GROUP BY brand_id
  ) AS active_products ON active_products.brand_id = brand.id`

export async function findBrands(db) {
  return (await db.query(`${BRAND_SELECT} ORDER BY brand.position, brand.id`)).rows
}

export async function findBrandById(db, id, { lock = false } = {}) {
  const result = await db.query(
    `SELECT id, name, slug, position, is_active, logo_file_id
     FROM brands
     WHERE id = $1
     ${lock ? 'FOR UPDATE' : ''}`,
    [id],
  )
  return result.rows[0] ?? null
}

export async function findBrandMediaById(db, id) {
  const result = await db.query(
    `SELECT id, storage_key, original_filename, content_type, byte_size
     FROM media_files
     WHERE id = $1`,
    [id],
  )
  return result.rows[0] ?? null
}

export async function lockBrandSlug(db) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('special-finds-brand-slug'))")
}

export async function findBrandSlugs(db, base) {
  const result = await db.query(
    `SELECT slug FROM brands WHERE slug = $1 OR slug LIKE $1 || '-%'`,
    [base],
  )
  return result.rows.map((row) => row.slug)
}

export async function findBrandByName(db, name, exceptId = null) {
  const result = await db.query(
    `SELECT id FROM brands
     WHERE lower(name) = lower($1)
       AND ($2::bigint IS NULL OR id <> $2)`,
    [name, exceptId],
  )
  return result.rows[0] ?? null
}

export async function insertBrand(db, values) {
  const result = await db.query(
    `INSERT INTO brands (name, slug, position, logo_file_id)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [values.name, values.slug, values.position, values.logoMediaId],
  )
  return result.rows[0]
}

export async function updateBrand(db, id, values) {
  const result = await db.query(
    `UPDATE brands
     SET name = $2, position = $3, logo_file_id = $4
     WHERE id = $1
     RETURNING id`,
    [id, values.name, values.position, values.logoMediaId],
  )
  return result.rows[0] ?? null
}

export async function updateBrandStatus(db, id, isActive) {
  const result = await db.query('UPDATE brands SET is_active = $2 WHERE id = $1 RETURNING id', [id, isActive])
  return result.rows[0] ?? null
}

export async function brandProductCount(db, id) {
  return Number((await db.query('SELECT count(*)::int AS count FROM products WHERE brand_id = $1', [id])).rows[0].count)
}

export async function brandActiveProductCount(db, id) {
  return Number((await db.query("SELECT count(*)::int AS count FROM products WHERE brand_id = $1 AND status = 'active'", [id])).rows[0].count)
}

export async function deleteBrand(db, id) {
  return (await db.query('DELETE FROM brands WHERE id = $1 RETURNING id', [id])).rows[0] ?? null
}
