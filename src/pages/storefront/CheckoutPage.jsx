import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client.js'
import { placeOrder } from '../../api/orders.js'
import { useCart } from '../../cart/cart.js'
import Button from '../../components/common/Button.jsx'
import { EmptyState } from '../../components/common/Feedback.jsx'
import { Input, PhoneField, Textarea } from '../../components/common/FormControls.jsx'
import BackButton from '../../components/storefront/BackButton.jsx'
import { CartLine } from '../../components/storefront/CartPanel.jsx'
import OrderSummary, { OrderOverview, OrderTotals } from '../../components/storefront/OrderSummary.jsx'
import SignatureHeading from '../../components/storefront/SignatureHeading.jsx'
import { loadPublicStorefront, publicDeliverySettings, usePublicStorefront } from '../../api/store-content.js'
import {
  CASH_ON_DELIVERY,
  DEFAULT_PHONE_COUNTRY,
  DELIVERY_ZONES,
  checkoutErrors,
  deliveryFeeCents,
  lastConfirmation,
  normalizePhone,
  orderTotals,
  saveConfirmation,
} from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'
import './checkout.css'
import { useScrollReveal } from '../../hooks/useScrollReveal.js'

const EMPTY = { name: '', country: DEFAULT_PHONE_COUNTRY, phone: '', email: '', area: '', zone: '', address: '', building: '', notes: '' }
// Checked fields in form order: after a failed submit the first error takes focus.
const CHECKED = ['name', 'phone', 'email', 'area', 'zone', 'address']
const CHECKOUT_PAUSED = 'Checkout is paused right now. Your cart is saved—please try again later.'
const fieldId = (name) => `checkout-${name}`
const optional = (label) => (
  <>
    {label} <span className="field__optional">(optional)</span>
  </>
)

/*
 * Guest checkout: your details on the left; on the right
 * one column with the order (the live cart, editable with the same lines as
 * the cart drawer), its totals, Cash on Delivery and Place Order. Errors
 * show after the first Place Order and then follow every edit. Nothing
 * reaches the public Order API only after the current Product and delivery
 * quote has been refreshed.
 */
export function CheckoutPage() {
  const revealRef = useScrollReveal(true, { revealOnPop: true })
  const cart = useCart()
  const navigate = useNavigate()
  const [values, setValues] = useState(EMPTY)
  const [errors, setErrors] = useState({})
  const [attempted, setAttempted] = useState(false)
  const [pending, setPending] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const checkoutKey = useRef(crypto.randomUUID())
  const refocusRef = useRef(false)
  const settings = publicDeliverySettings(usePublicStorefront().data)

  // Removing a line removes the button that had focus: move focus to the
  // next line's remove button, or to Shop Now once the cart is empty.
  useEffect(() => {
    if (!refocusRef.current) return
    refocusRef.current = false
    document
      .querySelector(cart.items.length ? '.checkout__panel .cart-line__remove' : '.checkout .empty-state a')
      ?.focus()
  }, [cart.items.length])

  if (cart.items.length === 0) {
    return (
      <div className="checkout">
        <SignatureHeading as="h1" className="signature-heading--page">
          Checkout
        </SignatureHeading>
        <EmptyState
          title="Your cart is empty"
          description="There's nothing to check out yet."
          action={
            <Link className="button button--primary" to="/shop">
              Shop Now
            </Link>
          }
        />
      </div>
    )
  }

  // Free everywhere while the promotion runs; otherwise the chosen zone's fee.
  const totals = orderTotals(cart.items, deliveryFeeCents(settings, values.zone))

  function change(event) {
    const next = { ...values, [event.target.name]: event.target.value }
    setValues(next)
    setSubmitError('')
    if (attempted) setErrors(checkoutErrors(next))
  }

  async function submit(event) {
    event.preventDefault()
    if (pending) return
    const found = checkoutErrors(values)
    if (totals.deliveryFeeCents == null) found.zone = 'Delivery is not available for this zone yet.'
    setErrors(found)
    setAttempted(true)
    const first = CHECKED.find((name) => found[name])
    if (first) {
      document.getElementById(fieldId(first))?.focus()
      return
    }
    const trimmed = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]))
    setPending(true)
    setSubmitError('')
    try {
      const [items, storefront] = await Promise.all([
        cart.refresh(),
        loadPublicStorefront({ force: true }),
      ])
      if (items.some((item) => item.availableQuantity < item.quantity)) {
        setSubmitError('Stock changed for an item in your cart. Review its quantity, then try again.')
        return
      }
      if (publicDeliverySettings(storefront).checkoutPaused) {
        setSubmitError(CHECKOUT_PAUSED)
        return
      }
      const currentTotals = orderTotals(items, deliveryFeeCents(publicDeliverySettings(storefront), trimmed.zone))
      if (currentTotals.deliveryFeeCents == null) {
        setErrors((current) => ({ ...current, zone: 'Delivery is not available for this zone yet.' }))
        return
      }
      const order = await placeOrder({
        checkoutKey: checkoutKey.current,
        // Canonical E.164 for the chosen country; the server validates it again on its own.
        customer: { name: trimmed.name, email: trimmed.email, phone: normalizePhone(trimmed.phone, trimmed.country) },
        delivery: { zone: trimmed.zone, address: trimmed.address, area: trimmed.area, building: trimmed.building, notes: trimmed.notes },
        lines: items.map((item) => ({
          productId: item.productId, variantId: item.variantId, quantity: item.quantity,
          expectedRegularCents: item.price.regularCents, expectedUnitCents: item.unitCents,
        })),
        expected: currentTotals,
      })
      saveConfirmation(order)
      cart.clear()
      navigate('/checkout/confirmation', { replace: true, state: { order } })
    } catch (error) {
      if (error instanceof ApiError && ['stock_changed', 'item_unavailable'].includes(error.code)) {
        await cart.refresh()
        setSubmitError('Stock changed for an item in your cart. Review its quantity, then try again.')
      } else if (error instanceof ApiError && error.code === 'checkout_already_processed') {
        // An earlier attempt went through (its answer was lost) and the form changed since.
        setSubmitError('This Order was already placed. Check your email for its confirmation and tracking ID before ordering again.')
      } else if (error instanceof ApiError && ['checkout_paused', 'checkout_rate_limited', 'order_limit_reached'].includes(error.code)) {
        // Abuse limits and the kill switch (security sweep WP3): the server's own wording; the cart is kept.
        if (error.code === 'checkout_paused') await loadPublicStorefront({ force: true }).catch(() => {})
        setSubmitError(error.message)
      } else if (error instanceof ApiError && ['quote_changed', 'delivery_unavailable'].includes(error.code)) {
        await Promise.allSettled([cart.refresh(), loadPublicStorefront({ force: true })])
        setSubmitError('A price or delivery detail changed. Review your Order total, then try again.')
      }
      else if (error instanceof ApiError && error.fields) {
        const mapped = Object.fromEntries(Object.entries(error.fields)
          .map(([key, message]) => [key.split('.').at(-1), message])
          .filter(([key]) => key in EMPTY))
        const firstField = Object.keys(EMPTY).find((key) => mapped[key])
        if (firstField) {
          setErrors((current) => ({ ...current, ...mapped }))
          requestAnimationFrame(() => document.getElementById(fieldId(firstField))?.focus())
        } else setSubmitError('We couldn’t place your Order. Your cart is safe—please try again.')
      } else setSubmitError('We couldn’t place your Order. Your cart is safe—please try again.')
    } finally {
      setPending(false)
    }
  }

  const field = (name) => ({
    id: fieldId(name),
    name,
    value: values[name],
    onChange: change,
    error: errors[name],
  })

  return (
    <div className="checkout">
      <div className="checkout__top">
        <BackButton />
      </div>
      <div className="checkout__heading">
        <SignatureHeading as="h1" className="signature-heading--page">
          Checkout
        </SignatureHeading>
        <p className="text-muted">All fields are required unless marked optional.</p>
      </div>

      <div ref={revealRef} className="checkout__layout sf-reveal">
        <form className="checkout__form" id="checkout-form" onSubmit={submit} noValidate>
          <fieldset className="checkout-section" aria-labelledby="checkout-details-title">
            <h2 className="type-title" id="checkout-details-title">
              Your details
            </h2>
            <div className="checkout-fields">
              <Input {...field('name')} label="Full name" autoComplete="name" required />
              <PhoneField
                {...field('phone')}
                label="Phone number"
                autoComplete="tel-national"
                country={values.country}
                onCountryChange={change}
                required
              />
              <Input {...field('email')} label="Email" type="email" autoComplete="email" required />
              <Input {...field('area')} label="Area / City" autoComplete="address-level2" required />
              <fieldset className="checkout-zones">
                <legend className="field__label">
                  Delivery zone<span aria-hidden="true"> *</span>
                </legend>
                <div className="checkout-zones__options">
                  {DELIVERY_ZONES.map((zone, index) => {
                    const fee = deliveryFeeCents(settings, zone.id)
                    return (
                      <label className="checkout-zone" key={zone.id}>
                        <input
                          type="radio"
                          id={index === 0 ? fieldId('zone') : undefined}
                          name="zone"
                          value={zone.id}
                          checked={values.zone === zone.id}
                          onChange={change}
                          required
                          aria-invalid={errors.zone ? true : undefined}
                          aria-describedby={errors.zone ? 'checkout-zone-message' : undefined}
                        />
                        <span className="checkout-zone__icon" aria-hidden="true">{index === 0 ? '🏍️' : '🚚'}</span>
                        <span className="checkout-zone__name">{zone.label}</span>
                        <span className="checkout-zone__fee">
                          {fee == null ? 'Fee to be confirmed' : fee === 0 ? 'Free delivery' : formatPrice(fee)}
                        </span>
                      </label>
                    )
                  })}
                </div>
                {errors.zone && (
                  <span className="field__message field__message--error" id="checkout-zone-message">
                    {errors.zone}
                  </span>
                )}
              </fieldset>
              <Input
                {...field('address')}
                label="Delivery address"
                autoComplete="street-address"
                helperText="Street and building name, or a nearby landmark."
                required
              />
              <Input
                {...field('building')}
                label={optional('Building, floor, apartment')}
                autoComplete="address-line2"
              />
              <Textarea {...field('notes')} label={optional('Delivery notes')} rows={3} maxLength={500} />
            </div>
          </fieldset>
        </form>

        <aside className="order-panel checkout__panel" aria-labelledby="checkout-summary-title">
          <h2 className="type-title" id="checkout-summary-title">
            Order summary
          </h2>
          <ul className="cart-lines">
            {cart.items.map((item) => (
              <CartLine
                key={item.id}
                item={item}
                disabled={pending}
                onRemove={() => {
                  refocusRef.current = true
                }}
              />
            ))}
          </ul>
          <OrderTotals
            {...totals}
            zone={values.zone || undefined}
            pending={values.zone ? undefined : 'Choose a delivery zone'}
          />

          {/* The only method for now, so it is stated, not chosen. */}
          <section className="checkout-payment" aria-labelledby="checkout-payment-title">
            <h2 className="type-title" id="checkout-payment-title">
              Payment method
            </h2>
            <p className="checkout-payment__method">{CASH_ON_DELIVERY.label}</p>
            <p className="checkout-payment__note">Pay in cash when your order is delivered.</p>
          </section>

          {submitError && <p className="field__message field__message--error checkout__error" role="alert">{submitError}</p>}
          {!submitError && settings.checkoutPaused && <p className="field__message field__message--error checkout__error" role="status">{CHECKOUT_PAUSED}</p>}
          <Button type="submit" form="checkout-form" className="checkout__place" loading={pending} loadingText="Placing Order…" disabled={settings.checkoutPaused}>
            Place Order
          </Button>
        </aside>
      </div>
    </div>
  )
}

/*
 * The order just placed in this tab, read back from the server response, so it
 * survives the cart being cleared and a refresh. Without one (a new tab or
 * a typed URL) there is nothing to confirm: back to checkout.
 */
export function OrderConfirmationPage() {
  const location = useLocation()
  const [order] = useState(() => location.state?.order ?? lastConfirmation())
  const headingRef = useRef(null)

  // Announce the result: focus moves to the heading.
  useEffect(() => {
    headingRef.current?.focus()
  }, [])

  if (!order) return <Navigate to="/checkout" replace />

  const firstName = order.contact.name.split(/\s+/)[0]

  // Success, the tracking panel, the items, the next actions: one centred
  // column. Contact and address details stay in the saved order, not here.
  return (
    <div className="checkout confirmation order-sheet">
      <header className="confirmation__intro">
        <svg className="success-check" viewBox="0 0 52 52" aria-hidden="true" focusable="false">
          <circle cx="26" cy="26" r="24" />
          <path d="M15 27.5 22.5 35 37.5 19" />
        </svg>
        <p className="confirmation__success">Order placed successfully</p>
        <SignatureHeading as="h1" className="signature-heading--page" ref={headingRef} tabIndex={-1}>
          Thank you, {firstName}
        </SignatureHeading>
        <p className="text-muted">Your Cash on Delivery order has been received and is Pending confirmation.</p>
      </header>

      <OrderOverview order={order} copyable>
        <div>
          <dt>Payment</dt>
          <dd>{CASH_ON_DELIVERY.label}</dd>
        </div>
      </OrderOverview>
      <OrderSummary order={order} />

      <div className="confirmation__actions">
        <Link className="button button--primary" to="/shop">
          Continue Shopping
        </Link>
        {/* Carries the order number in history state, not the URL; the phone
            number is still needed to see the order. */}
        <Link className="button button--secondary" to="/track-order" state={{ reference: order.reference }}>
          Track Order
        </Link>
      </div>
    </div>
  )
}
