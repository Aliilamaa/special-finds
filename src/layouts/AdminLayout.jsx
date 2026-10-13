import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/auth-context.js'
import { createNotificationSync, deleteNotification, markAllNotificationsRead, setNotificationRead } from '../api/orders.js'
import { adminRealtimeUrl, createAdminRealtime } from '../api/realtime.js'
import { Icon } from '../components/admin/AdminIcons.jsx'
import AdminSidebar, { AdminNav, LogoutLink } from '../components/admin/AdminSidebar.jsx'
import AdminTopbar from '../components/admin/AdminTopbar.jsx'
import { RowMenu } from '../components/admin/AdminUI.jsx'
import { formatAgo, formatWhen } from '../components/admin/admin-helpers.js'
import { Drawer } from '../components/common/Overlays.jsx'
import { dismissToast, useToast } from '../data/mock-store.js'
import '../components/admin/admin-shell.css'

const DESKTOP = '(min-width: 64rem)'
const TOAST_MS = 4500

function useDesktop() {
  return useSyncExternalStore(
    (onChange) => {
      const query = window.matchMedia(DESKTOP)
      query.addEventListener('change', onChange)
      return () => query.removeEventListener('change', onChange)
    },
    () => window.matchMedia(DESKTOP).matches,
  )
}

/** Monday 00:00 of this week, local time: the line between "This week" and "Earlier". */
function weekStart() {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7))
  return date.getTime()
}

/**
 * Order events (new orders), newest first, in the Cosmic Beauty pattern: grouped into This week and
 * Earlier, each a row with its icon (a dot while unread), title, the related Order and how long ago.
 * The row opens the Order (and counts as read); its three-dot menu opens it, marks it read or
 * unread, or dismisses it, after which focus moves to a neighbour.
 */
function NotificationList({ items, filter, onRead, onRemove }) {
  const navigate = useNavigate()
  const listRef = useRef(null)
  if (items == null) return <p className="admin-notes__empty" role="status">Loading notifications…</p>
  const shown = filter === 'unread' ? items.filter((note) => note.unread) : items
  if (shown.length === 0) {
    return <p className="admin-notes__empty">{filter === 'unread' ? 'You have no unread notifications.' : 'You have no notifications yet.'}</p>
  }
  const since = weekStart()
  const groups = [
    ['This week', shown.filter((note) => Date.parse(note.at) >= since)],
    ['Earlier', shown.filter((note) => !(Date.parse(note.at) >= since))],
  ].filter(([, notes]) => notes.length > 0)

  function open(note) {
    onRead(note.id, true)
    if (note.to) navigate(note.to)
  }

  function dismiss(note) {
    const index = shown.indexOf(note)
    const next = shown[index + 1] ?? shown[index - 1]
    onRemove(note.id)
    requestAnimationFrame(() => {
      const target = next && listRef.current?.querySelector(`[data-note="${next.id}"]`)
      ;(target ?? listRef.current?.closest('dialog')?.querySelector('.dialog__close'))?.focus()
    })
  }

  return (
    <div ref={listRef}>
      {groups.map(([label, notes]) => (
        <section className="admin-notes__group" key={label} aria-labelledby={`admin-notes-${label === 'Earlier' ? 'earlier' : 'week'}`}>
          <h3 className="admin-notes__group-label" id={`admin-notes-${label === 'Earlier' ? 'earlier' : 'week'}`}>{label}</h3>
          <ul className="admin-notes">
            {notes.map((note) => (
              <li className={`admin-note${note.unread ? ' is-unread' : ''}`} key={note.id}>
                <span className="admin-note__icon" aria-hidden="true">
                  <Icon name={note.icon} />
                </span>
                <button className="admin-note__main" type="button" data-note={note.id} onClick={() => open(note)}>
                  <span className="admin-note__title">
                    {note.title}
                    {note.unread && <span className="visually-hidden"> (unread)</span>}
                  </span>
                  <span className="admin-note__detail">{note.detail}</span>
                  <time className="admin-note__time" dateTime={note.at} title={formatWhen(note.at)}>
                    {formatAgo(note.at)}
                  </time>
                </button>
                <RowMenu
                  label={`Options for ${note.title}`}
                  items={[
                    ...(note.to ? [{ label: 'View order', icon: 'orders', onSelect: () => open(note) }] : []),
                    note.unread
                      ? { label: 'Mark as read', icon: 'check', onSelect: () => onRead(note.id, true) }
                      : { label: 'Mark as unread', icon: 'bell', onSelect: () => onRead(note.id, false) },
                    { label: 'Dismiss', icon: 'close', onSelect: () => dismiss(note) },
                  ]}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

/**
 * The one toast (after Cosmic Beauty): a floating card at the top right with
 * a green check, the message, Close, and a green line that runs down while it
 * shows; hovering or focusing it pauses the line, and with it the dismissal.
 * Any Admin save calls showToast(); an error toast (a failed save or
 * activation) wears the error ink. A live region speaks the message: politely
 * for success, at once for an error.
 */
function AdminToast() {
  const toast = useToast()
  const [leaving, setLeaving] = useState(null)
  const lineRef = useRef(null)
  const runRef = useRef(null)
  const holdRef = useRef({ hover: false, focus: false })

  // The line is the timer (Web Animations, so it can pause); with reduced
  // motion it stays full while the time still runs out.
  useEffect(() => {
    if (!toast) return undefined
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const run = lineRef.current.animate([{ transform: 'scaleX(1)' }, { transform: `scaleX(${still ? 1 : 0})` }], {
      duration: TOAST_MS,
      easing: 'linear',
      fill: 'forwards',
    })
    runRef.current = run
    run.finished.then(() => setLeaving(toast.id), () => {})
    return () => run.cancel()
  }, [toast])

  function hold(reason, on) {
    holdRef.current[reason] = on
    const run = runRef.current
    if (holdRef.current.hover || holdRef.current.focus) run?.pause()
    else if (run?.playState === 'paused') run.play()
  }

  const error = toast?.tone === 'error'

  return (
    <>
      <p className="visually-hidden" role="status">
        {toast && !error && <span key={toast.id}>{toast.message}</span>}
      </p>
      <p className="visually-hidden" role="alert">
        {error && <span key={toast.id}>{toast.message}</span>}
      </p>
      {toast && (
        <div
          key={toast.id}
          className={`admin-toast${error ? ' is-error' : ''}${leaving === toast.id ? ' is-leaving' : ''}`}
          onMouseEnter={() => hold('hover', true)}
          onMouseLeave={() => hold('hover', false)}
          onFocus={() => hold('focus', true)}
          onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && hold('focus', false)}
          onAnimationEnd={(event) => event.animationName === 'admin-toast-out' && dismissToast(toast.id)}
        >
          <span className="admin-toast__icon">
            <Icon name={error ? 'error' : 'check'} size={18} />
          </span>
          <p className="admin-toast__message">{toast.message}</p>
          <button className="admin-toast__close" type="button" aria-label="Dismiss message" onClick={() => setLeaving(toast.id)}>
            <Icon name="close" size={16} />
          </button>
          <span className="admin-toast__line" ref={lineRef} aria-hidden="true" />
        </div>
      )}
    </>
  )
}

/**
 * The Admin shell: the dusty-rose sidebar (a fixed column from 64rem that the
 * top bar's toggle collapses; a left drawer below it), the top bar with the
 * bell and identity, and the page. The bell is only a trigger (and its unread
 * count): order notifications live in a right drawer, its summary and Mark all
 * as read at the top, each entry with its own three-dot menu. Saves show the
 * toast instead.
 */
function AdminLayout() {
  const { admin } = useAuth()
  const desktop = useDesktop()
  const [collapsed, setCollapsed] = useState(false)
  const [navOpen, setNavOpen] = useState(false)
  const [notificationsOpen, setNotificationsOpen] = useState(false)
  const [noteFilter, setNoteFilter] = useState('all')
  // null until the first read lands: the drawer says Loading, never "no notifications", meanwhile.
  const [notifications, setNotifications] = useState(null)
  const location = useLocation()
  // The server's list is the only truth; the unread count is always derived from it.
  const [sync] = useState(() => createNotificationSync({ apply: setNotifications }))
  const loadNotifications = sync.refresh
  useEffect(() => { sync.refresh() }, [sync])
  // One socket per Admin tab, alive while this protected shell is mounted; it only triggers refetches.
  useEffect(() => {
    const realtime = createAdminRealtime({ url: adminRealtimeUrl(window.location), onInvalidate: sync.refresh })
    realtime.start()
    return () => realtime.stop()
  }, [sync])

  function readNotification(id, read) {
    sync.change((items) => items.map((item) => item.id === id ? { ...item, unread: !read } : item), () => setNotificationRead(id, read))
  }
  function removeNotification(id) {
    sync.change((items) => items.filter((item) => item.id !== id), () => deleteNotification(id))
  }

  // Navigating away never leaves a drawer open behind it (adjusted during
  // render, React's documented pattern, so no stale frame paints).
  const [lastLocationKey, setLastLocationKey] = useState(location.key)
  if (location.key !== lastLocationKey) {
    setLastLocationKey(location.key)
    setNavOpen(false)
    setNotificationsOpen(false)
  }

  const unread = (notifications ?? []).filter((notification) => notification.unread).length

  return (
    <div className={`app-shell admin-shell${collapsed ? ' is-collapsed' : ''}`} data-layout="admin">
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <aside className="admin-sidebar" id="admin-sidebar" aria-label="Sidebar">
        <AdminSidebar />
      </aside>

      <div className="admin-shell__column">
        <AdminTopbar
          admin={admin}
          navExpanded={desktop ? !collapsed : navOpen}
          navControls={desktop ? 'admin-sidebar' : undefined}
          onToggleNav={() => (desktop ? setCollapsed((value) => !value) : setNavOpen(true))}
          unreadCount={unread}
          onOpenNotifications={() => { setNotificationsOpen(true); loadNotifications() }}
        />
        <main className="admin-main" id="main">
          <Outlet />
        </main>
      </div>

      <Drawer
        className="sf-drawer admin-nav-drawer"
        side="left"
        closeOnBackdrop
        open={navOpen && !desktop}
        onClose={() => setNavOpen(false)}
        title="Menu"
      >
        <div className="admin-side admin-side--drawer">
          <AdminNav key={location.pathname} collapsible />
          <LogoutLink />
        </div>
      </Drawer>

      <Drawer
        className="sf-drawer admin-notes-drawer"
        closeOnBackdrop
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        title="Notifications"
      >
        <div className="admin-notes__toolbar" role="group" aria-label="Notification filters">
          {[['all', 'All'], ['unread', 'Unread']].map(([value, label]) => (
            <button key={value} className="admin-notes__tab" type="button" aria-pressed={noteFilter === value} onClick={() => setNoteFilter(value)}>
              {label}
            </button>
          ))}
          {unread > 0 && (
            <button
              className="admin-notes__mark"
              type="button"
              onClick={(event) => {
                // The button leaves with the last unread entry: focus stays in the toolbar.
                event.currentTarget.parentElement.querySelector('[aria-pressed="true"]')?.focus()
                sync.change((items) => items.map((item) => ({ ...item, unread: false })), markAllNotificationsRead)
              }}
            >
              Mark all read
            </button>
          )}
        </div>
        <div className="admin-notes__scroll">
          <NotificationList items={notifications} filter={noteFilter} onRead={readNotification} onRemove={removeNotification} />
        </div>
      </Drawer>

      <AdminToast />
    </div>
  )
}

export default AdminLayout
