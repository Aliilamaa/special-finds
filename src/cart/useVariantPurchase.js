import { useId, useState } from 'react'
import { ORDER_LINE_QUANTITY_MAX, ORDER_LINES_MAX } from '../../shared/limits.js'
import { cartFull, lineMax, useCart } from './cart.js'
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
 * Choosing a variant and adding it to the cart (the product page, `product`
 * as GET /storefront/products/:slug returns it). The variant is found by its
 * option value ids; a simple product's is its sellable variant. Add to Cart
 * is disabled (`canAdd` false) until every option is chosen, for a
 * combination with no variant, and for a sold-out one; `hint` tells screen
 * readers why. The cart never holds more than the variant's available
 * quantity. `name` prefixes the option radio groups.
 */
export function useVariantPurchase(product) {
  const cart = useCart()
  const name = useId()
  const [selection, setSelection] = useState(() => initialSelection(product))
  const [message, setMessage] = useState('')

  const variant = findVariant(product, selection)
  const missing = missingGroups(product, selection)
  const canAdd = variant?.availableQuantity > 0
  const inCart = variant ? cart.quantityInCart(product.id, variant.id) : 0
  // What can still be added: of the chosen variant, or before one is chosen,
  // the largest available quantity of any variant.
  const ceiling = variant ? lineMax(variant.availableQuantity) - inCart : lineMax(maxVariantStock(product))
  const hint = missing.length > 0
    ? `Choose a ${joinNames(missing.map((option) => option.name.toLowerCase()))}.`
    : canAdd ? '' : variant ? 'This variant is sold out.' : 'This combination is not offered.'

  function select(optionId, valueId) {
    setSelection((current) => ({ ...current, [optionId]: valueId }))
    setMessage('')
  }

  /** Adds `quantity` of the chosen variant. True when added. */
  function add(quantity) {
    // Unreachable through the disabled button; still never adds what cannot be sold.
    if (!canAdd) return false
    if (ceiling <= 0) {
      setMessage(inCart >= ORDER_LINE_QUANTITY_MAX
        ? `You can order up to ${ORDER_LINE_QUANTITY_MAX} of each item.`
        : 'All available stock of this option is already in your cart.')
      return false
    }
    if (!inCart && cartFull(cart.items)) {
      setMessage(`Your cart can hold up to ${ORDER_LINES_MAX} different items.`)
      return false
    }
    cart.add(product, variant, quantity)
    setMessage('')
    return true
  }

  return { name, selection, select, variant, canAdd, hint, message, ceiling, add }
}
