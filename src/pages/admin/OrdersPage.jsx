import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { Icon } from '../../components/admin/AdminIcons.jsx'
import {
  Card,
  EmptyRow,
  FilterSelect,
  PageHeading,
  SearchField,
  StatusBadge,
  TableFooter,
  TableScroll,
  Toolbar,
} from '../../components/admin/AdminUI.jsx'
import { STATUS, formatDateTime, formatWhen, usePaged } from '../../components/admin/admin-helpers.js'
import Button from '../../components/common/Button.jsx'
import { Drawer } from '../../components/common/Overlays.jsx'
import OrderSummary from '../../components/storefront/OrderSummary.jsx'
import {
  MOCK_ORDERS,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  formatOrderNumber,
  inPeriod,
  inProgress,
  itemCount,
  orderByNumber,
  shortName,
} from '../../data/mock-admin.js'
import { formatPhone, zoneLabel } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'

// Status filters in lifecycle order. "In progress" (confirmed or out for
// delivery) follows Pending confirmation: Overview's "Orders in progress"
// opens it.
const byStatus = (status) => ({ label: STATUS[status].label, test: (order) => order.status === status })
const FILTERS = {
  all: { label: 'All orders', test: () => true },
  reserved: byStatus('reserved'),
  in_progress: { label: 'In progress', test: inProgress },
  ...Object.fromEntries(ORDER_STATUSES.filter((status) => status !== 'reserved').map((status) => [status, byStatus(status)])),
}
const COUNTS = Object.fromEntries(
  Object.entries(FILTERS).map(([id, filter]) => [id, MOCK_ORDERS.filter(filter.test).length]),
)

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
                  <td>
                    <abbr title={PAYMENT_METHODS[order.paymentMethod]}>COD</abbr>
                  </td>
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

/** Read-only details from the order's snapshot (status changes come with order processing). */
function OrderDetails({ order }) {
  const { contact, delivery } = order
  return (
    <div className="admin-details">
      <p className="admin-details__status">
        <StatusBadge status={order.status} />
        <span className="text-muted">Placed {formatDateTime(order.placedAt)}</span>
      </p>
      <dl className="order-facts">
        <div>
          <dt>Tracking ID</dt>
          <dd>{order.reference}</dd>
        </div>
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
        <div>
          <dt>Payment</dt>
          <dd>
            {PAYMENT_METHODS[order.paymentMethod]}
            {order.paidAt ? `, collected ${formatWhen(order.paidAt)}` : ''}
          </dd>
        </div>
      </dl>
      <OrderSummary order={order} />
      <p className="admin-details__note">Confirming, dispatching and recording payment arrive with order processing.</p>
    </div>
  )
}

function OrdersPage() {
  const [params, setParams] = useSearchParams()
  // Overview's cards arrive with ?status= and ?period=.
  const [status, setStatus] = useState(() => (FILTERS[params.get('status')] ? params.get('status') : 'all'))
  const [period, setPeriod] = useState(() =>
    PERIODS.some((option) => option.value === params.get('period')) ? params.get('period') : 'all',
  )
  const [query, setQuery] = useState('')

  const results = MOCK_ORDERS.filter(
    (order) =>
      FILTERS[status].test(order) &&
      (period === 'all' || inPeriod(order.placedAt, Number(period))) &&
      matches(order, query),
  )
  const paged = usePaged(results, `${status}|${period}|${query}`)

  // The drawer follows ?order=; it keeps showing the last order while it slides closed.
  const selected = orderByNumber(params.get('order'))
  const [shown, setShown] = useState(selected)
  if (selected && selected !== shown) setShown(selected)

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

  function clearFilters() {
    setStatus('all')
    setPeriod('all')
    setQuery('')
  }

  return (
    <div className="admin-page">
      <PageHeading title="Orders" description="Every order placed at checkout. Cash on Delivery only." />

      <Card>
        <div className="admin-tabs" role="group" aria-label="Filter by status">
          {Object.entries(FILTERS).map(([id, filter]) => (
            <button key={id} className="admin-tab" type="button" aria-pressed={status === id} onClick={() => setStatus(id)}>
              {filter.label}
              <span className="admin-tab__count">{COUNTS[id]}</span>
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
        </Toolbar>

        <OrdersTable
          orders={paged.rows}
          caption="Orders"
          replace
          empty={
            <>
              <p>No orders match these filters.</p>
              <Button variant="secondary" onClick={clearFilters}>
                Clear filters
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
      >
        {shown && <OrderDetails order={shown} />}
      </Drawer>
    </div>
  )
}

export default OrdersPage
