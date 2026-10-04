import { ADMIN } from '../../data/mock-admin.js'
import { Icon } from './AdminIcons.jsx'

const INITIALS = ADMIN.name
  .split(' ')
  .map((part) => part[0])
  .join('')
  .slice(0, 2)

/**
 * The quiet top bar: the navigation toggle (collapses the sidebar on
 * desktop, opens the drawer below 64rem), the notification bell and the one
 * Admin identity. Page titles live in the pages.
 */
function AdminTopbar({ navExpanded, navControls, onToggleNav, unreadCount, onOpenNotifications }) {
  return (
    <header className="admin-topbar">
      <button
        className="admin-icon-button"
        type="button"
        aria-label="Navigation"
        aria-expanded={navExpanded}
        aria-controls={navControls}
        aria-haspopup={navControls ? undefined : 'dialog'}
        onClick={onToggleNav}
      >
        <Icon name="menu" size={22} />
      </button>

      <div className="admin-topbar__actions">
        <button
          className="admin-icon-button"
          type="button"
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications, none unread'}
          aria-haspopup="dialog"
          onClick={onOpenNotifications}
        >
          <Icon name="bell" size={22} />
          {unreadCount > 0 && (
            <span className="admin-bell__count" aria-hidden="true">
              {unreadCount}
            </span>
          )}
        </button>

        {/* Identity only: one Admin account, no account menu yet. */}
        <p className="admin-identity">
          <span className="admin-avatar" aria-hidden="true">
            {INITIALS}
          </span>
          <span className="admin-identity__text">
            <span className="admin-identity__name">{ADMIN.name}</span>
            <span className="admin-identity__role">{ADMIN.role}</span>
          </span>
        </p>
      </div>
    </header>
  )
}

export default AdminTopbar
