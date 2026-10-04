import { Link, NavLink } from 'react-router-dom'
import logoUrl from '../../assets/special-finds-logo.png'
import { ADMIN_NAV } from '../../data/admin-navigation.js'
import { MOCK_ORDERS } from '../../data/mock-admin.js'
import { Icon } from './AdminIcons.jsx'

const AWAITING = MOCK_ORDERS.filter((order) => order.status === 'reserved').length

const linkClass = ({ isActive }) => (isActive ? 'admin-nav__link is-active' : 'admin-nav__link')

/** The grouped links, shared by the desktop sidebar and the phone/tablet drawer. */
export function AdminNav() {
  return (
    <nav className="admin-nav" aria-label="Admin">
      {ADMIN_NAV.map((group, index) => (
        <div className="admin-nav__group" key={group.label ?? index}>
          {/* The list carries the group name; the visible label is not read twice. */}
          {group.label && (
            <p className="admin-nav__label" aria-hidden="true">
              {group.label}
            </p>
          )}
          <ul className="admin-nav__list" aria-label={group.label}>
            {group.links.map((link) => (
              <li key={link.to}>
                <NavLink className={linkClass} to={link.to} end={link.end}>
                  <Icon name={link.icon} />
                  <span>{link.label}</span>
                  {link.to === '/admin/orders' && AWAITING > 0 && (
                    <span className="admin-nav__count">
                      <span className="visually-hidden">, </span>
                      {AWAITING}
                      <span className="visually-hidden"> awaiting confirmation</span>
                    </span>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

/* ponytail: no sign-in exists yet, so Logout simply leaves Admin for the
   storefront; it signs out once authentication is built. */
export function LogoutLink() {
  return (
    <div className="admin-side__foot">
      <Link className="admin-nav__link" to="/">
        <Icon name="logout" />
        <span>Logout</span>
      </Link>
    </div>
  )
}

/** The dusty-rose sidebar: the white logo, the grouped links, Logout at the foot. */
function AdminSidebar() {
  return (
    <div className="admin-side">
      <Link className="admin-side__brand" to="/admin">
        <img src={logoUrl} alt="Special Finds Admin" width="1200" height="286" />
      </Link>
      <AdminNav />
      <LogoutLink />
    </div>
  )
}

export default AdminSidebar
