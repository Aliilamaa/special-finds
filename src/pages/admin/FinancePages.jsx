import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getRevenue, getTransactions } from '../../api/orders.js'
import { BarChart, Card, EmptyRow, FilterSelect, Money, PageHeading, Ring, SearchField, StatCard, StatusBadge, TableFooter, TableScroll, Thumb, Toolbar, Trend } from '../../components/admin/AdminUI.jsx'
import Button from '../../components/common/Button.jsx'
import { formatWhen } from '../../components/admin/admin-helpers.js'
import { formatOrderNumber } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'

const TRANSACTION_PERIODS = [{ value: '30', label: 'Last 30 days' }, { value: '7', label: 'Last 7 days' }, { value: 'all', label: 'All time' }]
const MONEY_OPTIONS = [{ value: '', label: 'All payment states' }, { value: 'paid', label: 'Paid' }, { value: 'reversed', label: 'Reversed' }]
const METHODS = { cod: 'Cash on Delivery', whish: 'Whish' }

export function TransactionsPage() {
  const [query, setQuery] = useState(''); const [period, setPeriod] = useState('30'); const [status, setStatus] = useState(''); const [page, setPage] = useState(1); const [state, setState] = useState({ status: 'loading', data: null })
  const requestVersion = useRef(0)
  function load() { const version = ++requestVersion.current; getTransactions({ page, pageSize: 10, search: query, period, status }).then((data) => version === requestVersion.current && setState({ status: 'ready', data }), (error) => version === requestVersion.current && setState({ status: 'error', data: null, error })) }
  useEffect(load, [page, query, period, status]) // eslint-disable-line react-hooks/exhaustive-deps
  const pagination = state.data?.pagination
  const beginLoad = () => setState({ status: 'loading', data: null })
  const paged = pagination && { ...pagination, from: pagination.total ? (page - 1) * pagination.pageSize + 1 : 0, to: Math.min(page * pagination.pageSize, pagination.total), setPage: (next) => { beginLoad(); setPage(next) } }
  return <div className="admin-page"><PageHeading title="Transactions" description="Every payment and COD reversal from the append-only ledger." />
    <Card title={state.data ? `${state.data.pagination.total} ${state.data.pagination.total === 1 ? 'transaction' : 'transactions'}` : 'Transactions'}><Toolbar><SearchField label="Search transactions" placeholder="Search by Order number or transaction ID" value={query} onChange={(value) => { beginLoad(); setQuery(value); setPage(1) }} /><FilterSelect label="Payment state" value={status} onChange={(value) => { beginLoad(); setStatus(value); setPage(1) }} options={MONEY_OPTIONS} /><FilterSelect label="Period" value={period} onChange={(value) => { beginLoad(); setPeriod(value); setPage(1) }} options={TRANSACTION_PERIODS} /></Toolbar>
      {state.data && <dl className="admin-totals"><div><dt>Paid, in Revenue</dt><dd><Money cents={state.data.totals.paidCents} state="paid" /></dd></div><div><dt>Reversed, deducted</dt><dd><Money cents={state.data.totals.reversedCents} state="reversed" /></dd></div></dl>}
      {state.status === 'error' ? <div className="admin-empty" role="alert"><p>Transactions couldn’t be loaded.</p><Button variant="secondary" onClick={() => { beginLoad(); load() }}>Try again</Button></div> : state.status === 'loading' && !state.data ? <p role="status">Loading Transactions…</p> : <><TableScroll label="Transactions"><table className="admin-table"><caption className="visually-hidden">Transactions</caption><thead><tr><th scope="col">Transaction ID</th><th scope="col">Order</th><th scope="col">Type</th><th scope="col" className="is-num">Amount</th><th scope="col">Status</th><th scope="col">Date</th></tr></thead><tbody>{(state.data?.items ?? []).length === 0 ? <EmptyRow colSpan={6}>No Transactions match these filters.</EmptyRow> : state.data.items.map((transaction) => <tr key={transaction.id}><th scope="row" className="admin-strong">{transaction.reference}</th><td><Link className="admin-ref" to={`/admin/orders?order=${transaction.orderId}`}>{formatOrderNumber(transaction.orderNumber)}</Link></td><td>{METHODS[transaction.method]}</td><td className="is-num"><Money cents={transaction.amountCents} state={transaction.status} /></td><td><StatusBadge status={transaction.status} /></td><td><time dateTime={transaction.at}>{formatWhen(transaction.at)}</time></td></tr>)}</tbody></table></TableScroll>{paged && <TableFooter paged={paged} noun="Transactions" />}</>}
    </Card></div>
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
function PaymentsSummary({ payments }) {
  const total = payments.codCents + payments.whishCents + payments.reversedCents
  const share = (value) => total ? Math.round((value / total) * 100) : 0
  return <Card title="Payments" className="cod"><Ring className="cod__ring" label={`Payments: ${formatPrice(payments.codCents)} paid by COD, ${formatPrice(payments.whishCents)} paid via Whish, ${formatPrice(payments.reversedCents)} reversed`} center={<><strong>{formatPrice(payments.codCents + payments.whishCents - payments.reversedCents)}</strong><span>Revenue</span></>} parts={[{ value: payments.codCents, color: '--color-success' }, { value: payments.whishCents, color: '--color-primary-control' }, { value: payments.reversedCents, color: '--color-error' }]} />
    <ul className="cod__states"><li className="is-paid"><span className="cod__dot" aria-hidden="true" /><span>Paid · COD ({share(payments.codCents)}%)<span className="cod__sub">As each Order went out for delivery</span></span><Money cents={payments.codCents} state="paid" /></li><li className="is-whish"><span className="cod__dot" aria-hidden="true" /><span>Paid · Whish ({share(payments.whishCents)}%)<span className="cod__sub">Kept if delivery fails</span></span><Money cents={payments.whishCents} state="paid" /></li><li className="is-reversed"><span className="cod__dot" aria-hidden="true" /><span>Reversed ({share(payments.reversedCents)}%)<span className="cod__sub">Failed COD deliveries, deducted</span></span><Money cents={payments.reversedCents} state="reversed" /></li><li className="is-confirmed"><span className="cod__dot" aria-hidden="true" /><span>Confirmed · Unpaid<span className="cod__sub">Awaiting COD dispatch or Whish</span></span><span className="cod__count">{plural(payments.unpaidOrders, 'Order')}</span></li><li className="is-cancelled"><span className="cod__dot" aria-hidden="true" /><span>Cancelled<span className="cod__sub">Never charged</span></span><span className="cod__count">{plural(payments.cancelledOrders, 'Order')}</span></li></ul>
  </Card>
}

const REVENUE_PERIODS = [{ value: '30', label: 'Last 30 days' }, { value: '7', label: 'Last 7 days' }]
export function RevenuePage() {
  const [period, setPeriod] = useState('30'); const [state, setState] = useState({ status: 'loading', data: null })
  const requestVersion = useRef(0)
  function load() { const version = ++requestVersion.current; getRevenue(Number(period)).then((data) => version === requestVersion.current && setState({ status: 'ready', data }), (error) => version === requestVersion.current && setState({ status: 'error', data: null, error })) }
  useEffect(load, [period]) // eslint-disable-line react-hooks/exhaustive-deps
  const data = state.data
  return <div className="admin-page"><PageHeading title="Revenue" description="Canonical payment entries: COD at dispatch and Whish when recorded, minus COD reversals."><FilterSelect label="Period" value={period} onChange={(value) => { setState({ status: 'loading', data: null }); setPeriod(value) }} options={REVENUE_PERIODS} /></PageHeading>
    {state.status === 'error' ? <div className="admin-empty" role="alert"><p>Revenue couldn’t be loaded.</p><Button variant="secondary" onClick={() => { setState({ status: 'loading', data: null }); load() }}>Try again</Button></div> : !data ? <p role="status">Loading Revenue…</p> : <><ul className="admin-stats"><StatCard icon="revenue" label="Total revenue" value={formatPrice(data.current.revenueCents)} series={data.series.map(({ value }) => value)}><Trend current={data.current.revenueCents} previous={data.previous.revenueCents} period={`previous ${period} days`} /></StatCard><StatCard icon="orders" label="Paid orders" value={data.current.paidOrders}><Trend current={data.current.paidOrders} previous={data.previous.paidOrders} period={`previous ${period} days`} /></StatCard><StatCard icon="transactions" label="Average order" value={formatPrice(data.current.averageOrderCents)}>Across {data.current.paidOrders} paid {data.current.paidOrders === 1 ? 'Order' : 'Orders'}</StatCard><StatCard icon="cash" label="Reversed" value={formatPrice(data.current.reversedCents)}>COD Revenue deducted</StatCard></ul>
      <div className="rev-grid"><Card title="Revenue per day" action={<p className="admin-card__note">{REVENUE_PERIODS.find(({ value }) => value === period).label}</p>}><BarChart data={data.series.map((item) => ({ ...item, date: new Date(item.date) }))} label={`Revenue per day, last ${period} days`} /></Card><PaymentsSummary payments={data.payments} /></div>
      <Card title="Top products by revenue"><TableScroll label="Top products by revenue"><table className="admin-table"><caption className="visually-hidden">Top products by revenue</caption><thead><tr><th scope="col">Product</th><th scope="col" className="is-num">Units sold</th><th scope="col" className="is-num">Revenue</th></tr></thead><tbody>{data.topProducts.length === 0 ? <EmptyRow colSpan={3}>No sales in this period.</EmptyRow> : data.topProducts.map((product, index) => <tr key={product.productId ?? `deleted-${index}`}><th scope="row"><span className="admin-item"><Thumb image={product.image} /><span className="admin-item__name">{product.name}</span></span></th><td className="is-num">{product.sold}</td><td className="is-num">{formatPrice(product.revenueCents)}</td></tr>)}</tbody></table></TableScroll></Card></>}
  </div>
}
