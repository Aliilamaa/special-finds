import { HttpError } from '../utils/http-error.js'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const USERNAME_PATTERN = /^[A-Za-z0-9_-]+$/
export const USERNAME_MIN_LENGTH = 3
export const USERNAME_MAX_LENGTH = 32
export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 1024

export function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function validateEmail(value) {
  const email = normalizeEmail(value)
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null
}

export function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function validateUsername(value) {
  const username = normalizeUsername(value)
  return username.length >= USERNAME_MIN_LENGTH
    && username.length <= USERNAME_MAX_LENGTH
    && USERNAME_PATTERN.test(username)
    ? username
    : null
}

export function validateLogin(body) {
  const fields = {}
  const validObject = body && typeof body === 'object' && !Array.isArray(body)
  const username = validObject ? validateUsername(body.username) : null
  const password = validObject && typeof body.password === 'string' ? body.password : ''
  if (!username) fields.username = 'Enter a valid username.'
  if (!password || password.length > PASSWORD_MAX_LENGTH) fields.password = 'Enter a valid password.'
  if (!validObject || Object.keys(body).some((key) => !['username', 'password'].includes(key))) {
    fields.request = 'Send only username and password.'
  }
  if (Object.keys(fields).length) {
    throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
  }
  return { username, password }
}

function objectBody(body) {
  return body && typeof body === 'object' && !Array.isArray(body)
}

export function validatePasswordResetRequest(body) {
  const fields = {}
  const email = objectBody(body) ? validateEmail(body.email) : null
  if (!email) fields.email = 'Enter a valid email address.'
  if (!objectBody(body) || Object.keys(body).some((key) => key !== 'email')) fields.request = 'Send only the Admin email.'
  if (Object.keys(fields).length) throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
  return { email }
}

export function validatePasswordReset(body) {
  const fields = {}
  const token = objectBody(body) && typeof body.token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(body.token) ? body.token : null
  const password = objectBody(body) && typeof body.password === 'string' ? body.password : ''
  if (!token) fields.token = 'This reset link is invalid or has expired.'
  if (password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    fields.password = `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`
  }
  if (!objectBody(body) || Object.keys(body).some((key) => !['token', 'password'].includes(key))) fields.request = 'Send only the reset token and new password.'
  if (Object.keys(fields).length) throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
  return { token, password }
}

// Step-up (R05): the current password accompanies every account change; it is checked by the service, not here.
export function currentPasswordField(body, fields) {
  const value = body?.currentPassword
  if (typeof value !== 'string' || !value || value.length > PASSWORD_MAX_LENGTH) {
    fields.currentPassword = 'Enter your current password.'
    return null
  }
  return value
}

export function validateAccountUpdate(body) {
  const fields = {}
  const username = objectBody(body) ? validateUsername(body.username) : null
  const email = objectBody(body) ? validateEmail(body.email) : null
  if (!username) fields.username = 'Use 3 to 32 letters, numbers, underscores, or hyphens.'
  if (!email) fields.email = 'Enter a valid email address.'
  const currentPassword = currentPasswordField(objectBody(body) ? body : null, fields)
  if (!objectBody(body) || Object.keys(body).some((key) => !['username', 'email', 'currentPassword'].includes(key))) fields.request = 'Send only username, email and current password.'
  if (Object.keys(fields).length) throw new HttpError(422, 'validation_error', 'The request contains invalid fields.', { fields })
  return { username, email, currentPassword }
}

export function validateAdminInput({ username, email, name, password }) {
  const normalizedUsername = validateUsername(username)
  const normalizedEmail = validateEmail(email)
  const normalizedName = typeof name === 'string' ? name.trim() : ''
  if (!normalizedUsername) throw new Error('Username must be 3 to 32 letters, numbers, underscores, or hyphens.')
  if (!normalizedEmail) throw new Error('Enter a valid email address (maximum 254 characters).')
  if (!normalizedName || normalizedName.length > 80) throw new Error('Name must be 1 to 80 characters.')
  if (typeof password !== 'string' || password.length < PASSWORD_MIN_LENGTH || password.length > PASSWORD_MAX_LENGTH) {
    throw new Error(`Password must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters.`)
  }
  return { username: normalizedUsername, email: normalizedEmail, name: normalizedName, password }
}
