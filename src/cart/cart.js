import { createContext, useContext } from 'react'
import { ORDER_LINE_QUANTITY_MAX, ORDER_LINES_MAX } from '../../shared/limits.js'

// Storefront cart: browser-only (this tab's sessionStorage), no reservations.
// A line is one sellable variant: its real catalogue identity (productId +
// variantId, the ids GET /storefront/products returns) plus a display snapshot
// taken when it was added (name, slug, chosen options, image, the server's
// price and the latest known available quantity). The ids are authoritative;
// checkout will revalidate price and stock. Money stays in integer cents.

export const CART_STORAGE_KEY = 'special-finds:cart:v1'

/** This tab's sessionStorage, or null where storage is blocked (the cart and
    mock orders then live in memory only). */
export function sessionStore() {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

/** Same product + same variant = same line; quantities merge. */
export const lineIdOf = (productId, variantId) => `${productId}::${variantId}`

const clamp = (value, min, max) => Math.min(Math.max(value, min), max)
/** The most of one line an Order may hold: the latest known available quantity, at most ORDER_LINE_QUANTITY_MAX. */
export const lineMax = (available) => Math.min(available, ORDER_LINE_QUANTITY_MAX)
/** Any requested quantity as a whole number from 1 to lineMax. */
const quantityWithin = (value, available) => clamp(Number.isSafeInteger(value) ? value : 1, 1, lineMax(available))
/** True when the cart holds as many different items as one Order may (checkout refuses more). */
export const cartFull = (lines) => lines.length >= ORDER_LINES_MAX

/**
 * The line for `variant` of `product` (a product page DTO): ids, plus what
 * the cart and checkout show. The image is the product's main photo; options
 * are the chosen values in the product's option order (none for a simple one).
 */
export function cartSnapshot(product, variant) {
  const image = product.media[0]
  return {
    productId: product.id,
    variantId: variant.id,
    slug: product.slug,
    name: product.name,
    image: image ? { src: image.url, alt: image.alt || product.name } : null,
    options: product.options.flatMap((option) => {
      const value = option.values.find(({ id }) => variant.optionValueIds.includes(id))
      return value ? [{ name: option.name, value: value.label }] : []
    }),
    price: { regularCents: variant.price.regularCents, currentCents: variant.price.currentCents },
    availableQuantity: variant.availableQuantity,
  }
}

export function cartReducer(lines, action) {
  switch (action.type) {
    case 'add': {
      // Adding again refreshes the snapshot, so the line keeps the latest known price and stock.
      const { line } = action
      const id = lineIdOf(line.productId, line.variantId)
      const existing = lines.find((item) => item.id === id)
      if (existing) {
        return lines.map((item) =>
          item.id === id
            ? { ...item, ...line, quantity: quantityWithin(item.quantity + action.quantity, line.availableQuantity) }
            : item,
        )
      }
      if (cartFull(lines)) return lines
      return [...lines, { id, ...line, quantity: quantityWithin(action.quantity, line.availableQuantity) }]
    }
    case 'setQuantity':
      return lines.map((line) =>
        line.id === action.id
          ? { ...line, quantity: quantityWithin(action.quantity, line.availableQuantity) }
          : line,
      )
    case 'remove':
      return lines.filter((line) => line.id !== action.id)
    case 'refresh':
      return lines.map((line) => {
        const product = action.products.find((item) => item.id === line.productId)
        if (!product) return line
        const variant = product.variants.find((item) => item.id === line.variantId)
        // Keep the shopper's requested quantity visible when availability fell;
        // checkout must ask them to review it, never silently reduce it.
        return variant
          ? { ...line, ...cartSnapshot(product, variant), quantity: line.quantity }
          : { ...line, availableQuantity: 0 }
      })
    case 'clear':
      return []
    default:
      return lines
  }
}

/** Total number of items (the header count). */
export const cartCount = (lines) => lines.reduce((sum, line) => sum + line.quantity, 0)

/** Lines with their unit price (the server's current price) and line total. */
export const cartItems = (lines) =>
  lines.map((line) => ({ ...line, unitCents: line.price.currentCents, lineCents: line.price.currentCents * line.quantity }))

export const subtotalCents = (items) => items.reduce((sum, item) => sum + item.lineCents, 0)

const ID = /^[1-9]\d*$/
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const text = (value) => typeof value === 'string'
const count = (value) => Number.isSafeInteger(value) && value >= 0

/** A stored line this cart wrote, or null: older mock-catalogue lines and anything malformed. */
function storedLine(entry) {
  const valid =
    text(entry?.productId) && ID.test(entry.productId) &&
    text(entry.variantId) && ID.test(entry.variantId) &&
    text(entry.slug) && SLUG.test(entry.slug) && text(entry.name) &&
    Array.isArray(entry.options) && entry.options.every((option) => text(option?.name) && text(option.value)) &&
    (entry.image === null || (text(entry.image?.src) && text(entry.image.alt))) &&
    count(entry.price?.regularCents) && count(entry.price.currentCents) &&
    count(entry.availableQuantity) && entry.availableQuantity > 0 && Number.isSafeInteger(entry.quantity)
  if (!valid) return null
  const { productId, variantId, slug, name, options, image, price, availableQuantity, quantity } = entry
  return {
    id: lineIdOf(productId, variantId),
    productId, variantId, slug, name,
    options: options.map((option) => ({ name: option.name, value: option.value })),
    image: image && { src: image.src, alt: image.alt },
    price: { regularCents: price.regularCents, currentCents: price.currentCents },
    availableQuantity,
    quantity: clamp(quantity, 1, lineMax(availableQuantity)),
  }
}

/** The saved cart: only well-formed lines, quantities clamped to 1..latest known available. */
export function readStoredCart(storage) {
  try {
    const raw = JSON.parse(storage?.getItem(CART_STORAGE_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.map(storedLine).filter(Boolean) : []
  } catch {
    return []
  }
}

export function writeStoredCart(storage, lines) {
  try {
    storage?.setItem(CART_STORAGE_KEY, JSON.stringify(lines))
  } catch {
    // Storage full or blocked (private mode): the cart still works this visit.
  }
}

export const CartContext = createContext(null)

export function useCart() {
  const cart = useContext(CartContext)
  if (!cart) throw new Error('useCart must be used inside <CartProvider>')
  return cart
}
