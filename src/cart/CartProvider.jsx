import { useEffect, useMemo, useReducer, useState } from 'react'
import { useLocation } from 'react-router-dom'
import {
  CartContext,
  cartCount,
  cartReducer,
  lineIdOf,
  readStoredCart,
  resolveLines,
  sessionStore,
  subtotalCents,
  writeStoredCart,
} from './cart.js'

/**
 * Storefront cart for this browser tab (sessionStorage: survives reloads and
 * route changes, cleared when the tab closes). Also owns the Cart drawer's
 * open state so Add to Cart on any page can open it.
 */
function CartProvider({ products, children }) {
  const [lines, dispatch] = useReducer(cartReducer, products, (catalogue) =>
    readStoredCart(sessionStore(), catalogue),
  )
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
    const items = resolveLines(lines, products)
    return {
      items,
      count: cartCount(lines),
      subtotalCents: subtotalCents(items),
      isOpen,
      lastAddedId,
      quantityInCart: (productId, variantId) =>
        lines.find((line) => line.id === lineIdOf(productId, variantId))?.quantity ?? 0,
      add(product, variant, quantity) {
        dispatch({
          type: 'add',
          productId: product.id,
          variantId: variant.id,
          quantity,
          max: variant.stock,
        })
        setLastAddedId(lineIdOf(product.id, variant.id))
        setIsOpen(true)
      },
      setQuantity(item, quantity) {
        dispatch({ type: 'setQuantity', id: item.id, quantity, max: item.variant.stock })
      },
      remove(item) {
        dispatch({ type: 'remove', id: item.id })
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
  }, [lines, products, isOpen, lastAddedId])

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>
}

export default CartProvider
