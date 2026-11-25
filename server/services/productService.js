import { createHash } from 'node:crypto'
import { withTransaction } from '../db/pool.js'
import {
  findProduct,
  findProductParts,
  findProducts,
  productCounts,
  productListFacts,
} from '../repositories/productRepository.js'
import { HttpError } from '../utils/http-error.js'
import { availableQuantity, needsBelowReservedAcknowledgement, stockMovement, stockState, variantPrice } from '../domain/product.js'

const notFound = () => new HttpError(404, 'product_not_found', 'Product not found.')
const conflict = (code, message, fields) => new HttpError(409, code, message, fields ? { fields } : undefined)
const invalid = (fields) => new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })

const SKU_TAKEN = 'This SKU is already in use. Enter a unique SKU.'
const creationHash = (values) => createHash('sha256').update(JSON.stringify(values)).digest('hex')

/**
 * The payload fields (productSku, variants.<index>.sku) whose SKU is in `taken` (lowercase keys owned
 * elsewhere) or repeats an earlier one in the same payload: the registry is one case-insensitive namespace.
 */
function skuFields(values, taken) {
  const fields = {}
  const seen = new Set()
  for (const [field, sku] of [['productSku', values.productSku], ...values.variants.map((variant, index) => [`variants.${index}.sku`, variant.sku])]) {
    if (!sku) continue
    const key = sku.toLowerCase()
    if (taken.has(key) || seen.has(key)) fields[field] = SKU_TAKEN
    seen.add(key)
  }
  return fields
}

const skuTaken = (fields) => new HttpError(409, 'sku_taken', SKU_TAKEN, { fields })

function translate(error, values) {
  if (error instanceof HttpError) return error
  if (error?.code === '23505' && /sku_registry/.test(error.constraint ?? '')) {
    // A SKU taken between the pre-check and the write: the constraint names it ("Key (sku_key)=(…)").
    const key = /\(sku_key\)=\((.*)\)/.exec(error.detail ?? '')?.[1]
    const fields = values ? skuFields(values, new Set(key ? [key] : [])) : {}
    return skuTaken(Object.keys(fields).length ? fields : { productSku: SKU_TAKEN })
  }
  if (error?.code === '23505') return conflict('product_conflict', 'Product data conflicts with an existing record.')
  if (error?.code === '23503') return conflict('product_dependency_conflict', 'A referenced item changed. Refresh and try again.')
  if (error?.code === '23514') return invalid({ product: 'Product values do not satisfy the required rules.' })
  return error
}

function slugBase(name) {
  return name.normalize('NFKD').replace(/\p{Mark}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'product'
}

async function allocateSlug(db, name) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('special-finds-product-slug'))")
  const base = slugBase(name).slice(0, 100)
  const rows = (await db.query(`SELECT slug FROM products WHERE slug = $1 OR slug LIKE $1 || '-%'`, [base])).rows
  const taken = new Set(rows.map(({ slug }) => slug))
  if (!taken.has(base)) return base
  for (let suffix = 2; ; suffix += 1) {
    const ending = `-${suffix}`
    const value = `${base.slice(0, 100 - ending.length)}${ending}`
    if (!taken.has(value)) return value
  }
}

function productDto(row, parts, baseUrl) {
  const valuesByOption = new Map(parts.options.map((option) => [String(option.id), []]))
  for (const value of parts.values) valuesByOption.get(String(value.option_id))?.push({
    id: String(value.id), key: `value:${value.id}`, label: value.label, position: value.position,
    isActive: value.is_active, priceAdjustmentCents: value.price_adjustment_cents,
    mediaId: value.media_id == null ? null : String(value.media_id),
  })
  const options = parts.options.map((option) => ({
    id: String(option.id), key: `option:${option.id}`, name: option.name, position: option.position,
    isActive: option.is_active, values: valuesByOption.get(String(option.id)) ?? [],
  }))
  const optionById = new Map(options.map((option) => [option.id, option]))
  const valueById = new Map(options.flatMap((option) => option.values.map((value) => [value.id, { ...value, option }])))
  const mappings = new Map()
  for (const mapping of parts.mappings) {
    const list = mappings.get(String(mapping.variant_id)) ?? []
    list.push({ optionId: String(mapping.option_id), valueId: String(mapping.option_value_id) })
    mappings.set(String(mapping.variant_id), list)
  }
  const media = parts.media.map((item) => ({
    id: String(item.id), key: `media:${item.id}`, mediaId: String(item.media_file_id),
    src: `${baseUrl}/${item.storage_key}`, fileName: item.original_filename,
    contentType: item.content_type, byteSize: Number(item.byte_size), description: item.alt_text ?? '',
    position: item.position, isActive: item.archived_at == null,
  }))
  const mediaById = new Map(media.map((item) => [item.id, item]))
  for (const option of options) for (const value of option.values) value.media = mediaById.get(value.mediaId) ?? null
  const variants = parts.variants.map((variant) => {
    const selected = mappings.get(String(variant.id)) ?? []
    const optionValues = Object.fromEntries(selected.map(({ optionId, valueId }) => [optionById.get(optionId)?.name ?? optionId, valueById.get(valueId)?.label ?? valueId]))
    const valueIds = selected.map(({ valueId }) => valueId)
    const onHand = variant.stock == null ? null : variant.stock
    const reserved = Number(variant.reserved)
    const available = availableQuantity(variant.available)
    const adjustment = valueIds.reduce((sum, valueId) => sum + (valueById.get(valueId)?.priceAdjustmentCents ?? 0), 0)
    const price = variantPrice(row, variant, adjustment)
    const priceCents = price.regularCents
    const configuredSalePriceCents = variant.sale_price_cents ?? row.base_sale_price_cents
    return {
      id: String(variant.id), key: variant.combination_key || 'default', valueIds, options: optionValues,
      sku: variant.sku, priceOverrideCents: variant.price_cents,
      salePriceOverrideCents: variant.sale_price_cents, onHand, reserved, available,
      priceCents, configuredSalePriceCents,
      salePriceCents: price.saleCents,
      threshold: variant.low_stock_threshold, stockState: stockState(available, variant.low_stock_threshold),
      mediaId: variant.media_id == null ? null : String(variant.media_id),
      media: variant.media_id == null ? null : mediaById.get(String(variant.media_id)) ?? null,
      isActive: variant.is_active,
    }
  })
  return {
    id: String(row.id), revision: row.revision, status: row.status, name: row.name ?? '', slug: row.slug,
    description: row.description ?? '', productSku: row.sku ?? '',
    category: row.category_id == null ? null : { id: String(row.category_id), name: row.category_name, slug: row.category_slug },
    brand: row.brand_id == null ? null : { id: String(row.brand_id), name: row.brand_name, slug: row.brand_slug },
    basePriceCents: row.base_price_cents, salePriceCents: row.base_sale_price_cents,
    isBestSeller: row.is_best_seller, isKdRecommendation: row.kd_position != null,
    kdRecommendationOrder: row.kd_position, media, options, variants,
  }
}

async function detailSnapshot(db, id, baseUrl) {
  const parallel = typeof db.connect === 'function'
  const load = [
    () => findProduct(db, id),
    () => findProductParts(db, id, { parallel }),
  ]
  const results = []
  if (parallel) results.push(...await Promise.all(load.map((query) => query())))
  else for (const query of load) results.push(await query())
  const [row, parts] = results
  if (!row) throw notFound()
  return productDto(row, parts, baseUrl)
}

async function detail(db, id, baseUrl) {
  if (typeof db.connect !== 'function') return detailSnapshot(db, id, baseUrl)
  return withTransaction(db, async (client) => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return detailSnapshot(client, id, baseUrl)
  })
}

async function normalizeKd(db, productId, enabled, requested) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('special-finds-product-kd'))")
  const rows = (await db.query('SELECT id, kd_position FROM products WHERE kd_position IS NOT NULL ORDER BY kd_position, id FOR UPDATE')).rows
  const ids = rows.map(({ id }) => String(id)).filter((id) => id !== String(productId))
  if (enabled) ids.splice(Math.min(requested - 1, ids.length), 0, String(productId))
  // Already this order at positions 1..n (most saves never touch KD): nothing to write.
  if (ids.length === rows.length && ids.every((id, index) => id === String(rows[index].id) && rows[index].kd_position === index + 1)) return
  await db.query('UPDATE products SET kd_position = NULL WHERE id = ANY($1::bigint[])', [[String(productId), ...ids]])
  // kd_position's unique constraint is deferred, so the whole order is written in one statement.
  await db.query('UPDATE products SET kd_position = ordered.position FROM unnest($1::bigint[]) WITH ORDINALITY AS ordered(id, position) WHERE products.id = ordered.id', [ids])
}

// Product saves write each kind of row in one statement (unnest), never one round trip per row:
// the database is a network hop away, so a 64-Variant Product used to cost hundreds of round trips.
async function reconcileMedia(db, productId, items) {
  if (new Set(items.map(({ key }) => key)).size !== items.length) throw invalid({ media: 'Media keys must be unique.' })
  if (new Set(items.map(({ mediaId }) => mediaId)).size !== items.length) throw invalid({ media: 'Each uploaded image may be associated once.' })
  if (items.filter(({ isActive }) => isActive).length > 8) throw invalid({ media: 'A Product may have at most 8 active images.' })
  const existing = (await db.query('SELECT id, media_file_id FROM product_media WHERE product_id = $1 FOR UPDATE', [productId])).rows
  const existingIds = new Set(existing.map(({ id }) => String(id)))
  if (items.some((item) => item.id && !existingIds.has(item.id))) throw invalid({ media: 'Product Media does not belong to this Product.' })
  const saved = items.filter(({ id }) => id)
  const added = items.filter(({ id }) => !id)
  const keyToId = new Map(saved.map((item) => [item.key, item.id]))
  if (saved.length) {
    await db.query(
      `UPDATE product_media association
       SET media_file_id = item.media_file_id, alt_text = item.alt_text, position = item.position,
           archived_at = CASE WHEN item.is_active THEN NULL ELSE COALESCE(association.archived_at, now()) END
       FROM unnest($2::bigint[], $3::bigint[], $4::text[], $5::int[], $6::boolean[]) AS item(id, media_file_id, alt_text, position, is_active)
       WHERE association.product_id = $1 AND association.id = item.id`,
      [productId, saved.map(({ id }) => id), saved.map(({ mediaId }) => mediaId), saved.map(({ description }) => description), saved.map(({ position }) => position), saved.map(({ isActive }) => isActive)],
    )
  }
  if (added.length) {
    const images = await db.query("SELECT id FROM media_files WHERE id = ANY($1::bigint[]) AND content_type IN ('image/jpeg','image/png','image/webp')", [added.map(({ mediaId }) => mediaId)])
    if (images.rowCount !== added.length) throw invalid({ media: 'Choose an uploaded JPEG, PNG, or WebP image.' })
    const inserted = (await db.query(
      `INSERT INTO product_media (product_id, media_file_id, alt_text, position, archived_at)
       SELECT $1, item.media_file_id, item.alt_text, item.position, CASE WHEN item.is_active THEN NULL ELSE now() END
       FROM unnest($2::bigint[], $3::text[], $4::int[], $5::boolean[]) AS item(media_file_id, alt_text, position, is_active)
       RETURNING id, media_file_id`,
      [productId, added.map(({ mediaId }) => mediaId), added.map(({ description }) => description), added.map(({ position }) => position), added.map(({ isActive }) => isActive)],
    )).rows
    const byFile = new Map(inserted.map((row) => [String(row.media_file_id), String(row.id)]))
    for (const item of added) keyToId.set(item.key, byFile.get(String(item.mediaId)))
  }
  await db.query('UPDATE product_media SET archived_at = COALESCE(archived_at, now()) WHERE product_id = $1 AND NOT (id = ANY($2::bigint[]))', [productId, [...keyToId.values()]])
  return keyToId
}

async function reconcileOptions(db, productId, options, mediaKeyToId, activeMediaKeys) {
  if (new Set(options.map(({ key }) => key)).size !== options.length) throw invalid({ options: 'Option keys must be unique.' })
  const currentOptions = (await db.query('SELECT id FROM product_options WHERE product_id = $1 FOR UPDATE', [productId])).rows
  const optionIds = new Set(currentOptions.map(({ id }) => String(id)))
  const currentValues = (await db.query(`SELECT value.id FROM product_option_values AS value JOIN product_options AS option ON option.id=value.option_id WHERE option.product_id=$1`, [productId])).rows
  const valueIds = new Set(currentValues.map(({ id }) => String(id)))
  const valueKeyTo = new Map()
  const keptOptions = []
  const keptValues = []
  for (const option of options) {
    if (option.isActive && !option.values.some(({ isActive }) => isActive)) throw invalid({ options: 'Every active Option needs at least one active Value.' })
    if (option.id && !optionIds.has(option.id)) throw invalid({ options: 'Option does not belong to this Product.' })
    if (new Set(option.values.map(({ key }) => key)).size !== option.values.length) throw invalid({ options: 'Option Value keys must be unique.' })
    if (option.values.some((value) => value.id && !valueIds.has(value.id))) throw invalid({ options: 'Option Value does not belong to this Product.' })
    if (option.values.some(({ mediaKey }) => mediaKey != null && (!mediaKeyToId.has(mediaKey) || !activeMediaKeys.has(mediaKey)))) throw invalid({ options: 'Choose an active image from this Product.' })
  }
  // Saved Options and Values change in one statement each; new ones are inserted one by one (their ids are needed).
  const savedOptions = options.filter(({ id }) => id)
  if (savedOptions.length) {
    await db.query(
      `UPDATE product_options option SET name = item.name, position = item.position, is_active = item.is_active
       FROM unnest($2::bigint[], $3::text[], $4::int[], $5::boolean[]) AS item(id, name, position, is_active)
       WHERE option.product_id = $1 AND option.id = item.id`,
      [productId, savedOptions.map(({ id }) => id), savedOptions.map(({ name }) => name), savedOptions.map(({ position }) => position), savedOptions.map(({ isActive }) => isActive)],
    )
  }
  const optionIdFor = new Map(savedOptions.map((option) => [option, option.id]))
  for (const option of options.filter(({ id }) => !id)) {
    optionIdFor.set(option, String((await db.query('INSERT INTO product_options (product_id,name,position,is_active) VALUES ($1,$2,$3,$4) RETURNING id', [productId, option.name, option.position, option.isActive])).rows[0].id))
  }
  const savedValues = options.flatMap((option) => option.values.filter(({ id }) => id).map((value) => ({ ...value, optionId: optionIdFor.get(option) })))
  if (savedValues.length) {
    const updated = await db.query(
      `UPDATE product_option_values value
       SET label = item.label, position = item.position, is_active = item.is_active, price_adjustment_cents = item.price_adjustment_cents, media_id = item.media_id
       FROM unnest($1::bigint[], $2::bigint[], $3::text[], $4::int[], $5::boolean[], $6::int[], $7::bigint[]) AS item(id, option_id, label, position, is_active, price_adjustment_cents, media_id)
       WHERE value.option_id = item.option_id AND value.id = item.id RETURNING value.id`,
      [savedValues.map(({ id }) => id), savedValues.map(({ optionId }) => optionId), savedValues.map(({ label }) => label), savedValues.map(({ position }) => position), savedValues.map(({ isActive }) => isActive), savedValues.map(({ priceAdjustmentCents }) => priceAdjustmentCents), savedValues.map(({ mediaKey }) => mediaKey == null ? null : mediaKeyToId.get(mediaKey))],
    )
    if (updated.rowCount !== savedValues.length) throw invalid({ options: 'Option Value belongs to another Option.' })
  }
  for (const option of options) {
    const optionId = optionIdFor.get(option)
    keptOptions.push(optionId)
    for (const value of option.values) {
      const valueId = value.id ?? String((await db.query('INSERT INTO product_option_values (option_id,label,position,is_active,price_adjustment_cents,media_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [optionId, value.label, value.position, value.isActive, value.priceAdjustmentCents, value.mediaKey == null ? null : mediaKeyToId.get(value.mediaKey)])).rows[0].id)
      keptValues.push(valueId)
      valueKeyTo.set(value.key, { id: valueId, optionId, active: option.isActive && value.isActive, optionPosition: option.position, valuePosition: value.position })
    }
  }
  await db.query('UPDATE product_options SET is_active=false WHERE product_id=$1 AND NOT (id = ANY($2::bigint[]))', [productId, keptOptions])
  await db.query(`UPDATE product_option_values SET is_active=false WHERE id IN (SELECT value.id FROM product_option_values value JOIN product_options option ON option.id=value.option_id WHERE option.product_id=$1) AND NOT (id = ANY($2::bigint[]))`, [productId, keptValues])
  return valueKeyTo
}

/** The Product Editor's stock movement: a correction from the editor, as it has always been logged. */
const editorMovement = (current, next) => {
  const { change, after } = stockMovement(current, next)
  return { change, after, reason: 'correction', source: 'product_editor' }
}

async function reconcileVariants(db, productId, variants, valueKeyTo, mediaKeyToId, acknowledge, adminId) {
  const activeValues = [...valueKeyTo.values()].filter(({ active }) => active)
  const groups = [...new Set(activeValues.map(({ optionId }) => optionId))].map((optionId) => activeValues.filter((value) => value.optionId === optionId).sort((a,b) => a.valuePosition-b.valuePosition)).sort((a,b) => a[0].optionPosition-b[0].optionPosition)
  const current = (await db.query('SELECT variant.*, stock.reserved FROM product_variants variant JOIN variant_stock stock ON stock.variant_id=variant.id WHERE variant.product_id=$1 FOR UPDATE OF variant', [productId])).rows
  const byId = new Map(current.map((row) => [String(row.id), row]))
  const byCombination = new Map(current.map((row) => [row.combination_key, row]))
  const activePayload = variants.filter(({ isActive }) => isActive)
  const resolved = activePayload.map((variant) => {
    const selected = variant.valueKeys.map((key) => valueKeyTo.get(key))
    if (selected.some((value) => !value?.active)) throw invalid({ variants: 'Variant uses an inactive or unknown Option Value.' })
    if (new Set(selected.map(({ optionId }) => optionId)).size !== selected.length) throw invalid({ variants: 'A Variant may use only one Value from each Option.' })
    if (selected.length !== groups.length) throw invalid({ variants: 'Choose exactly one active value from every Option for each Variant.' })
    const combination = selected.sort((a,b) => a.optionPosition-b.optionPosition).map(({ id }) => id).join('/')
    return { ...variant, selected, combination }
  })
  if (new Set(resolved.map(({ combination }) => combination)).size !== resolved.length) throw invalid({ variants: 'Variant combinations must be unique.' })
  const inactive = variants.filter(({ isActive }) => !isActive).map((item) => {
    const selected = item.valueKeys.map((key) => valueKeyTo.get(key))
    if (selected.some((value) => !value)) throw invalid({ variants: 'Variant uses an unknown Option Value.' })
    return { ...item, selected, combination: selected.map(({ id }) => id).join('/') }
  })
  const activeMedia = new Set((await db.query('SELECT id FROM product_media WHERE product_id=$1 AND archived_at IS NULL', [productId])).rows.map(({ id }) => String(id)))
  // Saved rows by id (a later payload entry for the same row wins, as sequential writes did), new rows in order.
  const updates = new Map()
  const inserts = []
  for (const variant of [...resolved, ...inactive]) {
    if (variant.id && !byId.has(variant.id)) throw invalid({ variants: 'Variant does not belong to this Product.' })
    const existing = (variant.id && byId.get(variant.id)) || byCombination.get(variant.combination)
    if (existing && variant.id && existing.combination_key !== variant.combination) {
      const referenced = await db.query(
        `SELECT EXISTS (SELECT 1 FROM order_items WHERE variant_id=$1) AS ordered,
                EXISTS (SELECT 1 FROM stock_movements WHERE variant_id=$1) AS moved`,
        [existing.id],
      )
      if (referenced.rows[0].ordered || referenced.rows[0].moved || BigInt(existing.reserved) > 0n) throw conflict('variant_referenced', 'This variant has order or inventory history.', { variants: 'Deactivate this variant and add a new combination; variants with order, reservation, or inventory history cannot be reassigned.' })
    }
    // A saved Variant's stock comes with the value the editor loaded
    // (expectedOnHand): left as loaded, the current stock stands, so an
    // Inventory change made meanwhile is kept; changed, it applies only if no
    // one changed the stock first. A threshold the editor leaves out stays.
    let onHand = variant.onHand
    if (existing && variant.id && variant.expectedOnHand !== undefined) {
      if (onHand === variant.expectedOnHand) onHand = existing.stock
      else if (existing.stock !== variant.expectedOnHand) throw conflict('stock_changed', 'Stock changed since this Product was opened.', { variants: `Stock${variant.sku ? ` for ${variant.sku}` : ''} is now ${existing.stock ?? 0} on hand: it changed after this product was opened. Reload, then enter the stock again.` })
    }
    const threshold = variant.threshold === undefined ? (existing?.low_stock_threshold ?? null) : variant.threshold
    if (existing && needsBelowReservedAcknowledgement(existing.stock, onHand ?? 0, existing.reserved) && !acknowledge) throw conflict('stock_below_reserved', 'On hand stock is below the quantity reserved by orders.', { variants: 'Acknowledge stock below reserved before saving.' })
    const mediaId = variant.mediaKey == null ? null : mediaKeyToId.get(variant.mediaKey)
    if (variant.mediaKey != null && (!mediaId || !activeMedia.has(String(mediaId)))) throw invalid({ variants: 'Variant image must be an active image from this Product.' })
    const row = { combination: variant.combination, sku: variant.sku, price: variant.priceOverrideCents, sale: variant.salePriceOverrideCents, onHand, threshold, mediaId, isActive: variant.isActive, selected: variant.selected }
    if (existing) updates.set(String(existing.id), { ...row, before: existing.stock })
    else inserts.push(row)
  }
  const columns = (rows) => [rows.map((row) => row.combination), rows.map((row) => row.sku), rows.map((row) => row.price), rows.map((row) => row.sale), rows.map((row) => row.onHand), rows.map((row) => row.threshold), rows.map((row) => row.mediaId), rows.map((row) => row.isActive)]
  const saved = [...updates]
  if (saved.length) {
    await db.query(
      `UPDATE product_variants variant
       SET combination_key = item.combination_key, sku = item.sku, price_cents = item.price_cents, sale_price_cents = item.sale_price_cents,
           stock = item.stock, low_stock_threshold = item.low_stock_threshold, media_id = item.media_id, is_active = item.is_active
       FROM unnest($2::bigint[], $3::text[], $4::text[], $5::int[], $6::int[], $7::int[], $8::int[], $9::bigint[], $10::boolean[])
         AS item(id, combination_key, sku, price_cents, sale_price_cents, stock, low_stock_threshold, media_id, is_active)
       WHERE variant.product_id = $1 AND variant.id = item.id`,
      [productId, saved.map(([id]) => id), ...columns(saved.map(([, row]) => row))],
    )
  }
  const variantIds = new Map(saved.map(([id, row]) => [row, id]))
  if (inserts.length) {
    const created = (await db.query(
      `INSERT INTO product_variants (product_id,combination_key,sku,price_cents,sale_price_cents,stock,low_stock_threshold,media_id,is_active)
       SELECT $1, item.* FROM unnest($2::text[], $3::text[], $4::int[], $5::int[], $6::int[], $7::int[], $8::bigint[], $9::boolean[])
         AS item(combination_key, sku, price_cents, sale_price_cents, stock, low_stock_threshold, media_id, is_active)
       RETURNING id, combination_key`,
      [productId, ...columns(inserts)],
    )).rows
    const byKey = new Map(created.map((row) => [row.combination_key, String(row.id)]))
    for (const row of inserts) variantIds.set(row, byKey.get(row.combination))
  }
  // Stock history: a saved Variant's changed stock, and a new Variant's entered stock (the same editor correction, from nothing).
  const movements = [
    ...saved.filter(([, row]) => row.onHand != null && row.onHand - (row.before ?? 0) !== 0).map(([id, row]) => ({ variantId: id, ...editorMovement(row.before, row.onHand) })),
    ...inserts.filter((row) => row.onHand > 0).map((row) => ({ variantId: variantIds.get(row), ...editorMovement(null, row.onHand) })),
  ]
  if (movements.length) {
    await db.query(
      `INSERT INTO stock_movements (variant_id, quantity_change, stock_after, reason, source, admin_id)
       SELECT item.variant_id, item.quantity_change, item.stock_after, 'correction', 'product_editor', $4 FROM unnest($1::bigint[], $2::int[], $3::int[]) AS item(variant_id, quantity_change, stock_after)`,
      [movements.map(({ variantId }) => variantId), movements.map(({ change }) => change), movements.map(({ after }) => after), adminId ?? null],
    )
  }
  const written = [...variantIds]
  const kept = written.map(([, id]) => id)
  const mappings = written.flatMap(([row, id]) => row.selected.map((value) => [id, value.optionId, value.id]))
  await db.query('DELETE FROM variant_option_values WHERE variant_id = ANY($1::bigint[])', [kept])
  if (mappings.length) {
    await db.query(
      'INSERT INTO variant_option_values (product_id,variant_id,option_id,option_value_id) SELECT $1, item.* FROM unnest($2::bigint[], $3::bigint[], $4::bigint[]) AS item(variant_id, option_id, option_value_id)',
      [productId, mappings.map(([id]) => id), mappings.map(([, optionId]) => optionId), mappings.map(([, , valueId]) => valueId)],
    )
  }
  await db.query('UPDATE product_variants SET is_active=false WHERE product_id=$1 AND NOT (id = ANY($2::bigint[]))', [productId, kept])
}

/** Configurable: an active option with an active value (the editor's liveGroups). It sells under Variant SKUs only. */
const configurable = (options) => options.some((option) => option.isActive && option.values.some((value) => value.isActive))

function structuralErrors(product, { activation = false } = {}) {
  const fields = {}
  const activeMedia = product.media.filter(({ isActive }) => isActive)
  const activeOptions = product.options.filter(({ isActive }) => isActive)
  const activeVariants = product.variants.filter(({ isActive }) => isActive)
  if (activeVariants.some(({ configuredSalePriceCents, priceCents }) => configuredSalePriceCents != null && priceCents != null && configuredSalePriceCents >= priceCents)) fields.variants = 'Each sale price must be lower than its effective regular price.'
  if (!product.name) fields.name = 'Add a product name.'
  if (!product.brand) fields.brandId = 'Choose a brand.'
  if (!product.category) fields.categoryId = 'Choose a category.'
  // A simple Product sells under its Product SKU; a configurable one under each Variant's SKU.
  if (!configurable(product.options) && !product.productSku) fields.productSku = 'Add a Product SKU.'
  if (!(product.basePriceCents > 0)) fields.basePriceCents = 'Add a base price above 0.'
  if (!activeMedia.length) fields.media = 'Add an active product image.'
  if (!activeOptions.length) {
    const variant = activeVariants.find(({ key }) => key === 'default')
    if (!variant || variant.onHand == null) fields.variants = 'Enter stock.'
    else if (activation && variant.available <= 0) fields.variants = 'On hand stock must be above reserved stock before activation.'
  } else {
    if (activeVariants.some(({ sku }) => !sku)) fields.variants = 'Add a Variant SKU to every active Variant.'
    if (activeVariants.some(({ onHand }) => onHand == null)) fields.variants = 'Enter stock for every active Variant.'
    if (activeVariants.some(({ mediaId }) => mediaId == null)) fields.variants = 'Assign an active Product image to every active Variant.'
    if (activation && !activeVariants.some(({ available }) => available > 0)) fields.variants = 'At least one Variant needs available stock.'
  }
  return fields
}

export function createProductService({ db, baseUrl, adminId, storage, logger = console }) {
  async function saveProduct(id, values, currentAdminId, creationKey = null, { client: transactionClient, expectedRevision } = {}) {
    try {
      // A configurable Product has no Product SKU: it is dropped, so it never blocks a Variant SKU.
      if (configurable(values.options)) values = { ...values, productSku: null }
      const payloadHash = creationKey && creationHash(values)
      const persist = async (client) => {
        const references = {}
        const existing = (await client.query(
          `SELECT EXISTS(SELECT id FROM brands WHERE id=$1 FOR KEY SHARE) AS brand,
                  EXISTS(SELECT id FROM categories WHERE id=$2 FOR KEY SHARE) AS category`,
          [values.brandId, values.categoryId],
        )).rows[0]
        if (!existing.brand) references.brandId = 'Choose an existing brand.'
        if (!existing.category) references.categoryId = 'Choose an existing category.'
        if (Object.keys(references).length) throw invalid(references)
        if (!id) {
          const inserted = await client.query(
            `INSERT INTO products (status,creation_key,creation_payload_hash)
             VALUES ('draft',$1,$2) ON CONFLICT (creation_key) DO NOTHING RETURNING id`,
            [creationKey, payloadHash],
          )
          if (!inserted.rowCount) {
            const existing = (await client.query('SELECT id,creation_payload_hash FROM products WHERE creation_key=$1 FOR UPDATE', [creationKey])).rows[0]
            if (!existing || existing.creation_payload_hash !== payloadHash) {
              throw conflict('product_creation_conflict', 'This product creation key was already used with different details. Reload the Product Editor to recover the original product.')
            }
            id = String(existing.id)
            return detailSnapshot(client, id, baseUrl)
          }
          id = String(inserted.rows[0].id)
        }
        const row = await findProduct(client, id, { lock: true }); if (!row) throw notFound()
        if (expectedRevision != null && row.revision !== expectedRevision) {
          throw conflict('product_changed', 'This Product changed after you opened it. Review the latest version before saving your draft.')
        }
        // A SKU owned by another Product or Variant, or repeated in this payload, is named on its own field.
        const skus = [values.productSku, ...values.variants.map(({ sku }) => sku)].filter(Boolean).map((sku) => sku.toLowerCase())
        if (skus.length) {
          const taken = new Set((await client.query(
            `SELECT registry.sku_key FROM sku_registry registry LEFT JOIN product_variants variant ON variant.id = registry.variant_id
             WHERE registry.sku_key = ANY($1::text[]) AND COALESCE(registry.product_id, variant.product_id) <> $2`,
            [skus, id],
          )).rows.map(({ sku_key: key }) => key))
          const fields = skuFields(values, taken)
          if (Object.keys(fields).length) throw skuTaken(fields)
        }
        const slug = row.slug ?? (values.name ? await allocateSlug(client, values.name) : null)
        await client.query(`UPDATE products SET name=$2,slug=$3,sku=$4,description=$5,brand_id=$6,category_id=$7,base_price_cents=$8,base_sale_price_cents=$9,is_best_seller=$10 WHERE id=$1`, [id, values.name, slug, values.productSku, values.description, values.brandId, values.categoryId, values.basePriceCents, values.salePriceCents, values.isBestSeller])
        await normalizeKd(client, id, values.isKdRecommendation, values.kdRecommendationOrder ?? 1)
        const media = await reconcileMedia(client, id, values.media)
        const activeMediaKeys = new Set(values.media.filter(({ isActive }) => isActive).map(({ key }) => key))
        const options = await reconcileOptions(client, id, values.options, media, activeMediaKeys)
        await reconcileVariants(client, id, values.variants, options, media, values.acknowledgeStockBelowReserved, currentAdminId ?? adminId)
        const product = productDto(await findProduct(client, id), await findProductParts(client, id), baseUrl)
        const fields = structuralErrors(product)
        if (product.variants.some(({ isActive, configuredSalePriceCents, priceCents }) => isActive && configuredSalePriceCents != null && priceCents != null && configuredSalePriceCents >= priceCents)) throw invalid({ variants: fields.variants })
        if (row.status === 'active') {
          if (Object.keys(fields).length) throw invalid(fields)
        }
        return detailSnapshot(client, id, baseUrl)
      }
      return transactionClient ? await persist(transactionClient) : await withTransaction(db, persist)
    } catch (error) { throw translate(error, values) }
  }

  return Object.freeze({
    async list(filters) {
      const [{ rows, total }, counts] = await Promise.all([findProducts(db, filters), productCounts(db)])
      const ids = rows.map(({ id }) => String(id)); const facts = await productListFacts(db, ids)
      const media = new Map(facts.media.map((item) => [String(item.product_id), item]))
      const stock = new Map(facts.stock.map((item) => [String(item.product_id), item]))
      return {
        items: rows.map((row) => ({ id: String(row.id), name: row.name ?? '', status: row.status, productSku: row.sku ?? '', brand: row.brand_id == null ? null : { id: String(row.brand_id), name: row.brand_name, slug: row.brand_slug }, category: row.category_id == null ? null : { id: String(row.category_id), name: row.category_name, slug: row.category_slug }, primaryImage: media.has(String(row.id)) ? { url: `${baseUrl}/${media.get(String(row.id)).storage_key}`, alt: media.get(String(row.id)).alt_text ?? '' } : null, basePriceCents: row.base_price_cents, salePriceCents: row.base_sale_price_cents, stock: stock.has(String(row.id)) ? { onHand: Number(stock.get(String(row.id)).on_hand), reserved: Number(stock.get(String(row.id)).reserved), available: Number(stock.get(String(row.id)).available) } : { onHand: 0, reserved: 0, available: 0 }, isBestSeller: row.is_best_seller, isKdRecommendation: row.kd_position != null, kdRecommendationOrder: row.kd_position })),
        pagination: { page: filters.page, pageSize: filters.pageSize, total, pages: Math.max(1, Math.ceil(total / filters.pageSize)) },
        counts,
      }
    },
    get: (id) => detail(db, id, baseUrl),
    async getByCreationKey(key) {
      const row = (await db.query('SELECT id FROM products WHERE creation_key=$1', [key])).rows[0]
      if (!row) throw notFound()
      return detail(db, String(row.id), baseUrl)
    },
    create: (values, currentAdminId, creationKey) => saveProduct(null, values, currentAdminId, creationKey),
    update: saveProduct,
    createInTransaction: (client, values, currentAdminId, creationKey) => saveProduct(null, values, currentAdminId, creationKey, { client }),
    updateInTransaction: (client, id, values, currentAdminId, expectedRevision) => saveProduct(id, values, currentAdminId, null, { client, expectedRevision }),
    async setStatus(id, status) {
      try {
        await withTransaction(db, async (client) => {
          const row = await findProduct(client, id, { lock: true }); if (!row) throw notFound()
          if (row.status === status) throw conflict('product_status_unchanged', `Product is already ${status}.`)
          if (status === 'active') {
            const pendingMedia = (await client.query(
              `SELECT EXISTS (
                 SELECT 1 FROM product_media association
                 JOIN product_save_stage_media stage ON stage.media_file_id=association.media_file_id
                 JOIN product_save_storage_attempts attempt USING(operation_key,client_image_key)
                WHERE association.product_id=$1 AND association.archived_at IS NULL
                  AND attempt.purpose='public_promotion' AND attempt.state='writing'
              ) AS pending`,
              [id],
            )).rows[0].pending
            if (pendingMedia) throw new HttpError(409, 'product_not_ready', 'Product images are still being published.', { fields: { media: 'Wait for all selected images to finish publishing before activation.' } })
            const product = productDto(row, await findProductParts(client, id), baseUrl)
            const fields = structuralErrors(product, { activation: true })
            if (Object.keys(fields).length) throw new HttpError(409, 'product_not_ready', 'Product is not ready to activate.', { fields })
          }
          await client.query('UPDATE products SET status=$2 WHERE id=$1', [id, status])
        })
      } catch (error) { throw translate(error) }
      return detail(db, id, baseUrl)
    },
    async delete(id) {
      let deletedMedia = []
      try {
        deletedMedia = await withTransaction(db, async (client) => {
          if (!await findProduct(client, id, { lock: true })) throw notFound()
          // Archive-only once ever ordered (owner decision D26, 2026-10-22): a hard delete would drop an open order's
          // reservation and erase the product's stock history (R12). The product lock above makes a concurrent
          // checkout of it wait, then find it gone.
          if ((await client.query('SELECT EXISTS (SELECT 1 FROM order_items WHERE product_id = $1) AS ordered', [id])).rows[0].ordered) {
            throw conflict('product_ordered', 'This product appears in orders, so it can’t be deleted. Archive it instead.')
          }
        const saveOperations = (await client.query(
          "SELECT operation_key FROM product_save_operations WHERE result_product_id=$1 AND state='completed' FOR UPDATE",
          [id],
        )).rows.map(({ operation_key }) => operation_key)
        if (saveOperations.length) {
          const pendingCleanup = await client.query(
            'SELECT 1 FROM product_save_storage_attempts WHERE operation_key=ANY($1::uuid[]) LIMIT 1',
            [saveOperations],
          )
          if (pendingCleanup.rowCount) throw conflict('product_staged_cleanup_pending', 'Private image cleanup is still pending for this Product. Retry deletion after cleanup completes.')
          await client.query('DELETE FROM product_save_stage_media WHERE operation_key=ANY($1::uuid[])', [saveOperations])
        }
          // Order lines keep their snapshot; the FKs null their live links (016).
          const candidates = (await client.query(
            `SELECT media.id, media.storage_key
               FROM product_media association
               JOIN media_files media ON media.id = association.media_file_id
              WHERE association.product_id = $1
              FOR UPDATE OF media`,
            [id],
          )).rows
          await client.query('DELETE FROM products WHERE id=$1', [id])
          const removable = []
          for (const media of candidates) {
            const deleted = await client.query(
              `DELETE FROM media_files
                WHERE id = $1
                  AND NOT EXISTS (SELECT 1 FROM product_media WHERE media_file_id = $1)
                  AND NOT EXISTS (SELECT 1 FROM categories WHERE image_file_id = $1)
                  AND NOT EXISTS (SELECT 1 FROM brands WHERE logo_file_id = $1)
                  AND NOT EXISTS (SELECT 1 FROM homepage_pictures WHERE media_file_id = $1)
                  AND NOT EXISTS (SELECT 1 FROM order_items WHERE image_file_id = $1)
              RETURNING storage_key`,
              [media.id],
            )
            if (deleted.rowCount) removable.push(deleted.rows[0].storage_key)
          }
          return removable
        })
      } catch (error) { throw translate(error) }
      for (const storageKey of deletedMedia) {
        try {
          await storage.delete(storageKey)
        } catch (error) {
          logger.error?.({ event: 'product_media_cleanup_failed', code: error?.code ?? 'unknown' })
          throw error
        }
      }
    },
  })
}
