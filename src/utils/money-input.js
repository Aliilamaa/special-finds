export function centsToDollarInput(cents) {
  if (cents == null) return ''
  const whole = Math.floor(cents / 100)
  const fraction = cents % 100
  return fraction ? `${whole}.${String(fraction).padStart(2, '0')}` : String(whole)
}

export function dollarInputToCents(value) {
  const match = String(value).trim().match(/^(\d{1,3})(?:\.(\d{1,2}))?$/)
  if (!match) return null
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'))
}
