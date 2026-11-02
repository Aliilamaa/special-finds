import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ApiError } from '../../api/client.js'
import { getOrder, getOrderEmails, getOrders, markWhishPaid, runOrderAction } from '../../api/orders.js'
import OrdersTable from '../../components/admin/OrdersTable.jsx'
import { Card, FilterSelect, FormDialog, PageHeading, SearchField, StatusBadge, TableFooter, Toolbar } from '../../components/admin/AdminUI.jsx'
import { formatDateTime } from '../../components/admin/admin-helpers.js'
import Button from '../../components/common/Button.jsx'
import { Input } from '../../components/common/FormControls.jsx'
import { ConfirmDialog, Drawer } from '../../components/common/Overlays.jsx'
import OrderSummary from '../../components/storefront/OrderSummary.jsx'
import { showToast } from '../../data/mock-store.js'
import { formatOrderNumber, formatPhone, zoneLabel } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'

const STATUS_FILTERS = [
  ['all', 'All orders'], ['in_progress', 'In progress'], ['pending_confirmation', 'Pending confirmation'],
  ['confirmed', 'Confirmed'], ['out_for_delivery', 'Out for delivery'], ['delivery_failed', 'Delivery failed'], ['cancelled', 'Cancelled'],
]
const PERIODS = [{ value: 'all', label: 'All dates' }, { value: '1', label: 'Today' }, { value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }]
const PAYMENT_OPTIONS = [{ value: '', label: 'All payments' }, { value: 'unpaid', label: 'Unpaid' }, { value: 'cod', label: 'Paid · COD' }, { value: 'whish', label: 'Paid · Whish' }]
const PAYMENT_METHODS = { cod: 'Cash on Delivery', whish: 'Whish' }
const ACTIONS = {
  confirm: { label: 'Confirm order', route: 'confirm' }, cancel: { label: 'Cancel order', route: 'cancel', danger: true },
  out_for_delivery: { label: 'Out for delivery', route: 'out-for-delivery' }, delivery_failed: { label: 'Delivery failed', route: 'delivery-failed', danger: true },
  mark_whish_paid: { label: 'Record Whish payment', whish: true, secondary: true },
}
// The confirmation for each dangerous action: [title, message]. `n` is the Order number.
const CONFIRM = {
  cancel: (n) => [`Cancel order ${n}?`, 'The reservation will be released. This cannot be undone.'],
  delivery_failed: (_n, order) => ['Mark this delivery as failed?', order?.paymentMethod === 'whish' ? 'Stock will return; the Whish payment remains recorded.' : 'Stock will return and the COD Revenue will be reversed.'],
}
function nextStep(order) {
  if (order.status === 'pending_confirmation') return 'New Order: confirm it, or cancel it.'
  if (order.status === 'confirmed') return order.paymentStatus === 'paid' ? 'Paid via Whish: send it out for delivery.' : 'Send it out for delivery for COD, or record a verified Whish payment.'
  if (order.status === 'out_for_delivery') return `Paid ${order.paymentMethod === 'whish' ? 'via Whish' : 'by COD'}. Mark Delivery failed only if delivery does not succeed.`
  if (order.status === 'delivery_failed') return order.paymentMethod === 'whish' ? 'The Whish payment remains recorded.' : 'The COD payment was reversed.'
  return 'Cancelled. Nothing more to do.'
}

const EMAIL_TYPES = {
  customer_order_acknowledgment: 'Customer acknowledgment',
  customer_order_cancelled: 'Customer cancellation',
}

function EmailDelivery({ state, onRetry }) {
  // First row per known type wins; the database keeps one row per type, so a duplicate is a backend fault, not UI state.
  const byType = new Map(); for (const email of state.emails ?? []) if (!byType.has(email.type)) byType.set(email.type, email)
  const value = (type) => {
    if (state.status !== 'ready') return <span className="text-muted">Loading…</span>
    const email = byType.get(type)
    if (!email) return <span className="text-muted">Status unavailable</span>
    return <><StatusBadge status={email.status} /><a href={`mailto:${email.recipientEmail}`}>{email.recipientEmail}</a>{email.attempts > 0 && <span>Attempts: {email.attempts}</span>}{email.sentAt && <span>Sent {formatDateTime(email.sentAt)}</span>}{email.lastFailure && <span>{email.lastFailure}</span>}</>
  }
  return <section className="order-panel order-email" aria-labelledby="order-email-title" aria-busy={state.status === 'loading'}><h2 className="type-title" id="order-email-title">Email delivery</h2>{state.status === 'error'
    ? <div className="order-email__error"><p className="text-muted" role="status">Email status unavailable</p><Button className="button--compact" variant="secondary" onClick={onRetry}>Try again</Button></div>
    : <dl className="order-facts">{Object.keys(EMAIL_TYPES).filter((type) => type !== 'customer_order_cancelled' || byType.has(type)).map((type) => <div key={type}><dt>{EMAIL_TYPES[type]}</dt><dd className="order-email__state">{value(type)}</dd></div>)}</dl>}</section>
}

function OrderDetails({ order, emailState, onEmailRetry }) {
  return <div className="admin-details">
    <p className="admin-details__status" id="order-status" tabIndex={-1}><StatusBadge status={order.status} /><span className="text-muted">Placed {formatDateTime(order.placedAt)}</span></p><p className="admin-details__next">{nextStep(order)}</p>
    <dl className="order-facts"><div><dt>Tracking ID</dt><dd>{order.reference}</dd></div><div><dt>Customer</dt><dd>{order.contact.name}</dd></div><div><dt>Phone</dt><dd><a href={`tel:${order.contact.phone}`}>{formatPhone(order.contact.phone)}</a></dd></div><div><dt>Email</dt><dd><a href={`mailto:${order.contact.email}`}>{order.contact.email}</a></dd></div><div><dt>Delivery zone</dt><dd>{zoneLabel(order.delivery.zone)}</dd></div><div><dt>Delivery area</dt><dd>{order.delivery.area}</dd></div><div><dt>Address</dt><dd>{[order.delivery.address, order.delivery.building].filter(Boolean).join(', ')}</dd></div>{order.delivery.notes && <div><dt>Notes</dt><dd>{order.delivery.notes}</dd></div>}</dl>
    <section className="order-panel" aria-labelledby="order-payment-title"><h2 className="type-title" id="order-payment-title">Payment</h2><dl className="order-facts order-payment-grid"><div><dt>Status</dt><dd><StatusBadge status={order.paymentStatus === 'paid' ? 'paid' : 'pending'} /></dd></div><div><dt>Method</dt><dd>{PAYMENT_METHODS[order.paymentMethod]}</dd></div>{order.whishPublicId && <div><dt>Whish transaction reference</dt><dd>{order.whishPublicId}</dd></div>}{order.paidAt && <div><dt>Paid</dt><dd>{formatDateTime(order.paidAt)}</dd></div>}{order.reversedAt && <div><dt>Reversed</dt><dd>{formatDateTime(order.reversedAt)}</dd></div>}</dl></section>
    <section className="order-panel" aria-labelledby="order-history-title"><h2 className="type-title" id="order-history-title">Status history</h2><ol className="admin-history order-history">{order.history.map((entry) => <li key={entry.id}><StatusBadge status={entry.toStatus} /><div><time dateTime={entry.at}>{formatDateTime(entry.at)}</time>{entry.by && <span className="text-muted">Changed by {entry.by}</span>}</div></li>)}</ol></section>
    <EmailDelivery state={emailState} onRetry={onEmailRetry} />
    <OrderSummary order={order} />
  </div>
}

function OrdersPage() {
  const [params, setParams] = useSearchParams(); const selectedId = params.get('order')
  const [status, setStatus] = useState(params.get('status') ?? 'all'); const [period, setPeriod] = useState(params.get('period') ?? 'all'); const [payment, setPayment] = useState(''); const [query, setQuery] = useState(''); const [page, setPage] = useState(1)
  const [state, setState] = useState({ status: 'loading', data: null }); const [detail, setDetail] = useState({ status: 'idle', order: null }); const [emailDetail, setEmailDetail] = useState({ status: 'idle', emails: [] }); const [emailAttempt, setEmailAttempt] = useState(0);const [busyAction, setBusyAction] = useState(''); const [asking, setAsking] = useState(null); const [whish, setWhish] = useState({ orderId: null, value: '', error: '' }); const requestVersion = useRef(0)

  function load() {
    const version = ++requestVersion.current
    getOrders({ page, pageSize: 10, search: query, status: status === 'all' ? '' : status, payment, period }).then((data) => version === requestVersion.current && setState({ status: 'ready', data }), (error) => version === requestVersion.current && setState({ status: 'error', data: null, error }))
  }
  useEffect(load, [page, query, status, payment, period]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!selectedId) return undefined
    const controller = new AbortController()
    getOrder(selectedId, { signal: controller.signal }).then((order) => !controller.signal.aborted && setDetail({ status: 'ready', id: selectedId, order }), () => !controller.signal.aborted && setDetail({ status: 'error', id: selectedId, order: null }))
    return () => controller.abort()
  }, [selectedId])
  // Email status loads on its own so a failure here never blocks the Order; a late response for another Order is dropped.
  useEffect(() => {
    if (!selectedId) return undefined
    const controller = new AbortController()
    getOrderEmails(selectedId, { signal: controller.signal }).then((emails) => !controller.signal.aborted && setEmailDetail({ status: 'ready', id: selectedId, emails }), () => !controller.signal.aborted && setEmailDetail({ status: 'error', id: selectedId, emails: [] }))
    return () => { controller.abort(); setEmailDetail({ status: 'idle', emails: [] }) }
  }, [selectedId, emailAttempt])
  function changeFilter(setter, value) { setState({ status: 'loading', data: null }); setter(value); setPage(1) }
  function closeDetails() { const next = new URLSearchParams(params); next.delete('order'); setParams(next, { replace: true }) }
  async function act(action, publicId) {
    const id = detail.id
    if (!detail.order || id !== selectedId || busyAction) return
    setBusyAction(action)
    try {
      const order = action === 'mark_whish_paid' ? await markWhishPaid(id, publicId) : await runOrderAction(id, ACTIONS[action].route)
      setDetail((current) => current.id === id ? { status: 'ready', id, order } : current)
      setAsking(null); setWhish({ orderId: null, value: '', error: '' }); load(); setEmailAttempt((n) => n + 1)
      showToast(action === 'mark_whish_paid' ? 'Verified Whish payment recorded.' : 'Order updated.')
      requestAnimationFrame(() => document.getElementById('order-status')?.focus())
    } catch (error) {
      if (action === 'mark_whish_paid' && error instanceof ApiError && (error.fields?.publicId || error.code === 'whish_public_id_used')) {
        setWhish((current) => current.orderId === id ? { ...current, error: error.fields?.publicId ?? 'This Whish transaction reference is already recorded.' } : current)
        requestAnimationFrame(() => document.getElementById('whish-public-id')?.focus())
      } else {
        setAsking(null); setWhish({ orderId: null, value: '', error: '' })
        showToast(error instanceof ApiError && error.code === 'dispatch_stock_shortage' ? 'Order is still Confirmed. Restore stock before dispatch.' : error.message, 'error')
      }
      // Re-read after a race or a lost response; never retry recording a payment automatically.
      load(); getOrder(id).then((order) => setDetail((current) => current.id === id ? { status: 'ready', id, order } : current), () => {})
    } finally { setBusyAction('') }
  }
  const counts = state.data?.counts ?? {}; const paged = state.data ? { ...state.data.pagination, from: state.data.pagination.total ? (page - 1) * 10 + 1 : 0, to: Math.min(page * 10, state.data.pagination.total), setPage: (next) => { setState({ status: 'loading', data: null }); setPage(next) } } : null; const shown = detail.id === selectedId ? detail.order : null
  const [confirmTitle, confirmMessage] = asking ? CONFIRM[asking](shown ? formatOrderNumber(shown.number) : '', shown) : ['', '']
  return <div className="admin-page">
    <PageHeading title="Orders" description="Orders from COD checkout, with verified Whish transfers recorded by Admin when received." />
    <Card><div className="admin-tabs" role="group" aria-label="Filter by status">{STATUS_FILTERS.map(([value, label]) => <button key={value} className="admin-tab" type="button" aria-pressed={status === value} onClick={() => changeFilter(setStatus, value)}>{label}<span className="admin-tab__count">{value === 'in_progress' ? counts.confirmed ?? 0 : counts[value] ?? 0}</span></button>)}</div><Toolbar><SearchField label="Search orders" placeholder="Search by order number, tracking ID, customer or phone" value={query} onChange={(value) => changeFilter(setQuery, value)} /><FilterSelect label="Date" value={period} onChange={(value) => changeFilter(setPeriod, value)} options={PERIODS} /><FilterSelect label="Payment" value={payment} onChange={(value) => changeFilter(setPayment, value)} options={PAYMENT_OPTIONS} /></Toolbar>
      {state.status === 'error' ? <div className="admin-empty" role="alert"><p>Orders couldn’t be loaded.</p><Button variant="secondary" onClick={() => { setState({ status: 'loading', data: null }); load() }}>Try again</Button></div> : state.status === 'loading' && !state.data ? <p className="admin-loading" role="status">Loading Orders…</p> : <><OrdersTable orders={state.data?.items ?? []} caption="Orders" replace empty="No Orders match these filters." />{paged && <TableFooter paged={paged} noun="Orders" />}</>}
    </Card>
    <Drawer className="sf-drawer admin-drawer--wide" closeOnBackdrop open={Boolean(selectedId)} onClose={closeDetails} title={shown ? `Order ${formatOrderNumber(shown.number)}` : 'Order'} actions={shown && shown.allowedActions.length > 0 && shown.allowedActions.filter((action) => ACTIONS[action]).toReversed().map((action) => { const config = ACTIONS[action]; return <Button key={action} variant={config.danger || config.secondary ? 'secondary' : 'primary'} disabled={Boolean(busyAction)} onClick={() => config.whish ? setWhish({ orderId: shown.id, value: '', error: '' }) : config.danger ? setAsking(action) : act(action)}>{config.label}</Button> })}>{detail.id === selectedId && detail.status === 'error' ? <p role="alert">This Order couldn’t be loaded.</p> : !shown ? <p role="status">Loading Order…</p> : <OrderDetails order={shown} emailState={emailDetail.id === selectedId ? emailDetail : { status: 'loading', emails: [] }} onEmailRetry={() => setEmailAttempt((n) => n + 1)} />}</Drawer>
    <FormDialog open={Boolean(shown && whish.orderId === shown.id)} onClose={() => !busyAction && setWhish({ orderId: null, value: '', error: '' })} title="Record verified Whish payment" formId="whish-form" submitLabel="Record verified payment" busy={Boolean(busyAction)} firstField="whish-public-id">
      <form id="whish-form" className="stack" onSubmit={(event) => {
        event.preventDefault()
        if (!shown || whish.orderId !== shown.id) return
        const value = whish.value.trim()
        if (!value) { setWhish((current) => ({ ...current, error: 'Enter the Whish transaction reference.' })); document.getElementById('whish-public-id')?.focus(); return }
        act('mark_whish_paid', value)
      }} noValidate>
        {shown && <p>Confirm that you have verified receipt of {formatPrice(shown.totalCents)} for order {formatOrderNumber(shown.number)}. Recording this payment marks the order paid and includes it in revenue. The order stays Confirmed.</p>}
        <Input id="whish-public-id" label="Whish transaction reference" required value={whish.value} maxLength={64} disabled={Boolean(busyAction)} autoComplete="off" spellCheck={false} error={whish.error} helperText="Use the unique reference of the received transfer. Only Admin sees this reference." onChange={(event) => setWhish((current) => ({ ...current, value: event.target.value, error: '' }))} />
      </form>
    </FormDialog>
    <ConfirmDialog open={Boolean(asking)} onCancel={() => setAsking(null)} onConfirm={() => act(asking)} busy={Boolean(busyAction)} title={confirmTitle} message={confirmMessage} confirmLabel={asking ? ACTIONS[asking].label : 'Confirm'} danger />
  </div>
}

export default OrdersPage
