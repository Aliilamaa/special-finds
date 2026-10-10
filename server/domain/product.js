export const availableQuantity = (value) => Math.max(Number(value ?? 0), 0)

export const stockState = (available, threshold) => {
  const quantity = availableQuantity(available)
  return quantity === 0 ? 'out_of_stock' : threshold != null && quantity <= threshold ? 'low_stock' : 'in_stock'
}

export function variantPrice(product, variant, adjustment = 0) {
  const regularCents = variant.price_cents ?? (product.base_price_cents == null ? null : product.base_price_cents + adjustment)
  const configuredSale = variant.sale_price_cents ?? product.base_sale_price_cents
  const saleCents = configuredSale != null && regularCents != null && configuredSale < regularCents ? configuredSale : null
  return { regularCents, saleCents, currentCents: saleCents ?? regularCents }
}
