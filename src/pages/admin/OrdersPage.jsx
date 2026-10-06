import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Icon } from '../../components/admin/AdminIcons.jsx'
import {
  Card,
  EmptyRow,
  FilterSelect,
  FormDialog,
  PageHeading,
  SearchField,
  StatusBadge,
  TableFooter,
  TableScroll,
  Toolbar,
} from '../../components/admin/AdminUI.jsx'
import { STATUS, formatDateTime, formatWhen, usePaged } from '../../components/admin/admin-helpers.js'
import Button from '../../components/common/Button.jsx'
import { Input } from '../../components/common/FormControls.jsx'
import { ConfirmDialog, Drawer } from '../../components/common/Overlays.jsx'
import OrderSummary from '../../components/storefront/OrderSummary.jsx'
import {
  ORDER_STATUSES,
  PAYMENT_METHODS,
  WHISH,
  formatOrderNumber,
  inPeriod,
  inProgress,
  itemCount,
  moveOrder,
  orderActions,
  orderByNumber,
  paymentLabel,
  recordWhishPayment,
  shortName,
  useOrders,
  whishIdProblem,
} from '../../data/mock-admin.js'
import { formatPhone, zoneLabel } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'

// Status filters: "In progress" (confirmed, not out for delivery yet:
// Overview's "Orders in progress" opens it), then each status in lifecycle
// order.
const byStatus = (status) => ({ label: STATUS[status].label, test: (order) => order.status === status })
const FILTERS = {
  all: { label: 'All orders', test: () => true },
  in_progress: { label: 'In progress', test: inProgress },
  ...Object.fromEntries(ORDER_STATUSES.map((status) => [status, byStatus(status)])),
}

// The Payment filter (?payment=unpaid|cod|whish), by the order's payment label.
const PAYMENTS = { unpaid: 'Unpaid', cod: 'Paid · COD', whish: 'Paid · Whish' }
const PAYMENT_OPTIONS = [
  { value: '', label: 'All payments' },
  ...Object.entries(PAYMENTS).map(([value, label]) => ({ value, label })),
]

const isWhish = (order) => order.paymentMethod === WHISH.id

/**
 * Each action's button (orderActions decides which an order offers): moving
 * it on is the filled one. Cancel order and Delivery failed end the order, so
 * they ask first; Mark as paid via Whish asks for the transfer's Public ID.
 */
const ACTIONS = {
  confirmed: { label: 'Confirm order' },
  out_for_delivery: { label: 'Out for delivery' },
  whish: { label: 'Mark as paid via Whish', secondary: true },
  cancelled: {
    label: 'Cancel order',
    ask: (order) => ({
      title: `Cancel order ${formatOrderNumber(order.number)}?`,
      message: 'It is never charged or counted as paid. This cannot be undone.',
      keep: 'Keep order',
    }),
  },
  delivery_failed: {
    label: 'Delivery failed',
    ask: (order) => ({
      title: `Delivery failed for order ${formatOrderNumber(order.number)}?`,
      message: isWhish(order)
        ? `It was paid via Whish, so its ${formatPrice(order.totalCents)} stays paid and counted in revenue. This cannot be undone.`
        : `The delivery company returns it, so its ${formatPrice(order.totalCents)} COD payment is reversed: no longer paid or counted in revenue. This cannot be undone.`,
      keep: 'Keep out for delivery',
    }),
  },
}

/** What the order needs next, beside its status. */
function nextStep(order) {
  const paid = order.paymentStatus === 'paid'
  switch (order.status) {
    case 'reserved':
      return 'New order: confirm it, or cancel it.'
    case 'confirmed':
      return paid
        ? 'Paid via Whish: send it out for delivery.'
        : 'Send it out for delivery (it is paid by COD then), or mark it as paid via Whish.'
    case 'out_for_delivery':
      return `Paid ${isWhish(order) ? 'via Whish' : 'by COD'}. If the delivery does not succeed, mark Delivery failed.`
    case 'delivery_failed':
      return isWhish(order)
        ? 'Paid via Whish: the payment stays counted in revenue. Nothing more to do.'
        : 'Its COD payment was reversed and is not counted in revenue. Nothing more to do.'
    default:
      return 'Never charged or counted as paid. Nothing more to do.'
  }
}

// When each step happened.
const STEPS = [
  ['confirmedAt', 'Confirmed'],
  ['dispatchedAt', 'Out for delivery'],
  ['failedAt', 'Delivery failed'],
  ['cancelledAt', 'Cancelled'],
]

const NO_WHISH = { open: false, value: '', error: '' }

const PERIODS = [
  { value: 'all', label: 'All dates' },
  { value: '1', label: 'Today' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
]

const compact = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

/** Admin number ("#58", "058"), tracking ID (typed any way), customer name, or any run of the phone's digits. */
function matches(order, query) {
  const text = query.trim().toLowerCase()
  if (!text) return true
  const number = text.match(/^#?0*(\d{1,4})$/)?.[1]
  const digits = text.replace(/\D/g, '').replace(/^0+/, '')
  return (
    (number !== undefined && order.number === Number(number)) ||
    (compact(text).length >= 3 && compact(order.reference).includes(compact(text))) ||
    order.contact.name.toLowerCase().includes(text) ||
    (digits.length >= 3 && order.contact.phone.includes(digits))
  )
}

const orderHref = (order) => `/admin/orders?order=${order.number}`

/**
 * Orders as rows (Overview's recent orders and this page). A click anywhere
 * on a row opens the order; the number is the row's keyboard target, and the
 * links inside keep their own click (no second navigation). On this page
 * they replace the history entry, so opening details never piles it up.
 */
export function OrdersTable({ orders, caption, replace = false, empty }) {
  const navigate = useNavigate()
  return (
    <TableScroll label={caption}>
      <table className="admin-table">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Customer</th>
            <th scope="col" className="is-num">
              Items
            </th>
            <th scope="col" className="is-num">
              Total
            </th>
            <th scope="col">Payment</th>
            <th scope="col">Status</th>
            <th scope="col">Date</th>
            <th scope="col" className="is-action">
              Actions
            </th>
          </tr>
        </thead>
        <tbody>
          {orders.length === 0 ? (
            <EmptyRow colSpan={8}>{empty}</EmptyRow>
          ) : (
            orders.map((order) => {
              const to = orderHref(order)
              const number = formatOrderNumber(order.number)
              return (
                <tr
                  key={order.number}
                  className="is-clickable"
                  onClick={(event) => !event.target.closest('a, button') && navigate(to, { replace })}
                >
                  <th scope="row">
                    <Link className="admin-ref" to={to} replace={replace}>
                      {number}
                    </Link>
                  </th>
                  <td>{shortName(order.contact.name)}</td>
                  <td className="is-num">{itemCount(order)}</td>
                  <td className="is-num">{formatPrice(order.totalCents)}</td>
                  <td className={order.paymentStatus === 'paid' ? undefined : 'text-muted'}>{paymentLabel(order)}</td>
                  <td>
                    <StatusBadge status={order.status} />
                  </td>
                  <td>
                    <time dateTime={order.placedAt}>{formatWhen(order.placedAt)}</time>
                  </td>
                  <td className="is-action">
                    <Link className="admin-row-action" to={to} replace={replace} aria-label={`View order ${number}`}>
                      <Icon name="view" />
                    </Link>
                  </td>
                </tr>
              )
            })
          )}
        </tbody>
      </table>
    </TableScroll>
  )
}

/** The order's status and what it needs next, then its snapshot: steps, customer, delivery; its payment; the items. */
function OrderDetails({ order }) {
  const { contact, delivery } = order
  return (
    <div className="admin-details">
      <p className="admin-details__status" id="order-status" tabIndex={-1}>
        <StatusBadge status={order.status} />
        <span className="text-muted">Placed {formatDateTime(order.placedAt)}</span>
      </p>
      <p className="admin-details__next">{nextStep(order)}</p>
      <dl className="order-facts">
        <div>
          <dt>Tracking ID</dt>
          <dd>{order.reference}</dd>
        </div>
        {STEPS.filter(([key]) => order[key]).map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd>{formatDateTime(order[key])}</dd>
          </div>
        ))}
        <div>
          <dt>Customer</dt>
          <dd>{contact.name}</dd>
        </div>
        <div>
          <dt>Phone</dt>
          <dd>
            <a href={`tel:${contact.phone}`}>{formatPhone(contact.phone)}</a>
          </dd>
        </div>
        <div>
          <dt>Email</dt>
          <dd>
            <a href={`mailto:${contact.email}`}>{contact.email}</a>
          </dd>
        </div>
        <div>
          <dt>Delivery zone</dt>
          <dd>{zoneLabel(delivery.zone)}</dd>
        </div>
        <div>
          <dt>Delivery area</dt>
          <dd>{delivery.area}</dd>
        </div>
        <div>
          <dt>Address</dt>
          <dd>{[delivery.address, delivery.building].filter(Boolean).join(', ')}</dd>
        </div>
        {delivery.notes && (
          <div>
            <dt>Delivery notes</dt>
            <dd>{delivery.notes}</dd>
          </div>
        )}
      </dl>
      {/* Admin only: shoppers never see payment state, method or the Whish Public ID. */}
      <section className="order-panel" aria-labelledby="order-payment-title">
        <h2 className="type-title" id="order-payment-title">
          Payment
        </h2>
        <dl className="order-facts">
          <div>
            <dt>Status</dt>
            <dd>{order.paymentStatus === 'paid' ? 'Paid' : 'Unpaid'}</dd>
          </div>
          {order.paidAt && (
            <div>
              <dt>Method</dt>
              <dd>{PAYMENT_METHODS[order.paymentMethod]}</dd>
            </div>
          )}
          {order.whishPublicId && (
            <div>
              <dt>Public ID</dt>
              <dd>{order.whishPublicId}</dd>
            </div>
          )}
          {order.paidAt && (
            <div>
              <dt>Paid</dt>
              <dd>{formatDateTime(order.paidAt)}</dd>
            </div>
          )}
          {order.reversedAt && (
            <div>
              <dt>Reversed</dt>
              <dd>{formatDateTime(order.reversedAt)}, after the failed delivery</dd>
            </div>
          )}
        </dl>
      </section>
      <OrderSummary order={order} />
    </div>
  )
}

function OrdersPage() {
  const orders = useOrders()
  const [params, setParams] = useSearchParams()
  // Overview's cards arrive with ?status= and ?period=.
  const [status, setStatus] = useState(() => (FILTERS[params.get('status')] ? params.get('status') : 'all'))
  const [period, setPeriod] = useState(() =>
    PERIODS.some((option) => option.value === params.get('period')) ? params.get('period') : 'all',
  )
  const [payment, setPayment] = useState(() => (PAYMENTS[params.get('payment')] ? params.get('payment') : ''))
  const [query, setQuery] = useState('')

  const results = orders.filter(
    (order) =>
      FILTERS[status].test(order) &&
      (period === 'all' || inPeriod(order.placedAt, Number(period))) &&
      (!payment || paymentLabel(order) === PAYMENTS[payment]) &&
      matches(order, query),
  )
  const paged = usePaged(results, `${status}|${period}|${payment}|${query}`)

  // The drawer follows ?order=; it keeps showing the last order while it slides closed.
  const selected = orderByNumber(orders, params.get('order'))
  const [shown, setShown] = useState(selected)
  if (selected && selected !== shown) setShown(selected)
  // The move waiting on its confirm dialog (kept while the dialog closes).
  const [asking, setAsking] = useState({ open: false, status: null })
  const ask = asking.status && shown && ACTIONS[asking.status].ask(shown)
  // Mark as paid via Whish: its dialog, the Public ID typed and why it can't be used yet.
  const [whish, setWhish] = useState(NO_WHISH)

  /** The shown order's new status takes the focus (the button pressed is gone). */
  const focusStatus = () => requestAnimationFrame(() => document.getElementById('order-status')?.focus())

  function move(to) {
    moveOrder(shown.number, to)
    setAsking((current) => ({ ...current, open: false }))
    focusStatus()
  }

  function act(to) {
    if (to === 'whish') setWhish({ ...NO_WHISH, open: true })
    else if (ACTIONS[to].ask) setAsking({ open: true, status: to })
    else move(to)
  }

  /** Confirm payment: a Public ID is required and used once; the order stays Confirmed, now paid via Whish. */
  function recordWhish(event) {
    event.preventDefault()
    const error = whishIdProblem(orders, whish.value)
    if (error) {
      setWhish({ ...whish, error })
      document.getElementById('whish-public-id').focus()
      return
    }
    recordWhishPayment(shown.number, whish.value)
    setWhish({ ...whish, open: false })
    focusStatus()
  }

  function closeDetails() {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete('order')
        return next
      },
      { replace: true },
    )
  }

  const filtered = status !== 'all' || period !== 'all' || payment || query
  function clearFilters() {
    setStatus('all')
    setPeriod('all')
    setPayment('')
    setQuery('')
    // The button leaves with the filters: the search box takes the focus.
    document.querySelector('.admin-toolbar input')?.focus()
  }

  return (
    <div className="admin-page">
      <PageHeading
        title="Orders"
        description="Every order placed at checkout: paid by COD as it goes out for delivery, or via Whish once you record the transfer."
      />

      <Card>
        <div className="admin-tabs" role="group" aria-label="Filter by status">
          {Object.entries(FILTERS).map(([id, filter]) => (
            <button key={id} className="admin-tab" type="button" aria-pressed={status === id} onClick={() => setStatus(id)}>
              {filter.label}
              <span className="admin-tab__count">{orders.filter(filter.test).length}</span>
            </button>
          ))}
        </div>

        <Toolbar>
          <SearchField
            label="Search orders"
            placeholder="Search by order number, tracking ID, customer or phone"
            value={query}
            onChange={setQuery}
          />
          <FilterSelect label="Date" value={period} onChange={setPeriod} options={PERIODS} />
          <FilterSelect label="Payment" value={payment} onChange={setPayment} options={PAYMENT_OPTIONS} />
          {filtered && (
            <button className="admin-clear" type="button" onClick={clearFilters}>
              Clear all filters
            </button>
          )}
        </Toolbar>

        <OrdersTable
          orders={paged.rows}
          caption="Orders"
          replace
          empty={
            <>
              <p>No orders match these filters.</p>
              <Button variant="secondary" onClick={clearFilters}>
                Clear all filters
              </Button>
            </>
          }
        />
        <TableFooter paged={paged} noun="orders" />
      </Card>

      <Drawer
        className="sf-drawer admin-drawer--wide"
        closeOnBackdrop
        open={Boolean(selected)}
        onClose={closeDetails}
        title={shown ? `Order ${formatOrderNumber(shown.number)}` : 'Order'}
        actions={
          shown &&
          orderActions(shown).length > 0 && (
            // The move forward last: rightmost, and first when the footer stacks on phones.
            <>
              {orderActions(shown)
                .toReversed()
                .map((to) => (
                  <Button key={to} variant={ACTIONS[to].ask || ACTIONS[to].secondary ? 'secondary' : 'primary'} onClick={() => act(to)}>
                    {ACTIONS[to].label}
                  </Button>
                ))}
            </>
          )
        }
      >
        {shown && <OrderDetails order={shown} />}
      </Drawer>

      <ConfirmDialog
        open={asking.open}
        onCancel={() => setAsking((current) => ({ ...current, open: false }))}
        onConfirm={() => move(asking.status)}
        title={ask?.title ?? ''}
        message={ask?.message ?? ''}
        cancelLabel={ask?.keep}
        confirmLabel={asking.status ? ACTIONS[asking.status].label : ''}
        danger
      />

      <FormDialog
        open={whish.open}
        onClose={() => setWhish({ ...whish, open: false })}
        title="Mark as paid via Whish"
        formId="whish-form"
        submitLabel="Confirm payment"
        firstField="whish-public-id"
      >
        <form id="whish-form" className="admin-fields" onSubmit={recordWhish} noValidate>
          {shown && (
            <p className="admin-hint">
              Order {formatOrderNumber(shown.number)} · {formatPrice(shown.totalCents)}. It stays Confirmed and counts in
              revenue from now.
            </p>
          )}
          <Input
            id="whish-public-id"
            label="Whish Public ID"
            required
            value={whish.value}
            maxLength={64}
            autoComplete="off"
            spellCheck={false}
            error={whish.error}
            helperText="The internal reference of the Whish transfer. Only Admin sees it."
            onChange={(event) => setWhish({ ...whish, value: event.target.value, error: '' })}
          />
        </form>
      </FormDialog>
    </div>
  )
}

export default OrdersPage
