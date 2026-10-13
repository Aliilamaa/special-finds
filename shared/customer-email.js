import { normalizeEmailAddress } from './email.js'

/**
 * Guest checkout accepts mainstream email providers only: exact domains, matched case-insensitively.
 * Deliberately strict (no custom, business, typo or made-up domains, no DNS lookups). Add a provider here;
 * the storefront and the checkout API both read this list.
 */
export const CUSTOMER_EMAIL_PROVIDERS = Object.freeze([
  'gmail.com', 'googlemail.com',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'yahoo.co.uk', 'yahoo.fr', 'yahoo.de', 'yahoo.ca', 'yahoo.com.au',
  'icloud.com', 'me.com', 'mac.com',
  'proton.me', 'protonmail.com',
  'aol.com',
  'zoho.com',
  'gmx.com', 'gmx.net',
  'mail.com',
])

export const INVALID_EMAIL = 'Enter a valid email address.'
export const UNSUPPORTED_EMAIL_PROVIDER = 'Please use a supported email provider.'

const providers = new Set(CUSTOMER_EMAIL_PROVIDERS)

/**
 * A customer's checkout email: `{ email }` (trimmed, domain lowercased, local part as typed) when it is a
 * well-formed address on an approved provider, otherwise `{ error }` with the message to show.
 */
export function checkCustomerEmail(value) {
  if (!normalizeEmailAddress(value)) return { error: INVALID_EMAIL }
  const email = value.trim()
  const at = email.lastIndexOf('@')
  const domain = email.slice(at + 1).toLowerCase()
  return providers.has(domain) ? { email: `${email.slice(0, at)}@${domain}` } : { error: UNSUPPORTED_EMAIL_PROVIDER }
}
