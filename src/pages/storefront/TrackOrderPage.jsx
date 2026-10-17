import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { ApiError } from '../../api/client.js'
import { trackOrder } from '../../api/orders.js'
import Button from '../../components/common/Button.jsx'
import { Input, PhoneField } from '../../components/common/FormControls.jsx'
import OrderSummary, { OrderOverview } from '../../components/storefront/OrderSummary.jsx'
import SignatureHeading from '../../components/storefront/SignatureHeading.jsx'
import { DEFAULT_PHONE_COUNTRY, normalizeOrderReference, normalizePhone, trackingErrors } from '../../orders/orders.js'
import './track-order.css'

const NOT_FOUND = 'We couldn’t find an order matching that tracking ID and phone number. Check both, then try again.'
// Only a 404 means "no such Order": a throttle or an outage must never tell a customer their Order is missing.
function trackingNotice(error) {
  if (error instanceof ApiError && error.status === 404) return NOT_FOUND
  if (error instanceof ApiError && error.status === 429) return 'Too many tracking requests. Please wait a few minutes, then try again.'
  return 'Order tracking isn’t available right now. Please try again in a moment.'
}

const EMPTY = { reference: '', country: DEFAULT_PHONE_COUNTRY, phone: '' }
const CHECKED = ['reference', 'phone']
const fieldId = (name) => `track-${name}`

/*
 * Public Track Order. A tracking ID AND the phone used at checkout are sent
 * to the privacy-neutral lookup endpoint. Lookup values stay in component
 * state, never in the URL.
 */
function TrackOrderPage() {
  const location = useLocation()
  // The confirmation page may hand over the order number in history state.
  const [values, setValues] = useState(() => ({ ...EMPTY, reference: location.state?.reference ?? '' }))
  const [errors, setErrors] = useState({})
  const [attempted, setAttempted] = useState(false)
  const [notice, setNotice] = useState('')
  const [order, setOrder] = useState(null)
  const [pending, setPending] = useState(false)
  const resultRef = useRef(null)
  const refocusFormRef = useRef(false)

  // A found order is announced by moving focus to its heading; "Track
  // another order" brings focus back to the first field.
  useEffect(() => {
    if (order) resultRef.current?.focus()
    else if (refocusFormRef.current) {
      refocusFormRef.current = false
      document.getElementById(fieldId('reference'))?.focus()
    }
  }, [order])

  function change(event) {
    const next = { ...values, [event.target.name]: event.target.value }
    setValues(next)
    setNotice('')
    if (attempted) setErrors(trackingErrors(next))
  }

  async function submit(event) {
    event.preventDefault()
    if (pending) return
    const found = trackingErrors(values)
    setErrors(found)
    setAttempted(true)
    const first = CHECKED.find((name) => found[name])
    if (first) {
      setNotice('')
      document.getElementById(fieldId(first))?.focus()
      return
    }
    setPending(true)
    try {
      // Sent as validated: "sf 7kq2mx" or "7KQ2MX" becomes SF-7KQ2MX (the server takes the canonical form).
      // The same canonical E.164 the Order was stored with at checkout.
      const match = await trackOrder({ trackingId: normalizeOrderReference(values.reference), phone: normalizePhone(values.phone, values.country) })
      setOrder(match)
      setNotice('')
    } catch (error) {
      setOrder(null)
      setNotice(trackingNotice(error))
    } finally {
      setPending(false)
    }
  }

  function trackAnother() {
    refocusFormRef.current = true
    setOrder(null)
    setValues(EMPTY)
    setErrors({})
    setAttempted(false)
  }

  const field = (name) => ({
    id: fieldId(name),
    name,
    value: values[name],
    onChange: change,
    error: errors[name],
  })

  return (
    <div className="track">
      <div className="track__heading">
        <SignatureHeading as="h1" className="signature-heading--page">
          Track Order
        </SignatureHeading>
        <p className="text-muted">
          {order
            ? 'Special Finds will review and confirm your order.'
            : 'Enter your tracking ID and phone number to see your order status.'}
        </p>
      </div>

      {order ? (
        <TrackResult order={order} headingRef={resultRef} onTrackAnother={trackAnother} />
      ) : (
        <form className="order-panel track__form" onSubmit={submit} noValidate>
          <Input
            {...field('reference')}
            label="Tracking ID"
            helperText="The order number on your confirmation, like SF-7KQ2MX."
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
          />
          <PhoneField
            {...field('phone')}
            label="Phone number"
            autoComplete="tel-national"
            helperText="The number you gave at checkout."
            country={values.country}
            onCountryChange={change}
            required
          />
          {notice && (
            <p className="track__notice" role="alert">
              {notice}
            </p>
          )}
          <Button type="submit" className="track__submit" loading={pending} loadingText="Finding Order…">
            Track Order
          </Button>
        </form>
      )}
    </div>
  )
}

/* A found order on the confirmation's order presentation: the tracking
   panel (with only the approved context: first name, area, masked phone),
   the items, then Track another order. No email, full phone, street address
   or notes on a public page. */
function TrackResult({ order, headingRef, onTrackAnother }) {
  const firstName = order.contact.firstName
  const phoneEnd = order.contact.phoneEnding

  return (
    <div className="track-result order-sheet">
      <OrderOverview order={order} headingRef={headingRef}>
        <div>
          <dt>Name</dt>
          <dd>{firstName}</dd>
        </div>
        <div>
          <dt>Delivery area</dt>
          <dd>{order.delivery.area}</dd>
        </div>
        <div>
          <dt>Phone</dt>
          <dd>
            <span aria-hidden="true">•• ••• {phoneEnd}</span>
            <span className="visually-hidden">ending in {phoneEnd}</span>
          </dd>
        </div>
      </OrderOverview>
      <OrderSummary order={order} />
      <div className="track-result__actions">
        <Button variant="secondary" onClick={onTrackAnother}>
          Track another order
        </Button>
      </div>
    </div>
  )
}

export default TrackOrderPage
