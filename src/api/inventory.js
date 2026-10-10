import { apiRequest } from './client.js'

// Admin Inventory: one row per active Variant (SKU). On hand is the one stock;
// Reserved and Available are derived on the server and never edited here.

const params = (filters) => {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) if (value !== '' && value != null) query.set(key, value)
  return query.toString()
}

/** `filters`: { page, pageSize, search, category, status } → { items, pagination, counts }. */
export const getInventory = (filters, { signal } = {}) => apiRequest(`/admin/inventory?${params(filters)}`, { signal })

/** Overview: { restockNeeded (out-of-stock variants), all, inStock, lowStock, outOfStock }. */
export const getInventorySummary = ({ signal } = {}) => apiRequest('/admin/inventory/summary', { signal }).then(({ summary }) => summary)

export const getStockMovements = (variantId, { page = 1, pageSize = 50 } = {}, { signal } = {}) =>
  apiRequest(`/admin/inventory/${variantId}/movements?${params({ page, pageSize })}`, { signal })

/** `adjustment`: { delta (signed whole number), reason, note?, acknowledgeStockBelowReserved? } → the updated row. */
export const adjustInventory = (variantId, adjustment) =>
  apiRequest(`/admin/inventory/${variantId}/adjustments`, { method: 'POST', body: adjustment }).then(({ item }) => item)

/** `threshold`: a whole number from 0, or null for none → the updated row. */
export const setInventoryThreshold = (variantId, threshold) =>
  apiRequest(`/admin/inventory/${variantId}/threshold`, { method: 'PATCH', body: { threshold } }).then(({ item }) => item)
