import { useEffect, useSyncExternalStore } from 'react'
import { apiRequest } from './client.js'
import { invalidatePublicStorefront } from './store-content.js'

const imageForUi = (image, name) => image
  ? { ...image, src: image.url, alt: image.alt ?? name }
  : null

export const categoryTreeForUi = (nodes = []) => nodes.map((node) => ({
  ...node,
  image: imageForUi(node.image, node.name),
  children: categoryTreeForUi(node.children),
}))

export const getAdminCategories = ({ signal } = {}) =>
  apiRequest('/admin/categories', { signal }).then((result) => ({
    ...result,
    categories: categoryTreeForUi(result.categories),
  }))

let snapshot = { status: 'idle', data: null, error: null }
let request = null
const listeners = new Set()
const notify = () => listeners.forEach((listener) => listener())
const setSnapshot = (next) => {
  snapshot = next
  notify()
}

export function loadAdminCategories({ force = false } = {}) {
  if (request) return request
  if (!force && snapshot.status === 'ready') return Promise.resolve(snapshot.data)
  setSnapshot({ ...snapshot, status: 'loading', error: null })
  request = getAdminCategories()
    .then((data) => {
      setSnapshot({ status: 'ready', data, error: null })
      return data
    })
    .catch((error) => {
      setSnapshot({ status: 'error', data: null, error })
      throw error
    })
    .finally(() => {
      request = null
    })
  return request
}

export function useAdminCategories() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => snapshot,
  )
  useEffect(() => {
    if (current.status === 'idle') loadAdminCategories().catch(() => {})
  }, [current.status])
  return current
}

async function refreshAfterMutation(result) {
  invalidatePublicStorefront()
  await loadAdminCategories({ force: true }).catch(() => {})
  return result
}

export const createAdminCategory = (values) =>
  apiRequest('/admin/categories', { method: 'POST', body: values })
    .then(({ category }) => refreshAfterMutation(category))

export const updateAdminCategory = (id, values) =>
  apiRequest(`/admin/categories/${id}`, { method: 'PUT', body: values })
    .then(({ category }) => refreshAfterMutation(category))

export const setAdminCategoryStatus = (id, status) =>
  apiRequest(`/admin/categories/${id}/status`, { method: 'PATCH', body: { status } })
    .then(({ category }) => refreshAfterMutation(category))

export const deleteAdminCategory = (id) =>
  apiRequest(`/admin/categories/${id}`, { method: 'DELETE' })
    .then(() => refreshAfterMutation())

export function publicCategoriesForCatalog(data) {
  return categoryTreeForUi(data?.categories)
}

export function resetAdminCategoriesForTests() {
  request = null
  snapshot = { status: 'idle', data: null, error: null }
}
