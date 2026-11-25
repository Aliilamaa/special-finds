const CATEGORY_ANCESTORS = `
  WITH RECURSIVE category_ancestors AS (
    SELECT id AS descendant_id, id AS ancestor_id, parent_id FROM categories
    UNION ALL
    SELECT path.descendant_id, parent.id, parent.parent_id
    FROM category_ancestors AS path JOIN categories AS parent ON parent.id = path.parent_id
  )`

export async function findPublicProductRows(db, filters) {
  const values = []
  const add = (value) => { values.push(value); return `$${values.length}` }
  const where = ["product.status = 'active'"]
  if (filters.slug) where.push(`product.slug = ${add(filters.slug)}`)
  if (filters.category) {
    const slug = add(filters.category)
    where.push(`category.is_active AND NOT EXISTS (SELECT 1 FROM category_ancestors hidden JOIN categories ancestor ON ancestor.id=hidden.ancestor_id WHERE hidden.descendant_id=category.id AND NOT ancestor.is_active) AND EXISTS (SELECT 1 FROM category_ancestors scope JOIN categories ancestor ON ancestor.id=scope.ancestor_id WHERE scope.descendant_id=category.id AND ancestor.slug=${slug})`)
  }
  if (filters.brand) where.push(`brand.is_active AND brand.slug = ${add(filters.brand)}`)
  for (const term of filters.search.toLowerCase().split(/\s+/).filter(Boolean)) {
    // A shopper's % and _ are literal characters, not LIKE wildcards (backslash is LIKE's escape).
    const pattern = add(`%${term.replace(/[\\%_]/g, '\\$&')}%`)
    where.push(`lower(concat_ws(' ', product.name, CASE WHEN brand.is_active THEN brand.name END, CASE WHEN category.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM category_ancestors hidden JOIN categories ancestor ON ancestor.id=hidden.ancestor_id WHERE hidden.descendant_id=category.id AND NOT ancestor.is_active) THEN (SELECT string_agg(ancestor.name, ' ') FROM category_ancestors path JOIN categories ancestor ON ancestor.id=path.ancestor_id WHERE path.descendant_id=category.id) END)) LIKE ${pattern}`)
  }
  const limit = filters.limit == null ? '' : ` LIMIT ${add(filters.limit)}`
  return (await db.query(
    `${CATEGORY_ANCESTORS}
     SELECT product.id, product.slug, product.name, product.description, product.base_price_cents,
            product.base_sale_price_cents, product.is_best_seller, product.kd_position,
            CASE WHEN brand.is_active THEN brand.id END AS brand_id,
            CASE WHEN brand.is_active THEN brand.name END AS brand_name,
            CASE WHEN brand.is_active THEN brand.slug END AS brand_slug,
            CASE WHEN category.id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM category_ancestors hidden JOIN categories ancestor ON ancestor.id=hidden.ancestor_id
              WHERE hidden.descendant_id=category.id AND NOT ancestor.is_active
            ) THEN category.id END AS category_id,
            CASE WHEN category.id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM category_ancestors hidden JOIN categories ancestor ON ancestor.id=hidden.ancestor_id
              WHERE hidden.descendant_id=category.id AND NOT ancestor.is_active
            ) THEN category.name END AS category_name,
            CASE WHEN category.id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM category_ancestors hidden JOIN categories ancestor ON ancestor.id=hidden.ancestor_id
              WHERE hidden.descendant_id=category.id AND NOT ancestor.is_active
            ) THEN category.slug END AS category_slug
     FROM products product
     LEFT JOIN brands brand ON brand.id=product.brand_id
     LEFT JOIN categories category ON category.id=product.category_id
     WHERE ${where.join(' AND ')}
       AND (
         NOT EXISTS (
           SELECT 1 FROM product_media pending_association
           JOIN product_save_stage_media stage ON stage.media_file_id=pending_association.media_file_id
           JOIN product_save_storage_attempts attempt USING(operation_key,client_image_key)
           WHERE pending_association.product_id=product.id AND pending_association.archived_at IS NULL
             AND attempt.purpose='public_promotion' AND attempt.state='writing'
         )
         OR EXISTS (
           SELECT 1 FROM product_media ready_association JOIN media_files ready_media ON ready_media.id=ready_association.media_file_id
           WHERE ready_association.product_id=product.id AND ready_association.archived_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM product_save_stage_media stage
               JOIN product_save_storage_attempts attempt USING(operation_key,client_image_key)
               WHERE stage.media_file_id=ready_media.id AND attempt.storage_key=ready_media.storage_key
                 AND attempt.purpose='public_promotion' AND attempt.state='writing'
             )
         )
         OR EXISTS (
           SELECT 1 FROM product_media previous_media
           WHERE previous_media.product_id=product.id AND previous_media.archived_at IS NOT NULL
         )
       )
     ORDER BY product.id${limit}`,
    values,
  )).rows
}

export async function findPublicProductRowsBySlug(db, slug) {
  const rows = await findPublicProductRows(db, { slug, category: '', brand: '', sort: '', search: '' })
  return rows[0] ?? null
}

// One statement (one round trip, one snapshot): each fact list comes back as a JSON array in its
// original order. JSON makes bigint ids numbers; every caller already reads them through String()/Number().
const factList = (select, order) => `(SELECT COALESCE(json_agg(fact ORDER BY ${order}), '[]'::json) FROM (${select}) fact)`

const FACTS = `SELECT
  ${factList(`SELECT association.id,association.product_id,association.alt_text,association.position,media.storage_key
    FROM product_media association JOIN media_files media ON media.id=association.media_file_id
    WHERE association.product_id=ANY($1::bigint[]) AND (
      (association.archived_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM product_save_stage_media stage
        JOIN product_save_storage_attempts attempt USING(operation_key,client_image_key)
        WHERE stage.media_file_id=media.id AND attempt.storage_key=media.storage_key
          AND attempt.purpose='public_promotion' AND attempt.state='writing'
      ))
      OR (association.archived_at IS NOT NULL AND EXISTS (
        SELECT 1 FROM product_media pending_association
        JOIN product_save_stage_media stage ON stage.media_file_id=pending_association.media_file_id
        JOIN product_save_storage_attempts attempt USING(operation_key,client_image_key)
        WHERE pending_association.product_id=association.product_id AND pending_association.archived_at IS NULL
          AND attempt.purpose='public_promotion' AND attempt.state='writing'
      ))
    )`, 'fact.product_id,fact.position,fact.id')} AS media,
  ${factList(`SELECT id,product_id,name,position FROM product_options WHERE product_id=ANY($1::bigint[]) AND is_active`, 'fact.product_id,fact.position,fact.id')} AS options,
  ${factList(`SELECT value.id,option.product_id,value.option_id,value.label,value.position,value.price_adjustment_cents,value.media_id,option.position AS option_position
    FROM product_option_values value JOIN product_options option ON option.id=value.option_id
    WHERE option.product_id=ANY($1::bigint[]) AND option.is_active AND value.is_active`, 'fact.product_id,fact.option_position,fact.option_id,fact.position,fact.id')} AS values,
  ${factList(`SELECT variant.id,variant.product_id,variant.price_cents,variant.sale_price_cents,variant.media_id,
           variant.low_stock_threshold,stock.available
    FROM product_variants variant JOIN variant_stock stock ON stock.variant_id=variant.id
    WHERE variant.product_id=ANY($1::bigint[]) AND variant.is_active`, 'fact.product_id,fact.id')} AS variants,
  ${factList(`SELECT mapping.variant_id,mapping.option_id,mapping.option_value_id,option.position AS option_position
    FROM variant_option_values mapping
    JOIN product_variants variant ON variant.id=mapping.variant_id
    JOIN product_options option ON option.id=mapping.option_id AND option.is_active
    JOIN product_option_values value ON value.id=mapping.option_value_id AND value.is_active
    WHERE variant.product_id=ANY($1::bigint[]) AND variant.is_active`, 'fact.variant_id,fact.option_position,fact.option_id')} AS mappings`

export async function findPublicProductFacts(db, productIds) {
  if (!productIds.length) return { media: [], options: [], values: [], variants: [], mappings: [] }
  return (await db.query(FACTS, [productIds])).rows[0]
}
