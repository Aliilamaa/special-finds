import { normalizeLebanesePhone } from '../../shared/phone.js'
import { HttpError } from '../utils/http-error.js'
import { currentPasswordField, validateEmail } from './auth.js'

export const CONTENT_SECTIONS = Object.freeze([
  'announcement_bar',
  'delivery_policy',
  'cancellation_refund_policy',
  'privacy_policy',
  'terms_and_conditions',
])

const BAR_LIMITS = Object.freeze({ announcement_bar: 1000 })
const STORE_FIELDS = Object.freeze([
  'supportEmail',
  'businessPhone',
  'instagramUrl',
  'orderNotificationEmail',
  'freeDelivery',
  'deliveryFeeInsideCents',
  'deliveryFeeOutsideCents',
])

function validationError(fields) {
  throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
}

function validObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
}

function nullableEmail(value, required, fields, key) {
  if (value == null || value === '') {
    if (required) fields[key] = 'Enter a valid email address.'
    return null
  }
  // PostgreSQL rejects NUL, and contact identifiers have no valid control characters.
  // eslint-disable-next-line no-control-regex
  const email = typeof value === 'string' && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
    ? validateEmail(value)
    : null
  if (!email) fields[key] = 'Enter a valid email address (maximum 254 characters).'
  return email
}

function nullablePhone(value, fields) {
  if (value == null || value === '') return null
  const phone = typeof value === 'string' ? normalizeLebanesePhone(value) : null
  if (!phone) fields.businessPhone = 'Enter a valid Lebanese phone number.'
  return phone
}

function nullableInstagram(value, fields) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || value.length > 200) {
    fields.instagramUrl = 'Enter a valid Instagram URL.'
    return null
  }
  let url
  try {
    url = new URL(value.trim())
  } catch {
    fields.instagramUrl = 'Enter a valid Instagram URL.'
    return null
  }
  const valid = url.protocol === 'https:'
    && ['instagram.com', 'www.instagram.com'].includes(url.hostname.toLowerCase())
    && !url.username
    && !url.password
    && !url.port
    && !url.search
    && !url.hash
    && /^[\w./-]*$/.test(url.pathname)
  if (!valid) {
    fields.instagramUrl = 'Enter a valid Instagram URL.'
    return null
  }
  return `https://www.instagram.com${url.pathname}`
}

function nullableCents(value, fields, key) {
  if (value == null) return null
  if (!Number.isSafeInteger(value) || value < 0 || value > 2_147_483_647) {
    fields[key] = 'Enter a non-negative whole number of cents or null.'
    return null
  }
  return value
}

export function validateStoreDetails(body) {
  const fields = {}
  if (!validObject(body)) validationError({ request: 'Send a JSON object.' })
  for (const key of Object.keys(body)) {
    if (!STORE_FIELDS.includes(key) && key !== 'currentPassword') fields[key] = 'This field is not allowed.'
  }
  for (const key of STORE_FIELDS) {
    if (!(key in body)) fields[key] = 'This field is required.'
  }
  const values = {
    supportEmail: nullableEmail(body.supportEmail, true, fields, 'supportEmail'),
    businessPhone: nullablePhone(body.businessPhone, fields),
    instagramUrl: nullableInstagram(body.instagramUrl, fields),
    orderNotificationEmail: nullableEmail(body.orderNotificationEmail, false, fields, 'orderNotificationEmail'),
    freeDelivery: body.freeDelivery,
    deliveryFeeInsideCents: nullableCents(body.deliveryFeeInsideCents, fields, 'deliveryFeeInsideCents'),
    deliveryFeeOutsideCents: nullableCents(body.deliveryFeeOutsideCents, fields, 'deliveryFeeOutsideCents'),
  }
  if (typeof body.freeDelivery !== 'boolean') fields.freeDelivery = 'Choose whether free delivery is enabled.'
  // Optional here: the service requires it only when the new-order email changes (R05 step-up).
  const currentPassword = 'currentPassword' in body ? currentPasswordField(body, fields) : null
  if (Object.keys(fields).length) validationError(fields)
  return { ...values, currentPassword }
}

export function validateContentSection(section) {
  if (!CONTENT_SECTIONS.includes(section)) validationError({ section: 'Choose a supported Website Content section.' })
  return section
}

export function validateContentVersion(section, body) {
  if (!validObject(body)) validationError({ request: 'Send a JSON object.' })
  const fields = {}
  if (section in BAR_LIMITS) {
    for (const key of Object.keys(body)) {
      if (!['isEnabled', 'text'].includes(key)) fields[key] = 'This field is not allowed.'
    }
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (typeof body.isEnabled !== 'boolean') fields.isEnabled = 'Choose whether this bar is enabled.'
    if (body.isEnabled && !text) fields.text = 'Enter text, or turn the bar off.'
    if (text.length > BAR_LIMITS[section]) fields.text = `Use at most ${BAR_LIMITS[section]} characters.`
    if (Object.keys(fields).length) validationError(fields)
    return { isEnabled: body.isEnabled, title: null, body: text }
  }

  for (const key of Object.keys(body)) {
    if (!['title', 'body'].includes(key)) fields[key] = 'This field is not allowed.'
  }
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const text = typeof body.body === 'string' ? body.body.trim() : ''
  if (!title || title.length > 120) fields.title = 'Enter a title of 1 to 120 characters.'
  if (!text || text.length > 20_000) fields.body = 'Enter policy text of 1 to 20000 characters.'
  if (Object.keys(fields).length) validationError(fields)
  return { isEnabled: null, title, body: text }
}

export function validateHomepagePictures(body) {
  const fields = {}
  if (!validObject(body) || Object.keys(body).some((key) => key !== 'pictures')) validationError({ request: 'Send a pictures array.' })
  if (!Array.isArray(body.pictures) || body.pictures.length > 10) validationError({ pictures: 'Add no more than 10 homepage pictures.' })
  const pictures = body.pictures.map((picture, index) => {
    const key = `pictures.${index}`
    if (!validObject(picture) || Object.keys(picture).some((name) => !['mediaId', 'alt'].includes(name))) {
      fields[key] = 'Choose an uploaded image and enter its alternative text.'
      return null
    }
    const mediaId = typeof picture.mediaId === 'number' && Number.isSafeInteger(picture.mediaId) ? String(picture.mediaId) : picture.mediaId
    if (typeof mediaId !== 'string' || !/^[1-9]\d*$/.test(mediaId)) fields[`${key}.mediaId`] = 'Choose a valid uploaded image.'
    const alt = typeof picture.alt === 'string' ? picture.alt.trim() : ''
    if (!alt || alt.length > 120) fields[`${key}.alt`] = 'Enter alternative text of 1 to 120 characters.'
    return { mediaId, alt, position: index + 1 }
  })
  const validPictures = pictures.filter(Boolean)
  if (new Set(validPictures.map(({ mediaId }) => mediaId)).size !== validPictures.length) fields.pictures = 'Each image may appear only once.'
  if (Object.keys(fields).length) validationError(fields)
  return pictures
}
