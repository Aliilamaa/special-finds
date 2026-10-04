import { createContext, useContext } from 'react'
import { effectivePriceCents } from '../utils/catalog.js'

// Mock frontend cart (Phase 2D): browser-only, no backend, no reservations.
// A line is one product configuration: { id, productId, variantId, quantity }.
// Names, options, prices and stock are always read from the catalogue, so a
// stored cart can never show a stale price. Money stays in integer cents.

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

export function cartReducer(lines, action) {
  switch (action.type) {
    case 'add': {
      const id = lineIdOf(action.productId, action.variantId)
      const existing = lines.find((line) => line.id === id)
      if (existing) {
        return lines.map((line) =>
          line.id === id
            ? { ...line, quantity: Math.min(line.quantity + action.quantity, action.max) }
            : line,
        )
      }
      return [
        ...lines,
        {
          id,
          productId: action.productId,
          variantId: action.variantId,
          quantity: clamp(action.quantity, 1, action.max),
        },
      ]
    }
    case 'setQuantity':
      return lines.map((line) =>
        line.id === action.id
          ? { ...line, quantity: clamp(action.quantity, 1, action.max) }
          : line,
      )
    case 'remove':
      return lines.filter((line) => line.id !== action.id)
    case 'clear':
      return []
    default:
      return lines
  }
}

/** Total number of items (the header count). */
export const cartCount = (lines) => lines.reduce((sum, line) => sum + line.quantity, 0)

/** Lines joined with their catalogue product and variant; unknown ones dropped. */
export function resolveLines(lines, products) {
  return lines.flatMap((line) => {
    const product = products.find((item) => item.id === line.productId)
    const variant = product?.variants?.find((item) => item.id === line.variantId)
    if (!variant) return []
    const unitCents = effectivePriceCents(variant)
    return [{ ...line, product, variant, unitCents, lineCents: unitCents * line.quantity }]
  })
}

export const subtotalCents = (items) => items.reduce((sum, item) => sum + item.lineCents, 0)

/**
 * The saved cart, re-validated against the catalogue: malformed entries,
 * products or variants that no longer exist, and out-of-stock variants are
 * dropped; quantities are clamped to 1..stock.
 */
export function readStoredCart(storage, products) {
  try {
    const raw = JSON.parse(storage?.getItem(CART_STORAGE_KEY) ?? '[]')
    if (!Array.isArray(raw)) return []
    const wellFormed = raw.filter(
      (entry) =>
        typeof entry?.productId === 'string' &&
        typeof entry?.variantId === 'string' &&
        Number.isInteger(entry?.quantity),
    )
    return resolveLines(
      wellFormed.map((entry) => ({ ...entry, id: lineIdOf(entry.productId, entry.variantId) })),
      products,
    )
      .filter((item) => item.variant.stock > 0)
      .map(({ id, productId, variantId, quantity, variant }) => ({
        id,
        productId,
        variantId,
        quantity: clamp(quantity, 1, variant.stock),
      }))
  } catch {
    return []
  }
}

/** Only ids and quantities are stored; everything else comes from the catalogue. */
export function writeStoredCart(storage, lines) {
  try {
    storage?.setItem(
      CART_STORAGE_KEY,
      JSON.stringify(
        lines.map(({ productId, variantId, quantity }) => ({ productId, variantId, quantity })),
      ),
    )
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
