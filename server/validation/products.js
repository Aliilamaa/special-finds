import { LOW_STOCK_THRESHOLD_MAX, STOCK_ON_HAND_MAX } from '../../shared/limits.js'
import { HttpError } from '../utils/http-error.js'

const PRODUCT_FIELDS = new Set([
  'name', 'description', 'productSku', 'categoryId', 'brandId', 'basePriceCents',
  'salePriceCents', 'isBestSeller', 'isKdRecommendation', 'kdRecommendationOrder',
  'media', 'options', 'variants', 'acknowledgeStockBelowReserved',
])
const SKU = /^[A-Za-z0-9-]+$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Control characters are never valid Product display text.
// eslint-disable-next-line no-control-regex
const control = /[\u0000-\u001f\u007f-\u009f]/

const invalid = (fields) => new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const own = (body, allowed, fields, prefix = '') => {
  for (const key of Object.keys(body)) if (!allowed.has(key)) fields[`${prefix}${key}`] = 'This field is not allowed.'
}
const text = (value, key, fields, max, { nullable = true } = {}) => {
  if (nullable && (value == null || value === '')) return null
  if (typeof value !== 'string') { fields[key] = 'Enter text.'; return null }
  const normalized = value.trim()
  if (!normalized || normalized.length > max || control.test(normalized)) fields[key] = `Enter 1 to ${max} characters.`
  return normalized
}
const id = (value, key, fields, nullable = true) => {
  if (nullable && value == null) return null
  const normalized = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof normalized !== 'string' || !/^[1-9]\d*$/.test(normalized)) { fields[key] = 'Choose a valid item.'; return null }
  return normalized
}
const integer = (value, key, fields, { nullable = true, min = 0, max = 2_147_483_647 } = {}) => {
  if (nullable && value == null) return null
  if (!Number.isSafeInteger(value) || value < min || value > max) fields[key] = `Enter a whole number from ${min} to ${max}.`
  return value
}
const boolean = (value, key, fields) => {
  if (typeof value !== 'boolean') fields[key] = 'Choose true or false.'
  return value
}

export function validateProductId(value) {
  const fields = {}; const result = id(value, 'id', fields, false)
  if (Object.keys(fields).length) throw invalid(fields)
  return result
}

export function validateProductCreationKey(value) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw invalid({ creationKey: 'Send a valid product creation key.' })
  }
  return value.toLowerCase()
}

export function validateProductList(query) {
  const fields = {}
  own(query, new Set(['page', 'pageSize', 'search', 'status', 'category', 'brand']), fields)
  const page = query.page == null ? 1 : Number(query.page)
  const pageSize = query.pageSize == null ? 20 : Number(query.pageSize)
  if (!Number.isInteger(page) || page < 1) fields.page = 'Choose a valid page.'
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fields.pageSize = 'Choose 1 to 100 items per page.'
  if (query.status && !['draft', 'active', 'archived'].includes(query.status)) fields.status = 'Choose a valid status.'
  for (const key of ['search', 'category', 'brand']) if (query[key] != null && (typeof query[key] !== 'string' || query[key].length > 100)) fields[key] = 'Enter a valid filter.'
  if (Object.keys(fields).length) throw invalid(fields)
  return { page, pageSize, search: query.search?.trim() ?? '', status: query.status ?? '', category: query.category ?? '', brand: query.brand ?? '' }
}

export function validateProductStatus(body) {
  if (!object(body)) throw invalid({ request: 'Send a JSON object.' })
  const fields = {}; own(body, new Set(['status']), fields)
  if (!['draft', 'active', 'archived'].includes(body.status)) fields.status = 'Choose draft, active, or archived.'
  if (Object.keys(fields).length) throw invalid(fields)
  return body.status
}

export function validateProduct(body, { allowStagedMedia = false } = {}) {
  if (!object(body)) throw invalid({ request: 'Send a JSON object.' })
  const fields = {}; own(body, PRODUCT_FIELDS, fields)
  const name = text(body.name, 'name', fields, 80)
  const description = body.description == null || body.description === '' ? null : text(body.description, 'description', fields, 1000)
  const productSku = text(body.productSku, 'productSku', fields, 24)
  if (productSku && !SKU.test(productSku)) fields.productSku = 'Use letters, numbers, and hyphens only.'
  const requiredReference = (key, label) => {
    const result = id(body[key], key, fields, false)
    if (!result || result.length > 19 || BigInt(result) > 9_223_372_036_854_775_807n) fields[key] = `Choose a valid ${label}.`
    return result
  }
  const categoryId = requiredReference('categoryId', 'category')
  const brandId = requiredReference('brandId', 'brand')
  const basePriceCents = integer(body.basePriceCents, 'basePriceCents', fields)
  const salePriceCents = integer(body.salePriceCents, 'salePriceCents', fields, { min: 1 })
  if (salePriceCents != null && basePriceCents != null && salePriceCents >= basePriceCents) fields.salePriceCents = 'Sale price must be lower than the base price.'
  const isBestSeller = boolean(body.isBestSeller, 'isBestSeller', fields)
  const isKdRecommendation = boolean(body.isKdRecommendation, 'isKdRecommendation', fields)
  const kdRecommendationOrder = integer(body.kdRecommendationOrder, 'kdRecommendationOrder', fields, { min: 1 })
  if (!isKdRecommendation && kdRecommendationOrder != null) fields.kdRecommendationOrder = 'KD order is allowed only for a KD Recommendation.'
  if (!Array.isArray(body.media)) fields.media = 'Send a media array.'
  if (!Array.isArray(body.options)) fields.options = 'Send an options array.'
  if (!Array.isArray(body.variants)) fields.variants = 'Send a variants array.'
  const acknowledgeStockBelowReserved = body.acknowledgeStockBelowReserved === undefined ? false : boolean(body.acknowledgeStockBelowReserved, 'acknowledgeStockBelowReserved', fields)

  const media = Array.isArray(body.media) ? body.media.map((item, index) => {
    const key = `media.${index}.`; if (!object(item)) { fields[`media.${index}`] = 'Send an object.'; return null }
    own(item, new Set(['id', 'key', 'mediaId', 'position', 'isActive', 'description', ...(allowStagedMedia ? ['stagedImageKey'] : [])]), fields, key)
    const stagedImageKey = allowStagedMedia && item.stagedImageKey != null ? text(item.stagedImageKey, `${key}stagedImageKey`, fields, 36, { nullable: false }) : null
    if (stagedImageKey != null && !UUID.test(stagedImageKey)) fields[`${key}stagedImageKey`] = 'Choose a valid staged image.'
    return {
      id: id(item.id, `${key}id`, fields),
      key: text(item.key, `${key}key`, fields, 80, { nullable: false }),
      mediaId: allowStagedMedia && stagedImageKey != null && item.mediaId == null
        ? null
        : id(item.mediaId, `${key}mediaId`, fields, false),
      ...(allowStagedMedia ? { stagedImageKey: stagedImageKey?.toLowerCase() ?? null } : {}),
      position: integer(item.position, `${key}position`, fields, { nullable: false, min: 1 }),
      isActive: boolean(item.isActive, `${key}isActive`, fields),
      description: item.description == null || item.description === '' ? null : text(item.description, `${key}description`, fields, 120),
    }
  }).filter(Boolean) : []
  const options = Array.isArray(body.options) ? body.options.map((option, optionIndex) => {
    const key = `options.${optionIndex}.`; if (!object(option)) { fields[`options.${optionIndex}`] = 'Send an object.'; return null }
    own(option, new Set(['id', 'key', 'name', 'position', 'isActive', 'values']), fields, key)
    if (!Array.isArray(option.values)) fields[`${key}values`] = 'Send a values array.'
    return {
      id: id(option.id, `${key}id`, fields), key: text(option.key, `${key}key`, fields, 80, { nullable: false }),
      name: text(option.name, `${key}name`, fields, 24, { nullable: false }),
      position: integer(option.position, `${key}position`, fields, { nullable: false, min: 1 }),
      isActive: boolean(option.isActive, `${key}isActive`, fields),
      values: Array.isArray(option.values) ? option.values.map((value, valueIndex) => {
        const valueKey = `${key}values.${valueIndex}.`; if (!object(value)) { fields[`${key}values.${valueIndex}`] = 'Send an object.'; return null }
        own(value, new Set(['id', 'key', 'label', 'position', 'isActive', 'priceAdjustmentCents', 'mediaKey']), fields, valueKey)
        return { id: id(value.id, `${valueKey}id`, fields), key: text(value.key, `${valueKey}key`, fields, 80, { nullable: false }), label: text(value.label, `${valueKey}label`, fields, 24, { nullable: false }), position: integer(value.position, `${valueKey}position`, fields, { nullable: false, min: 1 }), isActive: boolean(value.isActive, `${valueKey}isActive`, fields), priceAdjustmentCents: integer(value.priceAdjustmentCents, `${valueKey}priceAdjustmentCents`, fields, { nullable: false }), mediaKey: value.mediaKey == null ? null : text(value.mediaKey, `${valueKey}mediaKey`, fields, 80, { nullable: false }) }
      }).filter(Boolean) : [],
    }
  }).filter(Boolean) : []
  const variants = Array.isArray(body.variants) ? body.variants.map((variant, index) => {
    const key = `variants.${index}.`; if (!object(variant)) { fields[`variants.${index}`] = 'Send an object.'; return null }
    own(variant, new Set(['id', 'key', 'valueKeys', 'sku', 'priceOverrideCents', 'salePriceOverrideCents', 'onHand', 'expectedOnHand', 'threshold', 'mediaKey', 'isActive']), fields, key)
    const sku = text(variant.sku, `${key}sku`, fields, 32)
    if (sku && !SKU.test(sku)) fields[`${key}sku`] = 'Use letters, numbers, and hyphens only.'
    if (!Array.isArray(variant.valueKeys) || variant.valueKeys.some((value) => typeof value !== 'string')) fields[`${key}valueKeys`] = 'Send valid option value keys.'
    const priceOverrideCents = integer(variant.priceOverrideCents, `${key}priceOverrideCents`, fields, { min: 1 })
    const salePriceOverrideCents = integer(variant.salePriceOverrideCents, `${key}salePriceOverrideCents`, fields, { min: 1 })
    if (priceOverrideCents != null && salePriceOverrideCents != null && salePriceOverrideCents >= priceOverrideCents) fields[`${key}salePriceOverrideCents`] = 'Sale price must be lower than the variant price.'
    return { id: id(variant.id, `${key}id`, fields), key: text(variant.key, `${key}key`, fields, 160, { nullable: false }), valueKeys: Array.isArray(variant.valueKeys) ? variant.valueKeys : [], sku, priceOverrideCents, salePriceOverrideCents, onHand: integer(variant.onHand, `${key}onHand`, fields, { max: STOCK_ON_HAND_MAX }), expectedOnHand: 'expectedOnHand' in variant ? integer(variant.expectedOnHand, `${key}expectedOnHand`, fields, { max: STOCK_ON_HAND_MAX }) : undefined, threshold: 'threshold' in variant ? integer(variant.threshold, `${key}threshold`, fields, { min: 0, max: LOW_STOCK_THRESHOLD_MAX }) : undefined, mediaKey: variant.mediaKey == null ? null : text(variant.mediaKey, `${key}mediaKey`, fields, 80, { nullable: false }), isActive: boolean(variant.isActive, `${key}isActive`, fields) }
  }).filter(Boolean) : []
  if (Object.keys(fields).length) throw invalid(fields)
  return { name, description, productSku, categoryId, brandId, basePriceCents, salePriceCents, isBestSeller, isKdRecommendation, kdRecommendationOrder, media, options, variants, acknowledgeStockBelowReserved }
}
