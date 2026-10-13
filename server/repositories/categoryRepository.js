const CATEGORY_SELECT = `
  SELECT category.id, category.parent_id, category.name, category.slug, category.position,
         category.is_active, category.image_file_id,
         media.storage_key AS image_storage_key, media.original_filename AS image_filename,
         media.content_type AS image_content_type, media.byte_size AS image_byte_size,
         COALESCE(products.count, 0)::int AS direct_product_count,
         COALESCE(active_products.count, 0)::int AS direct_active_product_count,
         COALESCE(children.count, 0)::int AS child_count
  FROM categories AS category
  LEFT JOIN media_files AS media ON media.id = category.image_file_id
  LEFT JOIN (
    SELECT category_id, count(*) AS count
    FROM products
    WHERE category_id IS NOT NULL
    GROUP BY category_id
  ) AS products ON products.category_id = category.id
  LEFT JOIN (
    SELECT category_id, count(*) AS count
    FROM products
    WHERE category_id IS NOT NULL AND status = 'active'
    GROUP BY category_id
  ) AS active_products ON active_products.category_id = category.id
  LEFT JOIN (
    SELECT parent_id, count(*) AS count
    FROM categories
    WHERE parent_id IS NOT NULL
    GROUP BY parent_id
  ) AS children ON children.parent_id = category.id`

export async function findCategories(db) {
  const result = await db.query(`${CATEGORY_SELECT} ORDER BY category.position, category.id`)
  return result.rows
}

export async function findCategoryById(db, id, { lock = false } = {}) {
  const result = await db.query(
    `SELECT id, parent_id, name, slug, position, is_active, image_file_id
     FROM categories
     WHERE id = $1
     ${lock ? 'FOR UPDATE' : ''}`,
    [id],
  )
  return result.rows[0] ?? null
}

export async function findMediaById(db, id) {
  const result = await db.query(
    `SELECT id, storage_key, original_filename, content_type, byte_size
     FROM media_files
     WHERE id = $1`,
    [id],
  )
  return result.rows[0] ?? null
}

export async function findCategoryDescendantIds(db, id) {
  const result = await db.query(
    `WITH RECURSIVE descendants AS (
       SELECT id FROM categories WHERE parent_id = $1
       UNION ALL
       SELECT category.id
       FROM categories AS category
       JOIN descendants ON category.parent_id = descendants.id
     )
     SELECT id FROM descendants`,
    [id],
  )
  return result.rows.map((row) => String(row.id))
}

export async function lockCategorySlug(db) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('special-finds-category-slug'))")
}

export async function findCategorySlugs(db, base) {
  const result = await db.query(
    `SELECT slug
     FROM categories
     WHERE slug = $1 OR slug LIKE $1 || '-%'`,
    [base],
  )
  return result.rows.map((row) => row.slug)
}

export async function findSiblingByName(db, parentId, name, exceptId = null) {
  const result = await db.query(
    `SELECT id
     FROM categories
     WHERE parent_id IS NOT DISTINCT FROM $1
       AND lower(name) = lower($2)
       AND ($3::bigint IS NULL OR id <> $3)`,
    [parentId, name, exceptId],
  )
  return result.rows[0] ?? null
}

export async function insertCategory(db, values) {
  const result = await db.query(
    `INSERT INTO categories (parent_id, name, slug, position, image_file_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [values.parentId, values.name, values.slug, values.position, values.imageMediaId],
  )
  return result.rows[0]
}

export async function updateCategory(db, id, values) {
  const result = await db.query(
    `UPDATE categories
     SET parent_id = $2, name = $3, position = $4, image_file_id = $5
     WHERE id = $1
     RETURNING id`,
    [id, values.parentId, values.name, values.position, values.imageMediaId],
  )
  return result.rows[0] ?? null
}

export async function updateCategoryStatus(db, id, isActive) {
  const result = await db.query(
    'UPDATE categories SET is_active = $2 WHERE id = $1 RETURNING id',
    [id, isActive],
  )
  return result.rows[0] ?? null
}

export async function categoryDeleteBlockers(db, id) {
  const result = await db.query(
    `SELECT
       (SELECT count(*)::int FROM categories WHERE parent_id = $1) AS child_count,
       (SELECT count(*)::int FROM products WHERE category_id = $1) AS product_count`,
    [id],
  )
  return result.rows[0]
}

export async function categoryActiveProductCount(db, id) {
  return Number((await db.query(
    `WITH RECURSIVE category_scope AS (
       SELECT id FROM categories WHERE id = $1
       UNION ALL
       SELECT category.id FROM categories AS category JOIN category_scope ON category.parent_id = category_scope.id
     )
     SELECT count(*)::int AS count
     FROM products
     WHERE status = 'active' AND category_id IN (SELECT id FROM category_scope)`,
    [id],
  )).rows[0].count)
}

export async function deleteCategory(db, id) {
  const result = await db.query('DELETE FROM categories WHERE id = $1 RETURNING id', [id])
  return result.rows[0] ?? null
}
