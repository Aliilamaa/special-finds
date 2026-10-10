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
