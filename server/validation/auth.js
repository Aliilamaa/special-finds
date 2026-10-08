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
