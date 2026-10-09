import { HttpError } from '../utils/http-error.js'

const CATEGORY_FIELDS = Object.freeze(['name', 'parentId', 'imageMediaId', 'position'])
const STATUS_FIELDS = Object.freeze(['status'])

function fail(fields) {
  throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
}

function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function id(value, key, fields, { nullable = false } = {}) {
  if (nullable && value == null) return null
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value
  if (typeof text !== 'string' || !/^[1-9]\d*$/.test(text) || BigInt(text) > 9_223_372_036_854_775_807n) {
    fields[key] = nullable ? 'Choose a valid item or null.' : 'Choose a valid category.'
    return null
  }
  return text
}

export function validateCategoryId(value) {
  const fields = {}
  const categoryId = id(value, 'id', fields)
  if (Object.keys(fields).length) fail(fields)
  return categoryId
}

export function validateCategory(body, { update = false } = {}) {
  if (!object(body)) fail({ request: 'Send a JSON object.' })
  const fields = {}
  for (const key of Object.keys(body)) {
    if (!CATEGORY_FIELDS.includes(key)) fields[key] = 'This field is not allowed.'
  }
  for (const key of update ? CATEGORY_FIELDS : ['name', 'position']) {
    if (!(key in body)) fields[key] = 'This field is required.'
  }
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 40 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) {
    fields.name = 'Enter a category name of 1 to 40 characters.'
  }
  const parentId = id(body.parentId ?? null, 'parentId', fields, { nullable: true })
  const imageMediaId = id(body.imageMediaId ?? null, 'imageMediaId', fields, { nullable: true })
  if (!Number.isSafeInteger(body.position) || body.position < 1 || body.position > 2_147_483_647) {
    fields.position = 'Enter a position as a whole number of 1 or more.'
  }
  if (Object.keys(fields).length) fail(fields)
  return { name, parentId, imageMediaId, position: body.position }
}

export function validateCategoryStatus(body) {
  if (!object(body)) fail({ request: 'Send a JSON object.' })
  const fields = {}
  for (const key of Object.keys(body)) {
    if (!STATUS_FIELDS.includes(key)) fields[key] = 'This field is not allowed.'
  }
  if (!['active', 'archived'].includes(body.status)) fields.status = 'Choose active or archived.'
  if (Object.keys(fields).length) fail(fields)
  return body.status === 'active'
}
