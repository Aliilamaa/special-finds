export const availableQuantity = (value) => Math.max(Number(value ?? 0), 0)

/**
 * The one below-Reserved rule (Product Editor and Inventory Adjust): a stock
 * change that lowers On hand to below the quantity reserved by pending and
 * confirmed orders needs an explicit acknowledgement. Leaving stock as it is,
 * or adding to it, never does. Orders are never changed either way.
 */
export const needsBelowReservedAcknowledgement = (current, next, reserved) =>
  next < Number(current ?? 0) && next < Number(reserved)

/** A stock change as a stock_movements row: the signed change and the balance it left. */
export const stockMovement = (current, next) => ({ change: next - Number(current ?? 0), after: next })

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
