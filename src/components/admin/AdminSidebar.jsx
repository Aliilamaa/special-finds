import { useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import logoUrl from '../../assets/special-finds-logo.png'
import { useAuth } from '../../auth/auth-context.js'
import { ADMIN_NAV, adminNavGroupForPath } from '../../data/admin-navigation.js'
import { Icon } from './AdminIcons.jsx'

const linkClass = ({ isActive }) => (isActive ? 'admin-nav__link is-active' : 'admin-nav__link')

/**
 * The grouped links, shared by the desktop sidebar and the phone/tablet
 * drawer. Navigation only: new orders and their unread count belong to the
 * top bar's bell.
 */
export function AdminNav({ collapsible = false }) {
  const { pathname } = useLocation()
  const activeGroup = collapsible ? adminNavGroupForPath(pathname) : null
  const [openGroups, setOpenGroups] = useState(() => (activeGroup ? { [activeGroup]: true } : {}))

  return (
    <nav className={`admin-nav${collapsible ? ' admin-nav--accordion' : ''}`} aria-label="Admin">
      {ADMIN_NAV.map((group, index) => {
        const open = !collapsible || !group.label || Boolean(openGroups[group.label])
        const panelId = group.label ? `admin-mobile-nav-${group.label.toLowerCase()}` : undefined
        const links = (
          <ul className="admin-nav__list" aria-label={group.label}>
            {group.links.map((link) => (
              <li key={link.to}>
                <NavLink className={linkClass} to={link.to} end={link.end}>
                  <Icon name={link.icon} />
                  <span>{link.label}</span>
                </NavLink>
              </li>
            ))}
          </ul>
        )

        return (
          <div className="admin-nav__group" key={group.label ?? index}>
            {group.label && (collapsible ? (
              <button
                className="admin-nav__section"
                type="button"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => setOpenGroups((current) => ({ ...current, [group.label]: !open }))}
              >
                <span>{group.label}</span>
                <Icon name="chevron" size={16} />
              </button>
            ) : (
              /* The list carries the group name; the visible label is not read twice. */
              <p className="admin-nav__label" aria-hidden="true">{group.label}</p>
            ))}
            {collapsible && group.label ? (
              <div
                className={`admin-nav__collapse${open ? ' is-open' : ''}`}
                id={panelId}
                aria-hidden={!open}
              >
                <div className="admin-nav__collapse-inner">{links}</div>
              </div>
            ) : links}
          </div>
        )
      })}
    </nav>
  )
}

export function LogoutLink() {
  const { signOut } = useAuth()
  const navigate = useNavigate()
  const [submitting, setSubmitting] = useState(false)
  const pendingRef = useRef(false)

  async function logout() {
    if (pendingRef.current) return
    pendingRef.current = true
    setSubmitting(true)
    await signOut().catch(() => {})
    navigate('/admin/login', { replace: true })
  }

  return (
    <div className="admin-side__foot">
      <button className="admin-nav__link admin-logout" type="button" disabled={submitting} onClick={logout}>
        <Icon name="logout" />
        <span>{submitting ? 'Signing out…' : 'Logout'}</span>
      </button>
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
