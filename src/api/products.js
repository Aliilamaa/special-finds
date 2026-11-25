import { useEffect, useState, useSyncExternalStore } from 'react'
import { apiRequest } from './client.js'

const params = (filters) => {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) if (value !== '' && value != null) query.set(key, value)
  return query.toString()
}

// Storefront (public, read-only). authFailure: false, so a failure never sends a shopper to Admin login.

/** `query`: { category, brand, sort, search }; empty values are left out. */
export const getStorefrontProducts = (query = {}, { signal } = {}) => {
  const search = params(query)
  return apiRequest(`/storefront/products${search ? `?${search}` : ''}`, { signal, authFailure: false })
}

export const getStorefrontProductBySlug = (slug, { signal } = {}) =>
  apiRequest(`/storefront/products/${encodeURIComponent(slug)}`, { signal, authFailure: false }).then(({ product }) => product)

/**
 * Runs `load(signal)` and reports its outcome to `settle`, unless the returned
 * cancel ran first: a newer request cancels the older one, so a slow older
 * response can never overwrite a newer one.
 */
export function startLatest(load, settle) {
  const controller = new AbortController()
  load(controller.signal).then(
    (data) => controller.signal.aborted || settle({ status: 'ready', data, error: null }),
    (error) => controller.signal.aborted || settle({ status: 'error', data: null, error }),
  )
  return () => controller.abort()
}

/**
 * The latest request for `key` (null = not yet); `load(signal)` must depend on
 * nothing but `key`. `previous` is the last successful answer for any key:
 * only for keeping a layout steady while the next loads, never as results.
 */
function useLatest(key, load) {
  const [state, setState] = useState({ key: null })
  const [attempt, setAttempt] = useState(0)
  useEffect(
    () => (key == null ? undefined : startLatest(load, (result) => setState({ key, ...result }))),
    [key, attempt], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const current = state.key === key ? state : { status: 'loading', data: null, error: null }
  return {
    ...current,
    previous: state.status === 'ready' ? state.data : null,
    retry() {
      setState({ key: null })
      setAttempt((count) => count + 1)
    },
  }
}

/**
 * Shop: products for `query`, or null to wait. The unfiltered list is the shared one Home and the
 * cart already hold, so Shop neither fetches it twice nor waits for it again on each visit.
 */
export function useStorefrontProducts(query) {
  const key = query && params(query)
  const shared = usePublicProducts()
  const latest = useLatest(key === '' ? null : key, (signal) => getStorefrontProducts(query, { signal }))
  if (key !== '') return latest
  // Data already shown stays shown while a background refresh runs (or fails).
  const status = shared.data ? 'ready' : shared.status === 'error' ? 'error' : 'loading'
  return {
    status, data: shared.data, error: shared.data ? null : shared.error, previous: shared.data,
    retry: () => loadPublicProducts({ force: true }).catch(() => {}),
  }
}

/** Product page: the product for `slug`. */
export const useStorefrontProduct = (slug) =>
  useLatest(slug, (signal) => getStorefrontProductBySlug(slug, { signal }))

// The one public product list that Home (Best Sellers, KD Recommendations) and
// the cart's KD picks read, so both always show the same products.
let listSnapshot = { status: 'idle', data: null, error: null }
let listRequest = null
let listVersion = 0
const listListeners = new Set()
const setListSnapshot = (next) => {
  listSnapshot = next
  listListeners.forEach((listener) => listener())
}

export function loadPublicProducts({ force = false } = {}) {
  if (listRequest) return listRequest
  if (!force && listSnapshot.status === 'ready') return Promise.resolve(listSnapshot.data)
  setListSnapshot({ ...listSnapshot, status: 'loading', error: null })
  const version = listVersion
  const request = getStorefrontProducts()
    .then((data) => {
      if (version === listVersion) setListSnapshot({ status: 'ready', data, error: null })
      return data
    })
    .catch((error) => {
      // A failed refresh keeps what was already shown; with nothing yet, the page shows the error.
      if (version === listVersion) setListSnapshot({ status: 'error', data: listSnapshot.data, error })
      throw error
    })
    .finally(() => {
      if (listRequest === request) listRequest = null
    })
  listRequest = request
  return request
}

export function usePublicProducts() {
  const snapshot = useSyncExternalStore(
    (listener) => {
      listListeners.add(listener)
      return () => listListeners.delete(listener)
    },
    () => listSnapshot,
  )
  useEffect(() => {
    if (snapshot.status === 'idle') loadPublicProducts().catch(() => {})
  }, [snapshot.status])
  return snapshot
}

export function resetPublicProductsForTests() {
  listVersion += 1
  listRequest = null
  listSnapshot = { status: 'idle', data: null, error: null }
}

function invalidatePublicProducts() {
  listVersion += 1
  listRequest = null
  setListSnapshot({ status: 'idle', data: null, error: null })
}

export const getAdminProducts = (filters) => apiRequest(`/admin/products?${params(filters)}`)
export const getAdminProduct = (id) => apiRequest(`/admin/products/${id}`).then(({ product }) => product)
export const getAdminProductByCreationKey = (key) => apiRequest(`/admin/products/creation/${key}`).then(({ product }) => product)
export const createAdminProduct = (product, creationKey) => apiRequest('/admin/products', { method: 'POST', headers: { 'Idempotency-Key': creationKey }, body: product }).then(({ product: saved }) => { invalidatePublicProducts(); return saved })
export const saveAdminProduct = (id, product) => apiRequest(`/admin/products/${id}`, { method: 'PUT', body: product }).then(({ product: saved }) => { invalidatePublicProducts(); return saved })
export const openProductSaveOperation = (key, details) => apiRequest(`/admin/product-save-operations/${key}`, { method: 'PUT', body: details })
export const getProductSaveOperation = (key) => apiRequest(`/admin/product-save-operations/${key}`).then((result) => {
  if (result.operation?.state === 'completed') invalidatePublicProducts()
  return result
})
export const uploadProductSaveImage = (operationKey, image) => apiRequest(`/admin/product-save-operations/${operationKey}/media/${image.clientImageKey}`, {
  method: 'PUT', headers: { 'Content-Type': image.file.type, 'X-File-Name': image.file.name }, rawBody: image.file,
})
export const commitProductSaveOperation = (key, product) => apiRequest(`/admin/product-save-operations/${key}/commit`, { method: 'POST', body: { product } }).then(({ product: saved }) => { invalidatePublicProducts(); return saved })
export const rebaseProductSaveOperation = (key, expectedRevision) => apiRequest(`/admin/product-save-operations/${key}/rebase`, { method: 'PATCH', body: { expectedRevision } })
export const setAdminProductStatus = (id, status) => apiRequest(`/admin/products/${id}/status`, { method: 'PATCH', body: { status } }).then(({ product }) => { invalidatePublicProducts(); return product })
export const deleteAdminProduct = (id) => apiRequest(`/admin/products/${id}`, { method: 'DELETE' }).then(() => { invalidatePublicProducts() })

export function productForEditor(product) {
  const media = product.media.map((item) => ({
    associationId: item.id, key: item.key, id: item.key, mediaFileId: item.mediaId, src: item.src,
    alt: item.description, fileName: item.fileName,
  }))
  const values = new Map(product.options.flatMap((option) => option.values.map((value) => [value.id, value])))
  const options = product.options.map((option) => ({
    databaseId: option.id, id: option.key, name: option.name, active: option.isActive,
    values: option.values.map((value) => ({ databaseId: value.id, key: value.key, label: value.label, active: value.isActive, adjustmentCents: value.priceAdjustmentCents, imageId: value.media?.key ?? '' })),
  }))
  const variant = (item) => ({
    databaseId: item.id, id: item.valueIds.map((valueId) => values.get(valueId)?.key).filter(Boolean).join('/') || 'default',
    options: Object.fromEntries(item.valueIds.map((valueId) => {
      const value = values.get(valueId)
      const option = product.options.find((entry) => entry.values.some(({ id }) => id === valueId))
      return [option?.key ?? valueId, value?.label ?? valueId]
    })),
    sku: item.sku ?? undefined, priceCents: item.priceOverrideCents,
    salePriceCents: item.salePriceOverrideCents, stock: item.onHand ?? 0,
    stockUnset: item.onHand == null, stockBaseline: item.onHand, reserved: item.reserved, available: item.available,
    imageId: item.media?.key, lowStockThreshold: item.threshold,
  })
  return {
    id: product.id, slug: product.slug, revision: product.revision, status: product.status, name: product.name,
    sku: product.productSku, description: product.description,
    brand: product.brand?.name ?? '', brandSlug: product.brand?.slug ?? '', brandId: product.brand?.id ?? null,
    category: product.category?.slug ?? '', categoryId: product.category?.id ?? null,
    basePriceCents: product.basePriceCents, baseSaleCents: product.salePriceCents,
    images: product.media.filter(({ isActive }) => isActive).map((item) => media.find(({ associationId }) => associationId === item.id)),
    archivedImages: product.media.filter(({ isActive }) => !isActive).map((item) => media.find(({ associationId }) => associationId === item.id)),
    isBestSeller: product.isBestSeller, isKdRecommendation: product.isKdRecommendation,
    kdRecommendationOrder: product.kdRecommendationOrder, optionSetup: options,
    optionGroups: options.filter(({ active }) => active).map((option) => ({ id: option.id, name: option.name, values: option.values.filter(({ active }) => active).map(({ label }) => label) })),
    variants: product.variants.filter(({ isActive }) => isActive).map(variant),
    archivedVariants: product.variants.filter(({ isActive }) => !isActive).map(variant),
  }
}

export function productPayload(product, catalog, acknowledgeStockBelowReserved = false) {
  const media = [...product.images.map((item, index) => ({ item, index, isActive: true })), ...product.archivedImages.map((item, index) => ({ item, index, isActive: false }))]
  const activeMediaKeys = new Set(media.filter(({ isActive }) => isActive).map(({ item }) => item.id))
  const optionValues = new Map(product.optionSetup.flatMap((option) => option.values.map((value) => [`${option.id}:${value.label}`, value])))
  const variantPayload = (variant, isActive) => ({
    id: variant.databaseId ?? null, key: variant.id,
    valueKeys: Object.entries(variant.options).map(([optionId, label]) => optionValues.get(`${optionId}:${label}`)?.key).filter(Boolean),
    sku: variant.sku ?? null,
    priceOverrideCents: variant.priceOverrideCents ?? null, salePriceOverrideCents: variant.salePriceOverrideCents ?? null,
    onHand: variant.stockUnset ? null : variant.stock,
    // A saved variant: the stock the editor loaded, and no threshold (Inventory owns it).
    ...(variant.expectedOnHand !== undefined ? { expectedOnHand: variant.expectedOnHand } : { threshold: variant.lowStockThreshold ?? null }),
    mediaKey: variant.imageId ?? null, isActive,
  })
  return {
    name: product.name || null, description: product.description ?? null,
    productSku: product.sku || null,
    categoryId: (function find(nodes) { for (const node of nodes) { if (node.slug === product.category) return node.id; const child = find(node.children ?? []); if (child) return child } return null })(catalog.categories) ?? product.categoryId ?? null,
    brandId: catalog.brands.find(({ slug }) => slug === product.brandSlug)?.id ?? product.brandId ?? null,
    basePriceCents: product.basePriceCents, salePriceCents: product.baseSaleCents,
    isBestSeller: product.isBestSeller, isKdRecommendation: product.isKdRecommendation,
    kdRecommendationOrder: product.isKdRecommendation ? product.kdRecommendationOrder : null,
    media: media.map(({ item, index, isActive }) => ({ id: item.associationId ?? null, key: item.id, mediaId: item.stagedImageKey ? null : item.mediaFileId ?? item.id, ...(item.stagedImageKey && { stagedImageKey: item.stagedImageKey }), position: index + 1, isActive, description: item.alt || null })),
    options: product.optionSetup.map((option, index) => ({ id: option.databaseId ?? null, key: option.id, name: option.name, position: index + 1, isActive: option.active, values: option.values.map((value, valueIndex) => ({ id: value.databaseId ?? null, key: value.key ?? `${option.id}:${value.label}`, label: value.label, position: valueIndex + 1, isActive: value.active, priceAdjustmentCents: value.adjustmentCents, mediaKey: activeMediaKeys.has(value.imageId) ? value.imageId : null })) })),
    variants: [...product.variants.map((item) => variantPayload(item, true)), ...(product.archivedVariants ?? []).map((item) => variantPayload(item, false))],
    acknowledgeStockBelowReserved,
  }
}
