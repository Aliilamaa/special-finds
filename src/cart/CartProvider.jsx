import { useEffect, useMemo, useReducer, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { getStorefrontProductBySlug } from '../api/products.js'
import {
  CartContext,
  cartCount,
  cartItems,
  cartReducer,
  cartSnapshot,
  lineIdOf,
  readStoredCart,
  sessionStore,
  subtotalCents,
  writeStoredCart,
} from './cart.js'

/**
 * Storefront cart for this browser tab (sessionStorage: survives reloads and
 * route changes, cleared when the tab closes). Also owns the Cart drawer's
 * open state so Add to Cart on any page can open it.
 */
function CartProvider({ children }) {
  const [lines, dispatch] = useReducer(cartReducer, undefined, () => readStoredCart(sessionStore()))
  const [isOpen, setIsOpen] = useState(false)
  const [lastAddedId, setLastAddedId] = useState(null)
  const location = useLocation()

  // Navigating closes the drawer (e.g. following a cart line to its product).
  // Adjusted during render, React's documented pattern, so no stale frame.
  const [locationKey, setLocationKey] = useState(location.key)
  if (location.key !== locationKey) {
    setLocationKey(location.key)
    setIsOpen(false)
  }

  useEffect(() => {
    writeStoredCart(sessionStore(), lines)
  }, [lines])

  const value = useMemo(() => {
    const items = cartItems(lines)
    return {
      items,
      count: cartCount(lines),
      subtotalCents: subtotalCents(items),
      isOpen,
      lastAddedId,
      quantityInCart: (productId, variantId) =>
        lines.find((line) => line.id === lineIdOf(productId, variantId))?.quantity ?? 0,
      /** `product` and `variant` as the product page has them from the API. */
      add(product, variant, quantity) {
        dispatch({ type: 'add', line: cartSnapshot(product, variant), quantity })
        setLastAddedId(lineIdOf(product.id, variant.id))
        setIsOpen(true)
      },
      setQuantity(item, quantity) {
        dispatch({ type: 'setQuantity', id: item.id, quantity })
      },
      remove(item) {
        dispatch({ type: 'remove', id: item.id })
      },
      async refresh() {
        const products = (await Promise.allSettled(
          [...new Set(lines.map(({ slug }) => slug))].map(getStorefrontProductBySlug),
        )).flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
        const refreshed = cartReducer(lines, { type: 'refresh', products })
        dispatch({ type: 'refresh', products })
        return cartItems(refreshed)
      },
      /** Only after an order is placed. */
      clear() {
        dispatch({ type: 'clear' })
        setLastAddedId(null)
      },
      open() {
        setLastAddedId(null)
        setIsOpen(true)
      },
      close() {
        setIsOpen(false)
      },
    }
  }, [lines, isOpen, lastAddedId])

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}

export default CartProvider
