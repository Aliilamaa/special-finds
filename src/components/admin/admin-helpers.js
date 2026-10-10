import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'

// Admin helpers that are not components (kept apart so Fast Refresh can
// update AdminUI.jsx in place).

/**
 * The one status vocabulary for all of Admin: every pill reads its words and
 * its tone from here, so the same state never wears two colours. Five tones,
 * by meaning: success = done or available, info = on its way, warning = needs
 * attention, error = failed or sold out, neutral = closed or hidden.
 */
export const STATUS = {
  active: { label: 'Active', tone: 'success' },
  draft: { label: 'Draft', tone: 'info' },
  archived: { label: 'Archived', tone: 'neutral' },
  in_stock: { label: 'In stock', tone: 'success' },
  low_stock: { label: 'Low stock', tone: 'warning' },
  out_of_stock: { label: 'Out of stock', tone: 'error' },
  // Orders.
  pending_confirmation: { label: 'Pending confirmation', tone: 'warning' },
  confirmed: { label: 'Confirmed', tone: 'info' },
  out_for_delivery: { label: 'Out for delivery', tone: 'success' },
  delivery_failed: { label: 'Delivery failed', tone: 'error' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  // Order email delivery.
  pending: { label: 'Pending', tone: 'neutral' },
  processing: { label: 'Sending', tone: 'info' },
  sent: { label: 'Sent', tone: 'success' },
  failed: { label: 'Failed', tone: 'error' },
  // Money, read from the order's status (never an order status of its own): out for delivery is paid,
  // a failed delivery reverses it.
  paid: { label: 'Paid', tone: 'success' },
  reversed: { label: 'Reversed', tone: 'error' },
}

// Admin reads times on a 12-hour clock ("2:43 PM") everywhere.
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })
const LONG_DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })
const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

/** "2 Oct, 2:43 PM". */
/** Stock state from Available (the server's own rule; for previews). No threshold: never Low stock. */
export const stockStatus = (available, threshold) =>
  available <= 0 ? 'out_of_stock' : threshold != null && available <= threshold ? 'low_stock' : 'in_stock'

export const formatWhen = (iso) => `${DAY.format(new Date(iso))}, ${TIME.format(new Date(iso))}`

/** "2 October 2026, 2:43 PM". */
export const formatDateTime = (iso) => `${LONG_DAY.format(new Date(iso))}, ${TIME.format(new Date(iso))}`

/** "2 Oct". */
export const formatDay = (date) => DAY.format(date)

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** "Just now", "5 minutes ago", "Yesterday", "3 days ago"; past a week, "2 Oct, 2:43 PM". */
export function formatAgo(iso, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(iso)) / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes >= 7 * 24 * 60) return formatWhen(iso)
  const [value, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 24 * 60 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day']
  const text = RELATIVE.format(-value, unit)
  return text[0].toUpperCase() + text.slice(1)
}

/**
 * A list filter kept in the address (?key=value, replaced as it changes), so a
 * link can open the list filtered and coming back finds it as it was. The
 * fallback value stays out of the address.
 */
export function useQueryParam(key, fallback = '') {
  const [params, setParams] = useSearchParams()
  function set(value) {
    // From the address itself: two quick changes in a row must both survive,
    // even before the router has rendered the first.
    const next = new URLSearchParams(window.location.search)
    if (value && value !== fallback) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  return [params.get(key) ?? fallback, set]
}

/** Ten rows a page; back to page 1 whenever `key` (the filters) changes. */
export function usePaged(rows, key, size = 10) {
  const [state, setState] = useState({ key, page: 1 })
  if (state.key !== key) setState({ key, page: 1 })
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const page = Math.min(state.key === key ? state.page : 1, pages)
  const start = (page - 1) * size
  return {
    page,
    pages,
    total: rows.length,
    from: rows.length ? start + 1 : 0,
    to: Math.min(start + size, rows.length),
    rows: rows.slice(start, start + size),
    setPage: (next) => setState({ key, page: next }),
  }
}
