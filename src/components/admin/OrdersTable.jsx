import { Link, useNavigate } from 'react-router-dom'
import { formatOrderNumber } from '../../orders/orders.js'
import { formatPrice } from '../../utils/money.js'
import { Icon } from './AdminIcons.jsx'
import { EmptyRow, StatusBadge, TableScroll } from './AdminUI.jsx'
import { formatWhen } from './admin-helpers.js'

const shortName = (name) => { const [first, last] = name.split(/\s+/); return last ? `${first} ${last[0]}.` : first }
const formatPayment = (order) => order.paymentStatus === 'paid' ? `Paid · ${order.paymentMethod === 'whish' ? 'Whish' : 'COD'}` : 'Unpaid'
const orderHref = (order) => `/admin/orders?order=${order.id}`

export default function OrdersTable({ orders, caption, replace = false, empty }) {
  const navigate = useNavigate()
  return <TableScroll label={caption}><table className="admin-table"><caption className="visually-hidden">{caption}</caption>
    <thead><tr><th scope="col">Order</th><th scope="col">Customer</th><th scope="col" className="is-num">Items</th><th scope="col" className="is-num">Total</th><th scope="col">Payment</th><th scope="col">Status</th><th scope="col">Date</th><th scope="col" className="is-action">Actions</th></tr></thead>
    <tbody>{orders.length === 0 ? <EmptyRow colSpan={8}>{empty}</EmptyRow> : orders.map((order) => {
      const to = orderHref(order); const number = formatOrderNumber(order.number)
      return <tr key={order.id} className="is-clickable" onClick={(event) => !event.target.closest('a, button, input') && navigate(to, { replace })}>
        <th scope="row"><Link className="admin-ref" to={to} replace={replace}>{number}</Link></th><td>{shortName(order.contact.name)}</td><td className="is-num">{order.itemCount}</td><td className="is-num">{formatPrice(order.totalCents)}</td><td className={order.paymentStatus === 'paid' ? undefined : 'text-muted'}>{formatPayment(order)}</td><td><StatusBadge status={order.status} /></td><td><time dateTime={order.placedAt}>{formatWhen(order.placedAt)}</time></td><td className="is-action"><Link className="admin-row-action" to={to} replace={replace} aria-label={`View order ${number}`}><Icon name="view" /></Link></td>
      </tr>
    })}</tbody>
  </table></TableScroll>
}
