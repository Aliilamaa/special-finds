import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { getInventory, getInventorySummary } from '../../api/inventory.js'
import { useAuth } from '../../auth/auth-context.js'
import { BarChart, Card, Donut, StatCard, StatusBadge, Thumb, Trend } from '../../components/admin/AdminUI.jsx'
import { STATUS } from '../../components/admin/admin-helpers.js'
import {
  inProgress,
  revenueCents,
  revenueSeries,
  reversedIn,
  soldIn,
  topProducts,
  totalOf,
  useOrders,
} from '../../data/mock-admin.js'
import { productName } from '../../data/mock-store.js'
import { formatPrice } from '../../utils/money.js'
import { OrdersTable } from './OrdersPage.jsx'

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

function OverviewPage() {
  const { admin } = useAuth()
  const navigate = useNavigate()
  const orders = useOrders()
  const firstName = admin.name.trim().split(/\s+/)[0]

  // New orders: received and waiting for review. In progress: confirmed, not out for delivery yet.
  const newOrders = orders.filter((order) => order.status === 'reserved').length
  const confirmed = orders.filter(inProgress).length
  const revenue = revenueCents(orders, 30)
  const reversed = totalOf(reversedIn(orders, 30))
  const moneySeries = revenueSeries(orders, 30)
  // Inventory from the server: Restock needed counts out-of-stock variants
  // (SKUs, never products); the alerts list is Inventory's own "Low or out of
  // stock" view (low first). Rows and "View all" open Inventory in the app
  // (buttons: no address on hover).
  const inventory = useInventoryOverview()
  const top = topProducts(soldIn(orders, 30)).slice(0, 5)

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
          <StatCard icon="orders" label="New orders" value={newOrders} to="/admin/orders?status=reserved">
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
            <Trend current={revenue} previous={revenueCents(orders, 30, true)} />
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
                <Trend current={revenue} previous={revenueCents(orders, 30, true)} />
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
            <BarChart data={moneySeries} label="Revenue per day, last 30 days" />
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

          {/* Informational: units from the order lines of the last 30 days
              (cancelled orders and failed deliveries left out), most first. Not links. */}
          <Card title="Top selling products" action={<p className="admin-card__note">Last 30 days</p>}>
            {top.length === 0 ? (
              <p className="text-muted">No sales in the last 30 days.</p>
            ) : (
              <ol className="ov-list">
                {top.map((product, index) => (
                  <li className="ov-list__item" key={product.productId}>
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
