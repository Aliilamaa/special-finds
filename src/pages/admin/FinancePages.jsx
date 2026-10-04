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
  MOCK_ORDERS,
  PAYMENT_METHODS,
  TRANSACTIONS,
  dailySeries,
  formatOrderNumber,
  inPeriod,
  inProgress,
  revenueCents,
  topProducts,
} from '../../data/mock-admin.js'
import { useStoreSettings } from '../../data/mock-store.js'
import { DELIVERY_ZONES, deliveryFeeCents } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'

// Finance (Phase 3): mock figures read from the mock orders. Cash on Delivery
// is the only method. Only collected cash is revenue: pending cash is still on
// its way, failed deliveries never paid, denied orders never owed anything.

// Transactions -------------------------------------------------------------------------

const MONEY_STATES = ['collected', 'pending', 'not_collected']
const MONEY_OPTIONS = [
  { value: '', label: 'All payment states' },
  ...MONEY_STATES.map((value) => ({ value, label: STATUS[value].label })),
]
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
  const [params] = useSearchParams()
  const [query, setQuery] = useState('')
  const [period, setPeriod] = useState('30')
  // Overview's Pending COD card arrives with ?status=pending.
  const [status, setStatus] = useState(() => (MONEY_STATES.includes(params.get('status')) ? params.get('status') : ''))

  const inRange = TRANSACTIONS.filter((transaction) => period === 'all' || inPeriod(transaction.at, Number(period)))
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
        description="Cash on Delivery per accepted order: collected, pending collection, or not collected after a failed delivery."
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
              <dt>{STATUS[state].label}</dt>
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
 * Cash on Delivery in one card, after the Cosmic Beauty summary: the ring of
 * what was owed (collected, pending), then every money state in words beside
 * its semantic colour (success, warning, error, neutral), then one line on how
 * delivery and payment work, read from Store Details.
 */
function CodSummary({ collected, pending, failed, denied }) {
  const settings = useStoreSettings()
  const total = collected + pending
  const share = (cents) => (total ? Math.round((cents / total) * 100) : 0)
  const failedCents = failed.reduce((sum, order) => sum + order.totalCents, 0)
  const delivery = settings.freeDelivery
    ? 'free during the first-month promotion'
    : DELIVERY_ZONES.map((zone) => {
        const fee = deliveryFeeCents(settings, zone.id)
        return `${zone.label} ${fee == null ? 'to be confirmed' : formatPrice(fee)}`
      }).join(', ')
  return (
    <Card title="Cash on Delivery" className="cod">
      <Ring
        className="cod__ring"
        label={`Cash on Delivery: ${formatPrice(collected)} collected, ${formatPrice(pending)} pending collection`}
        center={
          <>
            <strong>{formatPrice(total)}</strong>
            <span>COD total</span>
          </>
        }
        parts={[
          { value: collected, color: '--color-success' },
          { value: pending, color: '--color-warning' },
        ]}
      />
      <ul className="cod__states">
        <li className="is-collected">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            {STATUS.collected.label} ({share(collected)}%)
          </span>
          <Money cents={collected} state="collected" />
        </li>
        <li className="is-pending">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            {STATUS.pending.label} ({share(pending)}%)
          </span>
          <Money cents={pending} state="pending" />
        </li>
        <li className="is-failed">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            {STATUS.not_collected.label}
            <span className="cod__sub">
              {failed.length} failed {failed.length === 1 ? 'delivery' : 'deliveries'}, not revenue
            </span>
          </span>
          <Money cents={failedCents} state="not_collected" />
        </li>
        <li className="is-denied">
          <span className="cod__dot" aria-hidden="true" />
          <span>
            {STATUS.denied.label}
            <span className="cod__sub">Never owed, not counted</span>
          </span>
          <span className="cod__count">{plural(denied.length, 'order')}</span>
        </li>
      </ul>
      <p className="cod__note">Cash on Delivery only · Delivery {delivery}</p>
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

  const revenue = revenueCents(days)
  const previous = revenueCents(days, true)
  const paid = MOCK_ORDERS.filter((order) => inPeriod(order.paidAt, days))
  const paidBefore = MOCK_ORDERS.filter((order) => inPeriod(order.paidAt, days, true)).length
  const active = MOCK_ORDERS.filter(inProgress)
  const toCollect = active.reduce((sum, order) => sum + order.totalCents, 0)
  const failed = MOCK_ORDERS.filter((order) => order.status === 'delivery_failed' && inPeriod(order.placedAt, days))
  const denied = MOCK_ORDERS.filter((order) => order.status === 'denied' && inPeriod(order.placedAt, days))
  const series = dailySeries(days, MOCK_ORDERS, (order) => order.paidAt, (order) => order.totalCents)
  // Collected revenue only, like the total above.
  const top = topProducts(paid)
    .sort((a, b) => b.revenueCents - a.revenueCents)
    .slice(0, 6)

  return (
    <div className="admin-page">
      <PageHeading title="Revenue" description="Cash collected on delivery, from paid orders only.">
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
        <StatCard icon="cash" label="Pending collection" value={formatPrice(toCollect)}>
          From {active.length} {active.length === 1 ? 'order' : 'orders'} on the way
        </StatCard>
      </ul>

      <div className="rev-grid">
        <Card title="Revenue per day" action={<p className="admin-card__note">{REVENUE_PERIODS.find((option) => option.value === period).label}</p>}>
          <BarChart data={series} label={`Revenue collected per day, last ${days} days`} />
        </Card>

        <CodSummary collected={revenue} pending={toCollect} failed={failed} denied={denied} />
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
