import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  BarChart,
  Card,
  EmptyRow,
  FilterSelect,
  Money,
  PageHeading,
  Ring,
  SearchField,
  StatCard,
  StatusBadge,
  TableFooter,
  TableScroll,
  Thumb,
  Toolbar,
  Trend,
} from '../../components/admin/AdminUI.jsx'
import { STATUS, formatWhen, usePaged } from '../../components/admin/admin-helpers.js'
import {
  PAYMENT_METHODS,
  WHISH,
  formatOrderNumber,
  inPeriod,
  isPaid,
  paidIn,
  revenueCents,
  revenueSeries,
  reversedIn,
  topProducts,
  totalOf,
  transactionsOf,
  useOrders,
} from '../../data/mock-admin.js'
import { publicDeliverySettings, usePublicStorefront } from '../../api/store-content.js'
import { DELIVERY_ZONES, deliveryFeeCents } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'

// Finance (Phase 3): figures read from the session's orders (mock-admin.js),
// from each order's payment. Revenue is every paid order, from when it was
// paid: COD as it goes out for delivery (reversed, out of revenue, if that
// delivery fails), Whish when Admin records the transfer (kept even if the
// delivery fails: no refunds). Unpaid and cancelled orders never count.

// Transactions -------------------------------------------------------------------------

const MONEY_STATES = ['paid', 'reversed']
const MONEY_OPTIONS = [
  { value: '', label: 'All payment states' },
  ...MONEY_STATES.map((value) => ({ value, label: STATUS[value].label })),
]
const TOTAL_LABELS = { paid: 'Paid, in revenue', reversed: 'Reversed, deducted' }
const TRANSACTION_PERIODS = [
  { value: '30', label: 'Last 30 days' },
  { value: '7', label: 'Last 7 days' },
  { value: 'all', label: 'All time' },
]

/** An order number ("#58", "058") or a transaction ID, typed any way ("tr 12"). */
function matches(transaction, query) {
  const text = query.trim().toLowerCase()
  if (!text) return true
  const number = text.match(/^#?0*(\d{1,4})$/)?.[1]
  if (number !== undefined) return transaction.orderNumber === Number(number)
  return transaction.id.toLowerCase().replace(/\W/g, '').includes(text.replace(/\W/g, ''))
}

export function TransactionsPage() {
  const orders = useOrders()
  const [params] = useSearchParams()
  const [query, setQuery] = useState('')
  const [period, setPeriod] = useState('30')
  // A link may arrive with ?status=paid or ?status=reversed.
  const [status, setStatus] = useState(() => (MONEY_STATES.includes(params.get('status')) ? params.get('status') : ''))

  const inRange = transactionsOf(orders).filter((transaction) => period === 'all' || inPeriod(transaction.at, Number(period)))
  const results = inRange.filter(
    (transaction) => (!status || transaction.status === status) && matches(transaction, query),
  )
  const paged = usePaged(results, `${query}|${period}|${status}`)
  const totals = Object.fromEntries(
    MONEY_STATES.map((state) => [
      state,
      inRange.filter((transaction) => transaction.status === state).reduce((sum, transaction) => sum + transaction.amountCents, 0),
    ]),
  )

  return (
    <div className="admin-page">
      <PageHeading
        title="Transactions"
        description="Every payment: COD as the order goes out for delivery (the delivery company pays then), reversed if that delivery fails; or a Whish transfer you record, which stays paid."
      />

      <Card title={`${results.length} ${results.length === 1 ? 'transaction' : 'transactions'}`}>
        <Toolbar>
          <SearchField
            label="Search transactions"
            placeholder="Search by order number or transaction ID"
            value={query}
            onChange={setQuery}
          />
          <FilterSelect label="Payment state" value={status} onChange={setStatus} options={MONEY_OPTIONS} />
          <FilterSelect label="Period" value={period} onChange={setPeriod} options={TRANSACTION_PERIODS} />
        </Toolbar>

        <dl className="admin-totals" aria-label={`Totals, ${TRANSACTION_PERIODS.find((option) => option.value === period).label}`}>
          {MONEY_STATES.map((state) => (
            <div key={state}>
              <dt>{TOTAL_LABELS[state]}</dt>
              <dd>
                <Money cents={totals[state]} state={state} />
              </dd>
            </div>
          ))}
        </dl>

        <TableScroll label="Transactions">
          <table className="admin-table">
            <caption className="visually-hidden">Transactions</caption>
            <thead>
              <tr>
                <th scope="col">Transaction ID</th>
                <th scope="col">Order</th>
                <th scope="col">Type</th>
                <th scope="col" className="is-num">
                  Amount
                </th>
                <th scope="col">Status</th>
                <th scope="col">Date</th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.length === 0 ? (
                <EmptyRow colSpan={6}>No transactions match these filters.</EmptyRow>
              ) : (
                paged.rows.map((transaction) => (
                  <tr key={transaction.id}>
                    <th scope="row" className="admin-strong">
                      {transaction.id}
                    </th>
                    <td>
                      <Link className="admin-ref" to={`/admin/orders?order=${transaction.orderNumber}`}>
                        {formatOrderNumber(transaction.orderNumber)}
                      </Link>
                    </td>
                    <td>{PAYMENT_METHODS[transaction.method]}</td>
                    <td className="is-num">
                      <Money cents={transaction.amountCents} state={transaction.status} />
                    </td>
                    <td>
                      <StatusBadge status={transaction.status} />
                    </td>
                    <td>
                      <time dateTime={transaction.at}>{formatWhen(transaction.at)}</time>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableScroll>
        <TableFooter paged={paged} noun="transactions" />
      </Card>
    </div>
  )
}

// Revenue ---------------------------------------------------------------------------------

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * Payments in one card, after the Cosmic Beauty summary: the ring of the
 * period's money (paid by COD, paid via Whish, COD reversed), each beside its
 * colour in words, then the orders that have not paid (confirmed and unpaid,
 * cancelled), and one line on how payment and delivery work, read from Store
 * Details.
 */
function PaymentsSummary({ paid, reversed, unpaid, cancelled }) {
  const settings = publicDeliverySettings(usePublicStorefront().data)
  const whishCents = totalOf(paid.filter((order) => order.paymentMethod === WHISH.id))
  const codCents = totalOf(paid) - whishCents
  const reversedCents = totalOf(reversed)
  const total = codCents + whishCents + reversedCents
  const share = (cents) => (total ? Math.round((cents / total) * 100) : 0)
  const delivery = settings.freeDelivery
    ? 'free during the first-month promotion'
    : DELIVERY_ZONES.map((zone) => {
        const fee = deliveryFeeCents(settings, zone.id)
        return `${zone.label} ${fee == null ? 'to be confirmed' : formatPrice(fee)}`
      }).join(', ')
  return (
    <Card title="Payments" className="cod">
      <Ring
        className="cod__ring"
        label={`Payments: ${formatPrice(codCents)} paid by COD, ${formatPrice(whishCents)} paid via Whish, ${formatPrice(reversedCents)} COD reversed after failed deliveries`}
        center={
          <>
            <strong>{formatPrice(codCents + whishCents)}</strong>
            <span>Revenue</span>
          </>
        }
        parts={[
          { value: codCents, color: '--color-success' },
          { value: whishCents, color: '--color-primary-control' },
          { value: reversedCents, color: '--color-error' },
        ]}
      />
      <ul className="cod__states">
        <li className="is-paid">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            Paid · COD ({share(codCents)}%)
            <span className="cod__sub">As each order went out for delivery</span>
          </span>
          <Money cents={codCents} state="paid" />
        </li>
        <li className="is-whish">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            Paid · Whish ({share(whishCents)}%)
            <span className="cod__sub">Recorded by you, kept if a delivery fails</span>
          </span>
          <Money cents={whishCents} state="paid" />
        </li>
        <li className="is-reversed">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            {STATUS.reversed.label} ({share(reversedCents)}%)
            <span className="cod__sub">
              {reversed.length} failed COD {reversed.length === 1 ? 'delivery' : 'deliveries'}, deducted from revenue
            </span>
          </span>
          <Money cents={reversedCents} state="reversed" />
        </li>
        <li className="is-confirmed">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            {STATUS.confirmed.label} · Unpaid
            <span className="cod__sub">Paid by COD once out for delivery, or via Whish</span>
          </span>
          <span className="cod__count">{plural(unpaid.length, 'order')}</span>
        </li>
        <li className="is-cancelled">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            {STATUS.cancelled.label}
            <span className="cod__sub">Never charged, not counted</span>
          </span>
          <span className="cod__count">{plural(cancelled.length, 'order')}</span>
        </li>
      </ul>
      <p className="cod__note">COD at checkout · Whish recorded by you · Delivery {delivery}</p>
    </Card>
  )
}

const REVENUE_PERIODS = [
  { value: '30', label: 'Last 30 days' },
  { value: '7', label: 'Last 7 days' },
]

export function RevenuePage() {
  const [period, setPeriod] = useState('30')
  const days = Number(period)
  const versus = `previous ${days} days`

  const orders = useOrders()
  const revenue = revenueCents(orders, days)
  const previous = revenueCents(orders, days, true)
  const paid = paidIn(orders, days)
  const paidBefore = paidIn(orders, days, true).length
  const reversed = reversedIn(orders, days)
  const unpaid = orders.filter((order) => order.status === 'confirmed' && !isPaid(order))
  const cancelled = orders.filter((order) => order.status === 'cancelled' && inPeriod(order.cancelledAt, days))
  const series = revenueSeries(orders, days)
  // Paid orders only, like the total above.
  const top = topProducts(paid)
    .sort((a, b) => b.revenueCents - a.revenueCents)
    .slice(0, 6)

  return (
    <div className="admin-page">
      <PageHeading title="Revenue" description="Paid orders: COD as each one goes out for delivery (reversed if that delivery fails), Whish when you record the transfer.">
        <FilterSelect label="Period" value={period} onChange={setPeriod} options={REVENUE_PERIODS} />
      </PageHeading>

      <ul className="admin-stats">
        <StatCard icon="revenue" label="Total revenue" value={formatPrice(revenue)} series={series.map(({ value }) => value)}>
          <Trend current={revenue} previous={previous} period={versus} />
        </StatCard>
        <StatCard icon="orders" label="Paid orders" value={paid.length}>
          <Trend current={paid.length} previous={paidBefore} period={versus} />
        </StatCard>
        <StatCard icon="transactions" label="Average order" value={formatPrice(paid.length ? Math.round(revenue / paid.length) : 0)}>
          Across {paid.length} paid {paid.length === 1 ? 'order' : 'orders'}
        </StatCard>
        <StatCard icon="cash" label="Reversed" value={formatPrice(totalOf(reversed))}>
          {reversed.length} failed COD {reversed.length === 1 ? 'delivery' : 'deliveries'}, deducted
        </StatCard>
      </ul>

      <div className="rev-grid">
        <Card title="Revenue per day" action={<p className="admin-card__note">{REVENUE_PERIODS.find((option) => option.value === period).label}</p>}>
          <BarChart data={series} label={`Revenue per day, last ${days} days`} />
        </Card>

        <PaymentsSummary paid={paid} reversed={reversed} unpaid={unpaid} cancelled={cancelled} />
      </div>

      <Card title="Top products by revenue">
        <TableScroll label="Top products by revenue">
          <table className="admin-table">
            <caption className="visually-hidden">Top products by revenue</caption>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col" className="is-num">
                  Units sold
                </th>
                <th scope="col" className="is-num">
                  Revenue
                </th>
              </tr>
            </thead>
            <tbody>
              {top.length === 0 ? (
                <EmptyRow colSpan={3}>No sales in this period.</EmptyRow>
              ) : (
                top.map((product) => (
                  <tr key={product.productId}>
                    <th scope="row">
                      <span className="admin-item">
                        <Thumb image={product.image} />
                        <span className="admin-item__name">{product.name}</span>
                      </span>
                    </th>
                    <td className="is-num">{product.sold}</td>
                    <td className="is-num">{formatPrice(product.revenueCents)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableScroll>
      </Card>
    </div>
  )
}
