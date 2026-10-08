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
