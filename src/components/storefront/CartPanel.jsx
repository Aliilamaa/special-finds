import { useEffect, useId, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useCart } from '../../cart/cart.js'
import { STOREFRONT_COPY, useStorefrontCatalog } from '../../data/mock-store.js'
import { kdRecommendations } from '../../utils/catalog.js'
import { formatPrice } from '../../utils/money.js'
import Price from './Price.jsx'
import QuantityStepper, { StepIcon } from './QuantityStepper.jsx'
import SignatureHeading from './SignatureHeading.jsx'
import './cart.css'

/** "Luna Shoulder Bag, Rose" / "Strappy Heels, Rose, 38": names a line for AT. */
function describe(item) {
  return [
    item.product.name,
    ...item.product.optionGroups.map((group) => item.variant.options[group.id]),
  ].join(', ')
}

/** Drawn in the storefront icon style (24px grid, 1.6 stroke, round ends). */
function TrashIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 7h16M9.5 7V5.5a1 1 0 011-1h3a1 1 0 011 1V7M6.5 7l.8 11.6a1.5 1.5 0 001.5 1.4h6.4a1.5 1.5 0 001.5-1.4L17.5 7M10.25 11v5.5M13.75 11v5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Drawer title: "Your cart" and, when there is something in it, "3 items". */
export function CartTitle() {
  const { count } = useCart()
  return (
    <>
      Your cart
      {count > 0 && (
        <>
          <span className="visually-hidden">,</span>{' '}
          <span className="cart-title__count">{count === 1 ? '1 item' : `${count} items`}</span>
        </>
      )}
    </>
  )
}

/**
 * One editable cart line, shared by the cart drawer and the checkout
 * summary so both change the same cart with the same rules (the stepper
 * caps at the variant's stock). The trash icon removes the line; `onRemove`
 * lets the list move focus once the line, and the button, are gone.
 */
export function CartLine({ item, onRemove }) {
  const cart = useCart()
  const image = item.product.images?.[0]

  return (
    <li className="cart-line">
      <div className="cart-line__media">
        {image && <img src={image.src} alt="" loading="lazy" />}
      </div>
      <div className="cart-line__body">
        <div className="cart-line__head">
          <p className="cart-line__name">
            <Link to={`/product/${item.product.slug}`}>{item.product.name}</Link>
          </p>
          <button
            className="cart-line__remove"
            type="button"
            onClick={() => {
              onRemove?.()
              cart.remove(item)
            }}
          >
            <TrashIcon />
            <span className="visually-hidden">Remove {describe(item)}</span>
          </button>
        </div>
        <ul className="cart-line__options">
          {item.product.optionGroups.map((group) => (
            <li key={group.id}>
              {group.name}: {item.variant.options[group.id]}
            </li>
          ))}
        </ul>
        <Price item={item.variant} className="cart-line__price" />
        <div className="cart-line__controls">
          <QuantityStepper
            value={item.quantity}
            max={item.variant.stock}
            onChange={(quantity) => cart.setQuantity(item, quantity)}
            label={`Quantity, ${describe(item)}`}
          />
          <p className="cart-line__total">
            <span className="visually-hidden">Line total: </span>
            {formatPrice(item.lineCents)}
          </p>
        </div>
      </div>
    </li>
  )
}

/*
 * kd's picks the shopper does not have yet: the first three in-stock KD
 * Recommendations, in kd's order, that are not already in the cart. The row
 * and its + both open the product page, where options are chosen; the + is
 * named for that, not "Add", because it does not add anything by itself.
 */
function CartRecommendations() {
  const cart = useCart()
  const titleId = useId()
  const { products } = useStorefrontCatalog()
  const { cartKdTitle } = STOREFRONT_COPY
  const inCart = new Set(cart.items.map((item) => item.product.id))
  const picks = kdRecommendations(products, inCart).slice(0, 3)

  if (picks.length === 0) return null

  return (
    <section className="cart-recs" aria-labelledby={titleId}>
      <SignatureHeading as="h3" kd className="cart-recs__title" id={titleId}>
        {cartKdTitle}
      </SignatureHeading>
      <ul className="cart-recs__list">
        {picks.map((product) => {
          const image = product.images?.[0]
          const to = `/product/${product.slug}`
          return (
            <li className="cart-rec" key={product.id}>
              <div className="cart-rec__media">
                {image && <img src={image.src} alt={image.alt ?? ''} loading="lazy" />}
              </div>
              <div className="cart-rec__body">
                <p className="cart-rec__name">
                  <Link to={to}>{product.name}</Link>
                </p>
                <Price item={product} from={product.hasPriceRange} className="cart-rec__price" />
              </div>
              <Link className="cart-rec__add" to={to}>
                <StepIcon plus />
                <span className="visually-hidden">Choose options for {product.name}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/**
 * Drawer body: the lines (or the empty message), kd's recommendations, then
 * one way back to shopping: "Add more items", or "Shop Now" when the cart is
 * empty. On the Shop itself it just closes the cart, so the shopper's
 * filters stay put; anywhere else it opens the Shop (navigating closes it).
 */
export function CartContents() {
  const cart = useCart()
  const { pathname } = useLocation()
  const containerRef = useRef(null)
  const refocusRef = useRef(false)
  const empty = cart.items.length === 0

  // Removing a line removes the button that had focus; hand focus to the
  // next control in the cart (or the shop action once it is empty) instead
  // of letting it fall back to <body>.
  useEffect(() => {
    if (!refocusRef.current) return
    refocusRef.current = false
    const container = containerRef.current
    const next = container?.querySelector(empty ? '.cart-more' : 'a[href], button:not([disabled])')
    next?.focus()
  }, [cart.items.length, empty])

  // The drawer opening with the line in it is the visual confirmation; focus
  // lands on its Close button, so screen readers get it in words.
  const added = cart.items.find((item) => item.id === cart.lastAddedId)

  return (
    <div ref={containerRef}>
      <p className="visually-hidden" role="status">
        {added ? `Added to your cart: ${describe(added)}` : ''}
      </p>
      {empty ? (
        <p className="cart-empty">Your cart is empty.</p>
      ) : (
        <ul className="cart-lines">
          {cart.items.map((item) => (
            <CartLine
              key={item.id}
              item={item}
              onRemove={() => {
                refocusRef.current = true
              }}
            />
          ))}
        </ul>
      )}
      <CartRecommendations />
      <Link
        className={`button ${empty ? 'button--primary' : 'button--secondary'} cart-more`}
        to="/shop"
        onClick={(event) => {
          if (pathname !== '/shop') return
          event.preventDefault()
          cart.close()
        }}
      >
        {empty ? 'Shop Now' : 'Add more items'}
      </Link>
    </div>
  )
}

/**
 * Drawer footer: merchandise subtotal and Checkout. No delivery line: the
 * fee comes from Store Details, and checkout shows its state honestly.
 * Following the link closes the drawer (CartProvider closes on navigation).
 */
export function CartFooter() {
  const cart = useCart()

  return (
    <div className="cart-footer">
      <p className="cart-footer__subtotal">
        <span>Subtotal</span>
        <span>{formatPrice(cart.subtotalCents)}</span>
      </p>
      <Link className="button button--primary cart-footer__checkout" to="/checkout">
        Checkout
      </Link>
    </div>
  )
}
