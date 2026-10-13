import { withTransaction } from '../db/pool.js'
import {
  findProduct,
  findProductParts,
  findProducts,
  productCounts,
  productListFacts,
  productOrderCount,
} from '../repositories/productRepository.js'
import { insertStockMovement } from '../repositories/inventoryRepository.js'
import { HttpError } from '../utils/http-error.js'
import { availableQuantity, needsBelowReservedAcknowledgement, stockMovement, stockState, variantPrice } from '../domain/product.js'

const notFound = () => new HttpError(404, 'product_not_found', 'Product not found.')
const conflict = (code, message, fields) => new HttpError(409, code, message, fields ? { fields } : undefined)
const invalid = (fields) => new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })

function translate(error) {
  if (error instanceof HttpError) return error
  if (error?.code === '23505' && /sku_registry/.test(error.constraint ?? '')) return conflict('sku_conflict', 'A Product or Variant already uses this SKU.')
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
    id: String(row.id), status: row.status, name: row.name ?? '', slug: row.slug,
    description: row.description ?? '', productSku: row.sku ?? '',
    category: row.category_id == null ? null : { id: String(row.category_id), name: row.category_name, slug: row.category_slug },
    brand: row.brand_id == null ? null : { id: String(row.brand_id), name: row.brand_name, slug: row.brand_slug },
    basePriceCents: row.base_price_cents, salePriceCents: row.base_sale_price_cents,
    isBestSeller: row.is_best_seller, isKdRecommendation: row.kd_position != null,
    kdRecommendationOrder: row.kd_position, media, options, variants,
  }
}

async function detail(db, id, baseUrl) {
  const parallel = typeof db.connect === 'function'
  const load = [
    () => findProduct(db, id),
    () => findProductParts(db, id, { parallel }),
    () => productOrderCount(db, id),
  ]
  const results = []
  if (parallel) results.push(...await Promise.all(load.map((query) => query())))
  else for (const query of load) results.push(await query())
  const [row, parts, orderCount] = results
  if (!row) throw notFound()
  return { ...productDto(row, parts, baseUrl), hasOrderHistory: Boolean(orderCount) }
}

async function normalizeKd(db, productId, enabled, requested) {
  await db.query("SELECT pg_advisory_xact_lock(hashtext('special-finds-product-kd'))")
  const rows = (await db.query('SELECT id, kd_position FROM products WHERE kd_position IS NOT NULL ORDER BY kd_position, id FOR UPDATE')).rows
  const ids = rows.map(({ id }) => String(id)).filter((id) => id !== String(productId))
  if (enabled) ids.splice(Math.min(requested - 1, ids.length), 0, String(productId))
  await db.query('UPDATE products SET kd_position = NULL WHERE id = ANY($1::bigint[])', [[String(productId), ...ids]])
  for (const [index, id] of ids.entries()) await db.query('UPDATE products SET kd_position = $2 WHERE id = $1', [id, index + 1])
}

async function reconcileMedia(db, productId, items) {
  if (new Set(items.map(({ key }) => key)).size !== items.length) throw invalid({ media: 'Media keys must be unique.' })
  if (new Set(items.map(({ mediaId }) => mediaId)).size !== items.length) throw invalid({ media: 'Each uploaded image may be associated once.' })
  if (items.filter(({ isActive }) => isActive).length > 8) throw invalid({ media: 'A Product may have at most 8 active images.' })
  const existing = (await db.query('SELECT id, media_file_id FROM product_media WHERE product_id = $1 FOR UPDATE', [productId])).rows
  const existingIds = new Set(existing.map(({ id }) => String(id)))
  const keyToId = new Map()
  const kept = []
  for (const item of items) {
    if (item.id && !existingIds.has(item.id)) throw invalid({ media: 'Product Media does not belong to this Product.' })
    let associationId = item.id
    if (associationId) {
      await db.query(`UPDATE product_media SET media_file_id = $3, alt_text = $4, position = $5, archived_at = CASE WHEN $6 THEN NULL ELSE COALESCE(archived_at, now()) END WHERE product_id = $1 AND id = $2`, [productId, associationId, item.mediaId, item.description, item.position, item.isActive])
    } else {
      const media = await db.query("SELECT id FROM media_files WHERE id = $1 AND content_type IN ('image/jpeg','image/png','image/webp')", [item.mediaId])
      if (!media.rowCount) throw invalid({ media: 'Choose an uploaded JPEG, PNG, or WebP image.' })
      associationId = String((await db.query(`INSERT INTO product_media (product_id, media_file_id, alt_text, position, archived_at) VALUES ($1,$2,$3,$4,CASE WHEN $5 THEN NULL ELSE now() END) RETURNING id`, [productId, item.mediaId, item.description, item.position, item.isActive])).rows[0].id)
    }
    keyToId.set(item.key, associationId)
    kept.push(associationId)
  }
  await db.query('UPDATE product_media SET archived_at = COALESCE(archived_at, now()) WHERE product_id = $1 AND NOT (id = ANY($2::bigint[]))', [productId, kept])
  return keyToId
}

async function reconcileOptions(db, productId, options) {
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
    const optionId = option.id ?? String((await db.query('INSERT INTO product_options (product_id,name,position,is_active) VALUES ($1,$2,$3,$4) RETURNING id', [productId, option.name, option.position, option.isActive])).rows[0].id)
    if (option.id) await db.query('UPDATE product_options SET name=$3,position=$4,is_active=$5 WHERE product_id=$1 AND id=$2', [productId, optionId, option.name, option.position, option.isActive])
    keptOptions.push(optionId)
    if (new Set(option.values.map(({ key }) => key)).size !== option.values.length) throw invalid({ options: 'Option Value keys must be unique.' })
    for (const value of option.values) {
      if (value.id && !valueIds.has(value.id)) throw invalid({ options: 'Option Value does not belong to this Product.' })
      let valueId = value.id
      if (valueId) {
        const updated = await db.query('UPDATE product_option_values SET label=$3,position=$4,is_active=$5,price_adjustment_cents=$6 WHERE option_id=$1 AND id=$2 RETURNING id', [optionId, valueId, value.label, value.position, value.isActive, value.priceAdjustmentCents])
        if (!updated.rowCount) throw invalid({ options: 'Option Value belongs to another Option.' })
      } else {
        valueId = String((await db.query('INSERT INTO product_option_values (option_id,label,position,is_active,price_adjustment_cents) VALUES ($1,$2,$3,$4,$5) RETURNING id', [optionId, value.label, value.position, value.isActive, value.priceAdjustmentCents])).rows[0].id)
      }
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

function cartesian(groups) {
  return groups.reduce((rows, values) => rows.flatMap((row) => values.map((value) => [...row, value])), [[]])
}

async function reconcileVariants(db, productId, variants, valueKeyTo, mediaKeyToId, acknowledge, adminId) {
  const activeValues = [...valueKeyTo.values()].filter(({ active }) => active)
  const groups = [...new Set(activeValues.map(({ optionId }) => optionId))].map((optionId) => activeValues.filter((value) => value.optionId === optionId).sort((a,b) => a.valuePosition-b.valuePosition)).sort((a,b) => a[0].optionPosition-b[0].optionPosition)
  const expected = groups.length ? cartesian(groups).map((values) => values.map(({ id }) => id).join('/')) : ['']
  const current = (await db.query('SELECT variant.*, stock.reserved FROM product_variants variant JOIN variant_stock stock ON stock.variant_id=variant.id WHERE variant.product_id=$1 FOR UPDATE OF variant', [productId])).rows
  const byId = new Map(current.map((row) => [String(row.id), row]))
  const byCombination = new Map(current.map((row) => [row.combination_key, row]))
  const activePayload = variants.filter(({ isActive }) => isActive)
  const resolved = activePayload.map((variant) => {
    const selected = variant.valueKeys.map((key) => valueKeyTo.get(key))
    if (selected.some((value) => !value?.active)) throw invalid({ variants: 'Variant uses an inactive or unknown Option Value.' })
    if (new Set(selected.map(({ optionId }) => optionId)).size !== selected.length) throw invalid({ variants: 'A Variant may use only one Value from each Option.' })
    const combination = selected.sort((a,b) => a.optionPosition-b.optionPosition).map(({ id }) => id).join('/')
    return { ...variant, selected, combination }
  })
  if (new Set(resolved.map(({ combination }) => combination)).size !== resolved.length) throw invalid({ variants: 'Variant combinations must be unique.' })
  if (resolved.length !== expected.length || expected.some((key) => !resolved.some(({ combination }) => combination === key))) throw invalid({ variants: 'Every active Option combination must have one active Variant.' })
  const kept = []
  const inactive = variants.filter(({ isActive }) => !isActive).map((item) => {
    const selected = item.valueKeys.map((key) => valueKeyTo.get(key))
    if (selected.some((value) => !value)) throw invalid({ variants: 'Variant uses an unknown Option Value.' })
    return { ...item, selected, combination: selected.map(({ id }) => id).join('/') }
  })
  for (const variant of [...resolved, ...inactive]) {
    if (variant.id && !byId.has(variant.id)) throw invalid({ variants: 'Variant does not belong to this Product.' })
    const existing = (variant.id && byId.get(variant.id)) || byCombination.get(variant.combination)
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
    if (variant.mediaKey != null && !mediaId) throw invalid({ variants: 'Variant image must be an active image from this Product.' })
    const activeMedia = variant.mediaKey == null ? null : await db.query('SELECT id FROM product_media WHERE product_id=$1 AND id=$2 AND archived_at IS NULL', [productId, mediaId])
    if (variant.mediaKey != null && !activeMedia.rowCount) throw invalid({ variants: 'Variant image must be an active image from this Product.' })
    let variantId
    if (existing) {
      variantId = String(existing.id)
      await db.query(`UPDATE product_variants SET combination_key=$3,sku=$4,price_cents=$5,sale_price_cents=$6,stock=$7,low_stock_threshold=$8,media_id=$9,is_active=$10 WHERE product_id=$1 AND id=$2`, [productId, variantId, variant.combination, variant.sku, variant.priceOverrideCents, variant.salePriceOverrideCents, onHand, threshold, mediaId, variant.isActive])
      if (onHand != null && onHand - (existing.stock ?? 0) !== 0) await insertStockMovement(db, { variantId, ...editorMovement(existing.stock, onHand), adminId })
    } else {
      variantId = String((await db.query(`INSERT INTO product_variants (product_id,combination_key,sku,price_cents,sale_price_cents,stock,low_stock_threshold,media_id,is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [productId, variant.combination, variant.sku, variant.priceOverrideCents, variant.salePriceOverrideCents, onHand, threshold, mediaId, variant.isActive])).rows[0].id)
      // A new variant's entered stock is history too: the same editor correction, from nothing.
      if (onHand > 0) await insertStockMovement(db, { variantId, ...editorMovement(null, onHand), adminId })
    }
    kept.push(variantId)
    await db.query('DELETE FROM variant_option_values WHERE variant_id=$1', [variantId])
    for (const value of variant.selected) await db.query('INSERT INTO variant_option_values (product_id,variant_id,option_id,option_value_id) VALUES ($1,$2,$3,$4)', [productId, variantId, value.optionId, value.id])
  }
  await db.query('UPDATE product_variants SET is_active=false WHERE product_id=$1 AND NOT (id = ANY($2::bigint[]))', [productId, kept])
}

function structuralErrors(product, { activation = false } = {}) {
  const fields = {}
  const activeMedia = product.media.filter(({ isActive }) => isActive)
  const activeOptions = product.options.filter(({ isActive }) => isActive)
  const activeVariants = product.variants.filter(({ isActive }) => isActive)
  if (activeVariants.some(({ configuredSalePriceCents, priceCents }) => configuredSalePriceCents != null && priceCents != null && configuredSalePriceCents >= priceCents)) fields.variants = 'Each sale price must be lower than its effective regular price.'
  if (!product.name) fields.name = 'Add a product name.'
  if (!product.productSku) fields.productSku = 'Add a Product SKU.'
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
    async create() {
      const id = await withTransaction(db, async (client) => {
        const row = (await client.query("INSERT INTO products (status) VALUES ('draft') RETURNING id")).rows[0]
        await client.query("INSERT INTO product_variants (product_id,combination_key,is_active) VALUES ($1,'',true)", [row.id])
        return String(row.id)
      })
      return detail(db, id, baseUrl)
    },
    async update(id, values, currentAdminId) {
      try {
        await withTransaction(db, async (client) => {
          const row = await findProduct(client, id, { lock: true }); if (!row) throw notFound()
          const slug = row.slug ?? (values.name ? await allocateSlug(client, values.name) : null)
          await client.query(`UPDATE products SET name=$2,slug=$3,sku=$4,description=$5,brand_id=$6,category_id=$7,base_price_cents=$8,base_sale_price_cents=$9,is_best_seller=$10 WHERE id=$1`, [id, values.name, slug, values.productSku, values.description, values.brandId, values.categoryId, values.basePriceCents, values.salePriceCents, values.isBestSeller])
          await normalizeKd(client, id, values.isKdRecommendation, values.kdRecommendationOrder ?? 1)
          const media = await reconcileMedia(client, id, values.media)
          const options = await reconcileOptions(client, id, values.options)
          await reconcileVariants(client, id, values.variants, options, media, values.acknowledgeStockBelowReserved, currentAdminId ?? adminId)
          const product = productDto(await findProduct(client, id), await findProductParts(client, id), baseUrl)
          const fields = structuralErrors(product)
          if (product.variants.some(({ isActive, configuredSalePriceCents, priceCents }) => isActive && configuredSalePriceCents != null && priceCents != null && configuredSalePriceCents >= priceCents)) throw invalid({ variants: fields.variants })
          if (row.status === 'active') {
            if (Object.keys(fields).length) throw invalid(fields)
          }
        })
      } catch (error) { throw translate(error) }
      return detail(db, id, baseUrl)
    },
    async setStatus(id, status) {
      try {
        await withTransaction(db, async (client) => {
          const row = await findProduct(client, id, { lock: true }); if (!row) throw notFound()
          if (row.status === status) throw conflict('product_status_unchanged', `Product is already ${status}.`)
          if (status === 'active') {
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
          if (await productOrderCount(client, id)) throw conflict('product_has_orders', 'Product cannot be deleted because it appears in order history.')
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
