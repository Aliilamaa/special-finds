import { useEffect, useSyncExternalStore } from 'react'
import { apiRequest } from './client.js'
import { invalidatePublicStorefront } from './store-content.js'

const brandForUi = (brand) => ({
  ...brand,
  logo: brand.logo ? { ...brand.logo, src: brand.logo.url } : null,
})

/** Temporary read-only bridge: mock Products keep Brand slugs until Product migration. */
export function productsWithBrands(products, brands) {
  const names = new Map(brands.map((brand) => [brand.slug, brand.name]))
  return products.map((product) => {
    const name = names.get(product.brandSlug)
    return name && name !== product.brand ? { ...product, brand: name } : product
  })
}

export const getAdminBrands = ({ signal } = {}) =>
  apiRequest('/admin/brands', { signal }).then((result) => ({
    ...result,
    brands: result.brands.map(brandForUi),
  }))

let snapshot = { status: 'idle', data: null, error: null }
let request = null
const listeners = new Set()
const notify = () => listeners.forEach((listener) => listener())
const setSnapshot = (next) => {
  snapshot = next
  notify()
}

export function loadAdminBrands({ force = false } = {}) {
  if (request) return request
  if (!force && snapshot.status === 'ready') return Promise.resolve(snapshot.data)
  setSnapshot({ ...snapshot, status: 'loading', error: null })
  request = getAdminBrands()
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

export function useAdminBrands() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => snapshot,
  )
  useEffect(() => {
    if (current.status === 'idle') loadAdminBrands().catch(() => {})
  }, [current.status])
  return current
}

async function refreshAfterMutation(result) {
  invalidatePublicStorefront()
  await loadAdminBrands({ force: true }).catch(() => {})
  return result
}

export const createAdminBrand = (values) =>
  apiRequest('/admin/brands', { method: 'POST', body: values })
    .then(({ brand }) => refreshAfterMutation(brandForUi(brand)))

export const updateAdminBrand = (id, values) =>
  apiRequest(`/admin/brands/${id}`, { method: 'PUT', body: values })
    .then(({ brand }) => refreshAfterMutation(brandForUi(brand)))

export const setAdminBrandStatus = (id, status) =>
  apiRequest(`/admin/brands/${id}/status`, { method: 'PATCH', body: { status } })
    .then(({ brand }) => refreshAfterMutation(brandForUi(brand)))

export const deleteAdminBrand = (id) =>
  apiRequest(`/admin/brands/${id}`, { method: 'DELETE' })
    .then(() => refreshAfterMutation())

export function publicBrandsForCatalog(data) {
  return (data?.brands ?? []).map(brandForUi)
}

export function resetAdminBrandsForTests() {
  request = null
  snapshot = { status: 'idle', data: null, error: null }
}
