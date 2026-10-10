import { LOW_STOCK_THRESHOLD_MAX, STOCK_ON_HAND_MAX } from '../../shared/limits.js'
import { HttpError } from '../utils/http-error.js'

/** Inventory Adjust's reasons (stock_movements.reason for source 'inventory'), exactly. */
export const ADJUSTMENT_REASONS = Object.freeze(['received', 'damaged', 'lost', 'correction', 'other'])
const STATES = ['in_stock', 'low_stock', 'out_of_stock', 'alerts']
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// Notes are plain text: line breaks and tabs are fine, other control characters are not.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/

const invalid = (fields) => new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
const object = (value) => value && typeof value === 'object' && !Array.isArray(value)
const only = (body, allowed, fields) => {
  for (const key of Object.keys(body)) if (!allowed.includes(key)) fields[key] = 'This field is not allowed.'
}
const pageOf = (query, fields, defaultSize) => {
  const page = query.page == null ? 1 : Number(query.page)
  const pageSize = query.pageSize == null ? defaultSize : Number(query.pageSize)
  if (typeof (query.page ?? '') !== 'string' || !Number.isInteger(page) || page < 1 || page > 100_000) fields.page = 'Choose a valid page.'
  if (typeof (query.pageSize ?? '') !== 'string' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) fields.pageSize = 'Choose 1 to 100 items per page.'
  return { page, pageSize }
}

export function validateVariantId(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,17}$/.test(value)) throw invalid({ variantId: 'Choose a valid variant.' })
  return value
}

export function validateInventoryList(query) {
  const fields = {}
  only(query, ['page', 'pageSize', 'search', 'category', 'status'], fields)
  const { page, pageSize } = pageOf(query, fields, 10)
  const read = (key, max) => {
    if (query[key] == null || query[key] === '') return ''
    if (typeof query[key] !== 'string' || query[key].length > max) { fields[key] = 'Enter a valid filter.'; return '' }
    return query[key].trim()
  }
  const search = read('search', 100)
  const category = read('category', 60)
  const status = read('status', 20)
  if (category && !SLUG.test(category)) fields.category = 'Choose a valid category.'
  if (status && !STATES.includes(status)) fields.status = 'Choose a valid stock state.'
  if (Object.keys(fields).length) throw invalid(fields)
  return { page, pageSize, search, category, status }
}

export function validateMovementList(query) {
  const fields = {}
  only(query, ['page', 'pageSize'], fields)
  const result = pageOf(query, fields, 20)
  if (Object.keys(fields).length) throw invalid(fields)
  return result
}

export function validateAdjustment(body) {
  if (!object(body)) throw invalid({ request: 'Send a JSON object.' })
  const fields = {}
  only(body, ['delta', 'reason', 'note', 'acknowledgeStockBelowReserved'], fields)
  const { delta, reason } = body
  if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > STOCK_ON_HAND_MAX) fields.delta = `Enter a whole number other than 0, up to ${STOCK_ON_HAND_MAX} either way.`
  if (typeof reason !== 'string' || !ADJUSTMENT_REASONS.includes(reason)) fields.reason = 'Choose a reason.'
  let note = null
  if (body.note != null && body.note !== '') {
    if (typeof body.note !== 'string') fields.note = 'Enter text.'
    else {
      note = body.note.trim() || null
      if (note && (note.length > 200 || CONTROL.test(note))) fields.note = 'Enter up to 200 characters.'
    }
  }
  const acknowledge = body.acknowledgeStockBelowReserved ?? false
  if (typeof acknowledge !== 'boolean') fields.acknowledgeStockBelowReserved = 'Choose true or false.'
  if (Object.keys(fields).length) throw invalid(fields)
  return { delta, reason, note, acknowledgeStockBelowReserved: acknowledge }
}

export function validateThreshold(body) {
  if (!object(body)) throw invalid({ request: 'Send a JSON object.' })
  const fields = {}
  only(body, ['threshold'], fields)
  if (!('threshold' in body)) fields.threshold = 'Send a threshold, or null for none.'
  const { threshold } = body
  if (threshold !== null && threshold !== undefined && (!Number.isSafeInteger(threshold) || threshold < 0 || threshold > LOW_STOCK_THRESHOLD_MAX)) fields.threshold = `Enter a whole number from 0 to ${LOW_STOCK_THRESHOLD_MAX}, or none.`
  if (Object.keys(fields).length) throw invalid(fields)
  return threshold ?? null
}
