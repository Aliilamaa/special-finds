import { getCountries, getCountryCallingCode, parsePhoneNumberFromString } from 'libphonenumber-js'

// Country data and parsing come from libphonenumber-js (one shared source for
// Checkout, Track Order and the server); region names come from Intl.
export const DEFAULT_PHONE_COUNTRY = 'LB'
const REGION_NAMES = new Intl.DisplayNames(['en'], { type: 'region' })

/** Every calling code in the world, by country name: the one list both forms render. */
export const PHONE_COUNTRIES = getCountries()
  .map((code) => ({ code, callingCode: getCountryCallingCode(code), name: REGION_NAMES.of(code) ?? code }))
  .sort((first, second) => first.name.localeCompare(second.name))

/** "+961 70 123 456", "+1 202 555 0123": E.164 in, readable out (unparseable values unchanged). */
export const formatPhone = (canonical) => parsePhoneNumberFromString(String(canonical ?? ''))?.formatInternational() ?? String(canonical ?? '')

// Customer-entered text is plain; control characters are never part of a phone number.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/
const MAX_INPUT = 32

/**
 * A customer phone number as the selected `country`'s national number, or in
 * full international form (`+` / `00`), to canonical E.164; null when the
 * number is impossible, malformed or invalid for its country. A number typed
 * in international form carries its own country, so the selected country
 * never prefixes it a second time.
 */
export function normalizePhone(input, country = DEFAULT_PHONE_COUNTRY) {
  // Control characters are rejected before trimming, so a line break can never be trimmed away.
  if (typeof input !== 'string' || CONTROL.test(input)) return null
  const raw = input.trim()
  if (!raw || raw.length > MAX_INPUT) return null
  const international = raw.startsWith('+') || raw.startsWith('00')
  const parsed = parsePhoneNumberFromString(
    international ? `+${raw.replace(/^(?:\+|00)/, '')}` : raw,
    international ? undefined : country,
  )
  if (!parsed) return null
  // Lebanon keeps its mobile-only rule, so every historical Lebanese Order and
  // accepted Lebanese format still validates and normalizes exactly as before.
  if (parsed.country === DEFAULT_PHONE_COUNTRY) return normalizeLebaneseMobile(parsed.number)
  return parsed.isValid() ? parsed.number : null
}

/** Normalize a Lebanese phone number to +961 followed by its national number. */
export function normalizeLebanesePhone(input) {
  const raw = String(input ?? '').trim()
  if (!/^\+?[\d\s().-]+$/.test(raw)) return null
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+') || digits.startsWith('00')) {
    digits = digits.replace(/^00/, '')
    if (!digits.startsWith('961')) return null
    digits = digits.slice(3)
  } else if (digits.startsWith('961') && digits.length >= 10) {
    digits = digits.slice(3)
  }
  digits = digits.replace(/^0/, '')
  return /^[1-9]\d{6}$/.test(digits) || /^[78]\d{7}$/.test(digits) ? `+961${digits}` : null
}

const MOBILE = /^(?:3\d{6}|(?:70|71|76|78|79|81)\d{6})$/

/** Normalize a Lebanese mobile to +961 plus its national mobile number. */
export function normalizeLebaneseMobile(input) {
  if (typeof input !== 'string') return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(input)) return null
  const raw = input.trim()
  if (!raw || !/^\+?[\d\s().-]+$/.test(raw)) return null
  let digits = raw.replace(/\D/g, '')
  if (raw.startsWith('+')) {
    if (!digits.startsWith('961')) return null
    digits = digits.slice(3)
  } else if (digits.startsWith('00')) {
    if (!digits.startsWith('00961')) return null
    digits = digits.slice(5)
  } else if (digits.startsWith('961')) {
    digits = digits.slice(3)
  } else if (digits.startsWith('0')) {
    digits = digits.slice(1)
  }
  return MOBILE.test(digits) ? `+961${digits}` : null
}
