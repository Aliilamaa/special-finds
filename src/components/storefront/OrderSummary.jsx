import { useState } from 'react'
import { CASH_ON_DELIVERY, CUSTOMER_STATUS, formatOrderDate, zoneLabel } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'
import Badge from '../common/Badge.jsx'
import Button from '../common/Button.jsx'
import Price from './Price.jsx'
import './order-summary.css'

/* Delivery as the order states it: unknown (null) is "To be confirmed",
   0 is "Free", anything else the amount. Never a made-up number. */
const deliveryLabel = (cents) => (cents == null ? 'To be confirmed' : cents === 0 ? 'Free' : formatPrice(cents))

/**
 * Order totals. An unknown delivery fee reads "To be confirmed" (or
 * `pending`, while checkout waits for a zone) and the total stays "subtotal
 * + delivery", never a made-up sum; a fee of 0 (free delivery) reads "Free",
 * and a real fee turns both into amounts. `zone` names where it is delivered.
 */
export function OrderTotals({ subtotalCents, deliveryFeeCents, totalCents, zone, pending }) {
  return (
    <dl className="order-totals">
      <div>
        <dt>Merchandise subtotal</dt>
        <dd>{formatPrice(subtotalCents)}</dd>
      </div>
      <div>
        <dt>
          Delivery{zone && ` (${zoneLabel(zone)})`}
        </dt>
        <dd>{deliveryFeeCents == null && pending ? pending : deliveryLabel(deliveryFeeCents)}</dd>
      </div>
      <div className="order-totals__total">
        <dt>Total</dt>
        <dd>
          {totalCents == null ? `${formatPrice(subtotalCents)} + delivery` : formatPrice(totalCents)}
        </dd>
      </div>
    </dl>
  )
}

/**
 * A placed order's tracking ID and key facts, from its saved snapshot (the
 * confirmation and Track Order): status, placed, delivery and payment, then
 * any rows the caller adds as children. `copyable` adds Copy tracking ID;
 * `headingRef` lets the caller move focus to the heading.
 */
export function OrderOverview({ order, copyable = false, headingRef, children }) {
  const [copyStatus, setCopyStatus] = useState('')

  async function copyReference() {
    try {
      await navigator.clipboard.writeText(order.reference)
      setCopyStatus('Tracking ID copied.')
    } catch {
      setCopyStatus('Couldn’t copy. Select the tracking ID to copy it.')
    }
  }

  return (
    <section className="order-panel" aria-labelledby="order-reference-title">
      <div className="order-reference">
        <div className="order-reference__row">
          <h2 id="order-reference-title" ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
            <span className="order-reference__label">Tracking ID</span>{' '}
            <span className="order-reference__number">{order.reference}</span>
          </h2>
          {copyable && (
            <Button className="button--compact order-reference__copy" onClick={copyReference}>
              Copy tracking ID
            </Button>
          )}
        </div>
        {/* Always rendered, so the result is announced when it appears. */}
        {copyable && (
          <p className="order-reference__status" role="status">
            {copyStatus}
          </p>
        )}
      </div>

      <dl className="order-facts">
        <div>
          <dt>Order status</dt>
          <dd>
            <Badge tone="brand">{CUSTOMER_STATUS[order.status]}</Badge>
          </dd>
        </div>
        <div>
          <dt>Placed</dt>
          <dd>
            <time dateTime={order.placedAt}>{formatOrderDate(order.placedAt)}</time>
          </dd>
        </div>
        {order.delivery.zone && (
          <div>
            <dt>Delivery zone</dt>
            <dd>{zoneLabel(order.delivery.zone)}</dd>
          </div>
        )}
        <div>
          <dt>Delivery</dt>
          <dd>{deliveryLabel(order.deliveryFeeCents)}</dd>
        </div>
        <div>
          <dt>Payment</dt>
          <dd>{CASH_ON_DELIVERY.label}</dd>
        </div>
        {children}
      </dl>
    </section>
  )
}

/**
 * A placed order's items, read-only, from its saved snapshot (the
 * confirmation and Track Order): thumbnail, name, options, quantity and
 * unit price, line total; then the totals. Checkout edits the live cart
 * with CartLine instead.
 */
function OrderSummary({ order }) {
  return (
    <section className="order-panel" aria-labelledby="order-items-title">
      <h2 className="type-title" id="order-items-title">
        Items
      </h2>
      <ul className="order-lines">
        {order.lines.map((line) => (
          <li className="order-line" key={line.id}>
            <div className="order-line__media">
              {line.image && <img src={line.image.src} alt={line.image.alt} loading="lazy" />}
            </div>
            <div className="order-line__body">
              <p className="order-line__name">{line.name}</p>
              {line.options.length > 0 && (
                <p className="order-line__options">
                  {line.options.map((option) => `${option.name}: ${option.value}`).join(', ')}
                </p>
              )}
              <div className="order-line__meta">
                <span>Qty {line.quantity}</span>
                <span aria-hidden="true">·</span>
                <Price
                  item={{ priceCents: line.priceCents, salePriceCents: line.unitCents }}
                  className="order-line__unit"
                />
              </div>
            </div>
            <p className="order-line__total">
              <span className="visually-hidden">Line total: </span>
              {formatPrice(line.lineCents)}
            </p>
          </li>
        ))}
      </ul>

      <OrderTotals
        subtotalCents={order.subtotalCents}
        deliveryFeeCents={order.deliveryFeeCents}
        totalCents={order.totalCents}
        zone={order.delivery.zone}
      />
    </section>
  )
}

export default OrderSummary
