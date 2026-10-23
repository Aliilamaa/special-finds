import { useEffect, useId, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { usePublicProducts } from '../../api/products.js'
import { lineMax, useCart } from '../../cart/cart.js'
import { STOREFRONT_COPY } from '../../data/mock-store.js'
import { kdRecommendations } from '../../utils/catalog.js'
import { formatPrice } from '../../utils/money.js'
import Price from './Price.jsx'
import QuantityStepper, { StepIcon } from './QuantityStepper.jsx'
import SafeImage from './SafeImage.jsx'
import './cart.css'

/** "Luna Shoulder Bag, Rose" / "Strappy Heels, Rose, 38": names a line for AT. */
function describe(item) {
  return [item.name, ...item.options.map((option) => option.value)].join(', ')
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
 * caps at the variant's latest known available quantity). The trash icon
 * removes the line; `onRemove` lets the list move focus once the line, and
 * the button, are gone.
 */
export function CartLine({ item, onRemove, disabled = false }) {
  const cart = useCart()

  return (
    <li className="cart-line">
      <div className="cart-line__media">
        {item.image && <SafeImage src={item.image.src} alt="" loading="lazy" />}
      </div>
      <div className="cart-line__body">
        <div className="cart-line__head">
          <p className="cart-line__name">
            <Link to={`/product/${item.slug}`}>{item.name}</Link>
          </p>
          <button
            className="cart-line__remove"
            type="button"
            aria-disabled={disabled || undefined}
            onClick={() => {
              if (disabled) return
              onRemove?.()
              cart.remove(item)
            }}
          >
            <TrashIcon />
            <span className="visually-hidden">Remove {describe(item)}</span>
          </button>
        </div>
        <ul className="cart-line__options">
          {item.options.map((option) => (
            <li key={option.name}>
              {option.name}: {option.value}
            </li>
          ))}
        </ul>
        <Price price={item.price} className="cart-line__price" />
        <div className="cart-line__controls">
          <QuantityStepper
            value={item.quantity}
            max={lineMax(item.availableQuantity)}
            onChange={(quantity) => cart.setQuantity(item, quantity)}
            label={`Quantity, ${describe(item)}`}
            disabled={disabled}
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
 * Recommendations, in kd's order, that are not already in the cart, from the
 * same public product list as Home's. The row and its + both open the
 * product page, where options are chosen; the + is named for that, not
 * "Add", because it does not add anything by itself. The section always
 * shows; with nothing to recommend it says so quietly, never with stand-ins.
 */
function CartRecommendations() {
  const cart = useCart()
  const titleId = useId()
  const { data, status } = usePublicProducts()
  const { cartKdTitle } = STOREFRONT_COPY
  const inCart = new Set(cart.items.map((item) => item.productId))
  const picks = kdRecommendations(data?.products ?? [], inCart).slice(0, 3)
  const known = Boolean(data) || status === 'error'

  return (
    <section className="cart-recs" aria-labelledby={titleId} aria-busy={!known || undefined}>
      <h3 className="cart-recs__title" id={titleId}>
        {cartKdTitle}
      </h3>
      {picks.length === 0 ? (
        known && <p className="text-muted">No recommendations right now.</p>
      ) : (
        <ul className="cart-recs__list">
          {picks.map((product) => {
            const image = product.primaryImage
            const to = `/product/${product.slug}`
            return (
              <li className="cart-rec" key={product.id}>
                <div className="cart-rec__media">
                  {image && <SafeImage src={image.url} alt={image.alt || product.name} loading="lazy" />}
                </div>
                <div className="cart-rec__body">
                  <p className="cart-rec__name">
                    <Link to={to}>{product.name}</Link>
                  </p>
                  <Price price={product.price} from={product.price.from} className="cart-rec__price" />
                </div>
                <Link className="cart-rec__add" to={to}>
                  <StepIcon plus />
                  <span className="visually-hidden">Choose options for {product.name}</span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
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
