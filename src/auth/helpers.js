import { ApiError } from '../api/client.js'

export function authCheckStatus(error) {
  return error instanceof ApiError && error.status === 401 ? 'unauthenticated' : 'unavailable'
}

export function adminInitials(name) {
  return String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

export function safeAdminDestination(value) {
  return typeof value === 'string'
    && /^\/admin(?:\/|$)/.test(value)
    && !/^\/admin\/login(?:[/?#]|$)/.test(value)
    ? value
    : '/admin'
}
