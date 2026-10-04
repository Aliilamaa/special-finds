// Money is integer cents (USD) everywhere; 4800 = $48. Dividing by 100 happens
// only here, at display time, so no float is ever stored or summed.

const WHOLE = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
})

const EXACT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
})

/** 4800 -> "$48", 4850 -> "$48.50". */
export function formatPrice(cents) {
  return (cents % 100 === 0 ? WHOLE : EXACT).format(cents / 100)
}
