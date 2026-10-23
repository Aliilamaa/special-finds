import { apiRequest } from './client.js'

const query = (values) => {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) if (value !== '' && value != null) params.set(key, value)
  return params.toString()
}

export const placeOrder = (body) => apiRequest('/storefront/orders', { method: 'POST', body, authFailure: false }).then(({ order }) => order)
export const trackOrder = (body) => apiRequest('/storefront/track-order', { method: 'POST', body, authFailure: false }).then(({ order }) => order)

export const getOrders = (filters = {}, { signal } = {}) => apiRequest(`/admin/orders?${query(filters)}`, { signal })
export const getOrder = (id, { signal } = {}) => apiRequest(`/admin/orders/${id}`, { signal }).then(({ order }) => order)
export const getOrderEmails = (id, { signal } = {}) => apiRequest(`/admin/orders/${id}/emails`, { signal }).then(({ emails }) => emails)
export const runOrderAction = (id, action) => apiRequest(`/admin/orders/${id}/${action}`, { method: 'POST', body: {} }).then(({ order }) => order)
// Cancel as spam (D10): all Pending or nothing; no customer email.
export const cancelOrdersAsSpam = (orderIds) => apiRequest('/admin/orders/cancel-spam', { method: 'POST', body: { orderIds } })
// The checkout kill switch (security sweep B5.1).
export const setCheckoutPaused = (paused) => apiRequest('/admin/checkout', { method: 'PUT', body: { paused } })

export const getTransactions = (filters = {}, { signal } = {}) => apiRequest(`/admin/finance/transactions?${query(filters)}`, { signal })
export const getRevenue = (days, { signal } = {}) => apiRequest(`/admin/finance/revenue?days=${days}`, { signal })
export const getOverview = ({ signal } = {}) => apiRequest('/admin/overview', { signal })

export const getNotifications = ({ signal } = {}) => apiRequest('/admin/notifications', { signal })
export const setNotificationRead = (id, read) => apiRequest(`/admin/notifications/${id}`, { method: 'PATCH', body: { read } })
export const markAllNotificationsRead = () => apiRequest('/admin/notifications/read-all', { method: 'PATCH', body: {} })
export const deleteNotification = (id) => apiRequest(`/admin/notifications/${id}`, { method: 'DELETE' })

// Bell state comes only from the server. The newest read wins, and a read that overlaps a local
// change (read, delete, mark all) is dropped; the change's own follow-up read lands instead,
// so a realtime refetch can never flash pre-change data.
export function createNotificationSync({ apply, load = () => getNotifications().then(({ items }) => items) }) {
  let version = 0
  let changing = 0
  function refresh() {
    const current = ++version
    return load().then((items) => { if (current === version && changing === 0) apply(items) }, () => {})
  }
  return Object.freeze({
    refresh,
    change(update, request) {
      version += 1
      changing += 1
      apply(update)
      const settle = () => { changing -= 1; return refresh() }
      return Promise.resolve().then(request).then(settle, settle)
    },
  })
}
