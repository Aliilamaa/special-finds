import { useId, useState } from 'react'
import { useCart } from './cart.js'
import {
  findVariant,
  initialSelection,
  maxVariantStock,
  missingGroups,
} from '../utils/catalog.js'

/** "color", "color and size", "a, b and c". */
function joinNames(names) {
  return names.length < 2
    ? names[0]
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/**
 * Choosing a variant and adding it to the cart (the product page): every
 * option group must be chosen, a sold-out combination cannot be added (the
 * page disables Add to Cart for it), and the cart never holds more than the
 * variant's stock. `name` prefixes the option radio groups.
 */
export function useVariantPurchase(product) {
  const cart = useCart()
  const name = useId()
  const [selection, setSelection] = useState(() => initialSelection(product))
  const [attempted, setAttempted] = useState(false)
  const [message, setMessage] = useState('')

  const variant = findVariant(product, selection)
  const unavailable = variant?.stock === 0
  const missing = missingGroups(product, selection)
  const inCart = variant ? cart.quantityInCart(product.id, variant.id) : 0
  // What can still be added: of the chosen variant, or before one is chosen,
  // the largest stock any variant has.
  const ceiling = variant ? variant.stock - inCart : maxVariantStock(product)

  function select(groupId, value) {
    setSelection((current) => ({ ...current, [groupId]: value }))
    setMessage('')
  }

  /**
   * Adds `quantity` of the chosen variant, or says why it cannot and focuses
   * the first unanswered group inside `form`. True when added.
   */
  function add(quantity, form) {
    setAttempted(true)
    if (missing.length > 0) {
      setMessage(`Choose a ${joinNames(missing.map((group) => group.name.toLowerCase()))}.`)
      form
        ?.querySelector(`input[name="${name}-${missing[0].id}"]:not(:disabled)`)
        ?.focus()
      return false
    }
    // Unreachable through the disabled button; still never adds stock 0.
    if (unavailable) return false
    if (ceiling <= 0) {
      setMessage('All available stock of this option is already in your cart.')
      return false
    }
    cart.add(product, variant, quantity)
    setMessage('')
    setAttempted(false)
    return true
  }

  return { name, selection, select, variant, unavailable, missing, attempted, message, ceiling, add }
}
