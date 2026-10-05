import { Link, useNavigate } from 'react-router-dom'
import welcomeImage from '../../assets/mock/categories/bags.png'
import { Icon } from '../../components/admin/AdminIcons.jsx'
import { BarChart, Card, Donut, StatCard, StatusBadge, Thumb, Trend } from '../../components/admin/AdminUI.jsx'
import { STATUS } from '../../components/admin/admin-helpers.js'
import {
  ADMIN,
  MOCK_ORDERS,
  dailySeries,
  inPeriod,
  inProgress,
  inventoryRows,
  revenueCents,
  soldIn,
  topProducts,
} from '../../data/mock-admin.js'
import { inventoryLink, productName, useCatalog } from '../../data/mock-store.js'
import { formatPrice } from '../../utils/money.js'
import { OrdersTable } from './OrdersPage.jsx'

function OverviewPage() {
  const navigate = useNavigate()
  const { products } = useCatalog()
  const firstName = ADMIN.name.split(' ')[0]

  const newOrders = MOCK_ORDERS.filter((order) => inPeriod(order.placedAt, 30)).length
  const previousOrders = MOCK_ORDERS.filter((order) => inPeriod(order.placedAt, 30, true)).length
  const active = MOCK_ORDERS.filter(inProgress)
  const outForDelivery = active.filter((order) => order.status === 'out_for_delivery').length
  const toCollect = active.reduce((sum, order) => sum + order.totalCents, 0)
  const revenue = revenueCents(30)
  const orderSeries = dailySeries(30, MOCK_ORDERS, (order) => order.placedAt)
  const revenueSeries = dailySeries(30, MOCK_ORDERS, (order) => order.paidAt, (order) => order.totalCents)
  // From the live catalogue, so a stock adjustment shows here at once. Low
  // stock first (still sellable, worth restocking), then sold out. Rows and
  // "View all" open Inventory in the app (buttons: no address on hover).
  const stock = inventoryRows(products)
  const alerts = [...stock.filter((row) => row.status === 'low_stock'), ...stock.filter((row) => row.status === 'out_of_stock')]
  const top = topProducts(soldIn(30)).slice(0, 5)

  return (
    <div className="admin-page">
      <section className="ov-welcome" aria-labelledby="ov-title">
        <div className="ov-welcome__text">
          <h1 className="admin-title ov-welcome__title" id="ov-title">
            Welcome back, <span className="ov-welcome__name">{firstName}</span>
          </h1>
          <p className="text-muted">Here’s a quick overview of your store.</p>
        </div>
        <div className="ov-welcome__art" aria-hidden="true">
          <img src={welcomeImage} alt="" />
        </div>
        <p className="ov-welcome__note" aria-hidden="true">
          Handpicked for you, always <Icon name="heart" size={22} />
        </p>
      </section>

      <section aria-labelledby="ov-stats-title">
        <h2 className="visually-hidden" id="ov-stats-title">
          Store at a glance
        </h2>
        <ul className="admin-stats">
          <StatCard
            icon="orders"
            label="New orders"
            value={newOrders}
            series={orderSeries.map(({ value }) => value)}
            to="/admin/orders?period=30"
          >
            <Trend current={newOrders} previous={previousOrders} />
          </StatCard>
          <StatCard icon="truck" label="Orders in progress" value={active.length} to="/admin/orders?status=in_progress">
            {outForDelivery} out for delivery
          </StatCard>
          <StatCard
            icon="cash"
            label="Pending COD payments"
            value={formatPrice(toCollect)}
            to="/admin/transactions?status=pending"
          >
            To collect from {active.length} {active.length === 1 ? 'order' : 'orders'}
          </StatCard>
          <StatCard
            icon="revenue"
            label="Total revenue"
            value={formatPrice(revenue)}
            series={revenueSeries.map(({ value }) => value)}
            to="/admin/revenue"
          >
            <Trend current={revenue} previous={revenueCents(30, true)} />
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
            <OrdersTable orders={MOCK_ORDERS.slice(0, 5)} caption="Recent orders" />
          </Card>

          <Card title="Revenue overview" action={<p className="admin-card__note">Last 30 days</p>}>
            <div className="ov-revenue">
              <div className="ov-revenue__total">
                <p className="admin-figure">{formatPrice(revenue)}</p>
                <p className="text-muted">Collected on delivery</p>
                <Trend current={revenue} previous={revenueCents(30, true)} />
              </div>
              <Donut
                label={`Cash on Delivery: ${formatPrice(revenue)} collected, ${formatPrice(toCollect)} pending collection`}
                center={
                  <>
                    <strong>{formatPrice(revenue + toCollect)}</strong>
                    <span>COD total</span>
                  </>
                }
                parts={[
                  { label: STATUS.collected.label, value: revenue, color: '--color-success' },
                  { label: STATUS.pending.label, value: toCollect, color: '--color-warning' },
                ]}
              />
            </div>
            <BarChart data={revenueSeries} label="Revenue collected per day, last 30 days" />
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
            {alerts.length === 0 ? (
              <p className="text-muted">No variant is low or out of stock.</p>
            ) : (
              <ul className="ov-list">
                {alerts.slice(0, 5).map((row) => (
                  <li key={row.id}>
                    <button
                      className="ov-list__item ov-list__button"
                      type="button"
                      onClick={() => navigate(inventoryLink(row.product, row.variant))}
                    >
                      <Thumb image={row.product.images?.[0]} />
                      <span className="ov-list__text">
                        <span className="ov-list__name">{productName(row.product)}</span>
                        <span className="text-muted">
                          {row.options} · {row.stock === 0 ? 'none left' : `${row.stock} left`}
                        </span>
                      </span>
                      <StatusBadge status={row.status} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {/* Informational: units from the order lines of the last 30 days
              (denied and failed deliveries left out), most first. Not links. */}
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
