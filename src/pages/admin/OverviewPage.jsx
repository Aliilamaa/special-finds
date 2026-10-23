import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { getInventory, getInventorySummary } from '../../api/inventory.js'
import { getOverview } from '../../api/orders.js'
import { getSecuritySummary } from '../../api/auth.js'
import { useAuth } from '../../auth/auth-context.js'
import { BarChart, Card, Donut, StatCard, StatusBadge, Thumb, Trend } from '../../components/admin/AdminUI.jsx'
import { formatDateTime, STATUS } from '../../components/admin/admin-helpers.js'
import Badge from '../../components/common/Badge.jsx'
import { productName } from '../../data/mock-store.js'
import { formatPrice } from '../../utils/money.js'
import OrdersTable from '../../components/admin/OrdersTable.jsx'

/** Overview's Inventory figures: the summary (Restock needed) and the first five alerts. */
function useInventoryOverview() {
  const [state, setState] = useState({ status: 'loading', summary: null, alerts: null })
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    Promise.all([getInventorySummary({ signal }), getInventory({ status: 'alerts', pageSize: 5 }, { signal })])
      .then(([summary, alerts]) => setState({ status: 'ready', summary, alerts: alerts.items }))
      .catch(() => !signal.aborted && setState({ status: 'error', summary: null, alerts: null }))
    return () => controller.abort()
  }, [])
  return state
}

// Plain words for the security events the Admin may see (server/security/events.js).
const EVENT_LABELS = {
  admin_login: { success: 'Signed in', failure: 'Failed sign-in' },
  admin_login_rate_limited: 'Sign-in attempts limited',
  admin_logout: 'Signed out',
  admin_logout_all: 'Signed out of all devices',
  password_reset_requested: 'Password reset requested',
  password_reset_rate_limited: 'Password reset attempts limited',
  password_reset_completed: 'Password reset completed',
  password_reset_rejected: 'Invalid or used reset link',
  step_up_failed: 'Wrong current password',
  step_up_rate_limited: 'Password confirmations limited',
  admin_account_changed: 'Account details changed',
  notification_email_changed: 'New-order email changed',
  store_details_changed: 'Store details saved',
  security_notice_failed: 'Security email not delivered',
  security_alert_failed_sign_ins: 'Alert sent: repeated failed sign-ins',
  checkout_rate_limited: 'Checkout attempts limited',
  order_limit_reached: 'Daily order limit reached',
  checkout_paused_changed: 'Checkout paused or resumed',
  order_spam_cancelled: 'Order cancelled as spam',
  email_budget_held: 'Customer email held by the daily limit',
  email_delivery_failed: 'Order email failed',
  email_delivery_expired: 'Order email expired unsent',
  email_delivery_delayed: 'Order email delayed over an hour',
  email_held: 'Order email held',
  email_released: 'Order email released',
  email_cancelled: 'Order email cancelled',
  security_alert_checkout_limits: 'Alert sent: checkout limits',
  security_alert_email_delivery: 'Alert sent: email delivery',
  database_restored: 'Database restored: sessions ended, emails held, checkout paused',
}
const eventLabel = ({ event, outcome }) => {
  const label = EVENT_LABELS[event]
  return typeof label === 'object' ? label[outcome] ?? event : label ?? event
}

/**
 * Security (security sweep B6.4): each in-app signal against its threshold, then the latest events. A signal at or
 * past its threshold is the cue for the steps in the alert email.
 */
function SecurityCard() {
  const [state, setState] = useState({ status: 'loading', summary: null })
  useEffect(() => {
    const controller = new AbortController()
    getSecuritySummary({ signal: controller.signal }).then(
      (summary) => setState({ status: 'ready', summary }),
      () => !controller.signal.aborted && setState({ status: 'error', summary: null }),
    )
    return () => controller.abort()
  }, [])
  const { summary } = state
  return (
    <Card title="Security" action={<p className="admin-card__note">Sign-ins, checkout limits and order email</p>}>
      {state.status === 'error' ? (
        <p role="alert">Security events couldn’t be loaded.</p>
      ) : !summary ? (
        <p className="text-muted" role="status">Loading security events…</p>
      ) : (
        <>
          <ul className="ov-list">
            {summary.signals.map((signal) => {
              const raised = signal.count >= signal.threshold
              return (
                <li className="ov-list__item" key={signal.key}>
                  <span className="ov-list__text">
                    <span className="ov-list__name">{signal.label}</span>
                    <span className="text-muted">
                      {signal.count} in the last {signal.windowMinutes === 60 ? 'hour' : `${signal.windowMinutes} minutes`} · alert at {signal.threshold}
                    </span>
                  </span>
                  <Badge tone={raised ? 'error' : 'success'}>{raised ? 'Review now' : 'Normal'}</Badge>
                </li>
              )
            })}
          </ul>
          {summary.recent.length === 0 ? (
            <p className="text-muted">No security events yet.</p>
          ) : (
            <ol className="ov-list" aria-label="Latest security events">
              {summary.recent.slice(0, 6).map((event) => (
                <li className="ov-list__item" key={event.id}>
                  <span className="ov-list__text">
                    <span className="ov-list__name">{eventLabel(event)}</span>
                    <span className="text-muted">{formatDateTime(event.occurredAt)}{event.ipPrefix ? ` · ${event.ipPrefix}` : ''}</span>
                  </span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </Card>
  )
}

function OverviewPage() {
  const { admin } = useAuth()
  const navigate = useNavigate()
  const firstName = admin.name.trim().split(/\s+/)[0]
  const [overview, setOverview] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    getOverview({ signal: controller.signal }).then(setOverview, () => !controller.signal.aborted && setOverview(false))
    return () => controller.abort()
  }, [])
  // Inventory from the server: Restock needed counts out-of-stock variants
  // (SKUs, never products); the alerts list is Inventory's own "Low or out of
  // stock" view (low first). Rows and "View all" open Inventory in the app
  // (buttons: no address on hover).
  const inventory = useInventoryOverview()
  const newOrders = overview?.orderCounts.pendingConfirmation ?? '—'
  const confirmed = overview?.orderCounts.confirmed ?? '—'
  const revenue = overview?.revenue.current.revenueCents ?? 0
  const reversed = overview?.revenue.current.reversedCents ?? 0
  const moneySeries = overview?.revenue.series ?? []
  const top = overview?.revenue.topProducts?.slice(0, 5) ?? []
  const orders = overview?.recentOrders ?? []

  return (
    <div className="admin-page">
      <section className="ov-welcome" aria-labelledby="ov-title">
        <div className="ov-welcome__text">
          <h1 className="admin-title ov-welcome__title" id="ov-title">
            Welcome back, {firstName}
          </h1>
          <p className="text-muted">Here’s a quick overview of your store.</p>
        </div>
      </section>

      <section aria-labelledby="ov-stats-title">
        <h2 className="visually-hidden" id="ov-stats-title">
          Store at a glance
        </h2>
        <ul className="admin-stats">
          <StatCard icon="orders" label="New orders" value={newOrders} to="/admin/orders?status=pending_confirmation">
            Waiting for your review
          </StatCard>
          <StatCard icon="truck" label="Orders in progress" value={confirmed} to="/admin/orders?status=in_progress">
            {confirmed} confirmed {confirmed === 1 ? 'order' : 'orders'}
          </StatCard>
          {/* Restock needed: Inventory's Out of stock rows (variants at 0), from the same live stock. */}
          <StatCard icon="inventory" label="Restock needed" value={inventory.summary?.restockNeeded ?? '—'} to="/admin/inventory?status=out_of_stock">
            Out-of-stock variants
          </StatCard>
          <StatCard
            icon="revenue"
            label="Total revenue"
            value={formatPrice(revenue)}
            series={moneySeries.map(({ value }) => value)}
            to="/admin/revenue"
          >
            {overview && <Trend current={revenue} previous={overview.revenue.previous.revenueCents} />}
          </StatCard>
        </ul>
      </section>

      <div className="ov-grid">
        <div className="ov-column">
          <Card
            title="Recent orders"
            action={
              <Link className="admin-card__link" to="/admin/orders">
                View all
              </Link>
            }
          >
            <OrdersTable orders={orders.slice(0, 5)} caption="Recent orders" />
          </Card>

          <Card title="Revenue overview" action={<p className="admin-card__note">Last 30 days</p>}>
            <div className="ov-revenue">
              <div className="ov-revenue__total">
                <p className="admin-figure">{formatPrice(revenue)}</p>
                <p className="text-muted">Paid by COD as orders go out, or via Whish</p>
                {overview && <Trend current={revenue} previous={overview.revenue.previous.revenueCents} />}
              </div>
              <Donut
                label={`Payments, last 30 days: ${formatPrice(revenue)} paid by COD or Whish, ${formatPrice(reversed)} COD reversed after failed deliveries`}
                center={
                  <>
                    <strong>{formatPrice(revenue)}</strong>
                    <span>Revenue</span>
                  </>
                }
                parts={[
                  { label: STATUS.paid.label, value: revenue, color: '--color-success' },
                  { label: STATUS.reversed.label, value: reversed, color: '--color-error' },
                ]}
              />
            </div>
            <BarChart data={moneySeries.map((item) => ({ ...item, date: new Date(item.date) }))} label="Revenue per day, last 30 days" />
          </Card>
        </div>

        <div className="ov-column">
          <Card
            title="Inventory alerts"
            action={
              <button className="admin-card__link" type="button" onClick={() => navigate('/admin/inventory?status=alerts')}>
                View all<span className="visually-hidden"> low and out of stock</span>
              </button>
            }
          >
            {inventory.status === 'error' ? (
              <p role="alert">Inventory alerts couldn’t be loaded.</p>
            ) : !inventory.alerts ? (
              <p className="text-muted" role="status">Loading inventory…</p>
            ) : inventory.alerts.length === 0 ? (
              <p className="text-muted">No variant is low or out of stock.</p>
            ) : (
              <ul className="ov-list">
                {inventory.alerts.map((row) => (
                  <li key={row.variantId}>
                    <button
                      className="ov-list__item ov-list__button"
                      type="button"
                      onClick={() => navigate(`/admin/inventory?q=${encodeURIComponent(row.sku)}`)}
                    >
                      <Thumb image={row.image ? { src: row.image.url } : null} />
                      <span className="ov-list__text">
                        <span className="ov-list__name">{productName({ name: row.productName })}</span>
                        <span className="text-muted">
                          {row.options ? `${row.options} · ` : ''}{row.available === 0 ? 'none available' : `${row.available} available`}
                        </span>
                      </span>
                      <StatusBadge status={row.stockState} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <SecurityCard />

          {/* Informational: units from the order lines of the last 30 days
              (cancelled orders and failed deliveries left out), most first. Not links. */}
          <Card title="Top selling products" action={<p className="admin-card__note">Last 30 days</p>}>
            {top.length === 0 ? (
              <p className="text-muted">No sales in the last 30 days.</p>
            ) : (
              <ol className="ov-list">
                {top.map((product, index) => (
                  <li className="ov-list__item" key={product.productId ?? `deleted-${index}`}>
                    <span className="ov-rank" aria-hidden="true">
                      {index + 1}
                    </span>
                    <Thumb image={product.image} />
                    <span className="ov-list__name">{product.name}</span>
                    <span className="ov-list__value">
                      {product.sold} {product.sold === 1 ? 'unit' : 'units'} sold
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
      </div>
    </div>
  )
}

export default OverviewPage
