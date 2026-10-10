import { useSyncExternalStore } from 'react'
import { productsWithBrands, publicBrandsForCatalog, useAdminBrands } from '../api/brands.js'
import { publicCategoriesForCatalog, useAdminCategories } from '../api/categories.js'
import { usePublicStorefront } from '../api/store-content.js'
import { indexCategories } from '../utils/catalog.js'
import { MOCK_PRODUCTS } from './mock-storefront.js'

// Session mock store (Phase 3): the mock catalogue that Admin's remaining mock
// pages (mock Orders and their Overview figures, the product editor's
// reference checks) read, plus Admin notifications and toasts. Store Details,
// Website Content, Categories, Brands, Products and Inventory (stock, its
// history and thresholds) live behind their APIs; nothing here holds stock.

// An edit to this file (or to the mock data it starts from) reloads the page in
// development: hot-swapping it would leave the old and new copies of these
// stores running side by side, so one part of Admin could publish (a toast, a
// save) where another never reads.
if (import.meta.hot) import.meta.hot.accept(() => window.location.reload())

export function createStore(initial) {
  let value = initial
  const listeners = new Set()
  const subscribe = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return {
    get: () => value,
    set(update) {
      value = update(value)
      listeners.forEach((listener) => listener())
    },
    subscribe,
  }
}

// Notifications -------------------------------------------------------------------------
// The bell's drawer holds order events only (new orders, seeded by mock-admin.js),
// newest first: { id, icon, title, detail, at, unread, to? }. Admin saves show
// a toast instead (below).

const notifications = createStore([])

export const useNotifications = () => useSyncExternalStore(notifications.subscribe, notifications.get)

const newestFirst = (list) => [...list].sort((a, b) => b.at.localeCompare(a.at))

/** Adds entries once each (a module reloaded in development never doubles them). */
export const seedNotifications = (entries) =>
  notifications.set((list) => newestFirst([...list, ...entries.filter((entry) => !list.some((item) => item.id === entry.id))]))

// Toast ---------------------------------------------------------------------------------
// One short message at a time, shown by the Admin shell's toast; a new one
// replaces the last. Every Admin save below confirms with a success toast
// ("Product saved."); a page whose save or check fails sends an error one
// ("Product can't be activated. Fix the highlighted fields.").

const toast = createStore(null)
let toastSeq = 0

export const useToast = () => useSyncExternalStore(toast.subscribe, toast.get)
/** `tone`: 'success' (the default) or 'error'. */
export const showToast = (message, tone = 'success') => toast.set(() => ({ id: ++toastSeq, message, tone }))
export const dismissToast = (id) => toast.set((current) => (current?.id === id ? null : current))

export const setNotificationsUnread = (ids, unread) =>
  notifications.set((list) => list.map((item) => (ids.includes(item.id) ? { ...item, unread } : item)))

export const removeNotification = (id) => notifications.set((list) => list.filter((item) => item.id !== id))

// Catalogue -----------------------------------------------------------------------------

const catalog = createStore({ products: MOCK_PRODUCTS })

/** Admin's mixed temporary catalogue: real Categories/Brands plus remaining mocks. */
export function useCatalog() {
  const state = useSyncExternalStore(catalog.subscribe, catalog.get)
  const brandState = useAdminBrands()
  const categoryState = useAdminCategories()
  const brands = brandState.data?.brands ?? []
  return {
    ...state,
    products: productsWithBrands(state.products, brands),
    brands,
    brandCounts: brandState.data?.counts ?? { all: 0, active: 0, archived: 0 },
    brandStatus: brandState.status,
    brandError: brandState.error,
    categories: categoryState.data?.categories ?? [],
    categoryStatus: categoryState.status,
    categoryError: categoryState.error,
  }
}

/**
 * Live on the storefront. Categories and brands carry `isActive`; products a
 * lifecycle `status` (productLifecycle). Absent means active: the seed data
 * predates both.
 */
export const isActive = (item) => item.isActive !== false && (item.status ?? 'active') === 'active'

/** A product's lifecycle: draft (not shown yet), active (on the storefront) or archived (withdrawn). */
export const productLifecycle = (product) => product.status ?? 'active'

/**
 * The storefront's public Categories and Brands (the backend has already
 * removed archived Category subtrees and archived Brands). `ready` once they
 * are known, or failed to load. Products come from their own public API
 * (api/products.js), never from the mock catalogue above, which only Admin's
 * remaining mock pages still read.
 */
export function useStorefrontCatalog() {
  const publicStorefront = usePublicStorefront()
  const categories = publicCategoriesForCatalog(publicStorefront.data)
  return {
    categories,
    categoryIndex: indexCategories(categories),
    brands: publicBrandsForCatalog(publicStorefront.data),
    ready: publicStorefront.data != null || publicStorefront.status === 'error',
  }
}

// Products ----------------------------------------------------------------------------

// Seed products had no SKUs: they get one from their catalogue position.
const SEED_SKUS = new Map(MOCK_PRODUCTS.map((product, index) => [product.id, `SF-${String(index + 1).padStart(3, '0')}`]))

export const productSku = (product) => product.sku ?? SEED_SKUS.get(product.id) ?? ''

/** A product as Admin names it: a Draft saved before it had a name is "Untitled product". */
export const productName = (product) => product.name || 'Untitled product'

/** "SF-002-ROS-38": the product SKU (a Draft may not have one yet), then each option's first letters. */
export const variantSku = (product, variant) =>
  variant.sku ??
  [productSku(product), ...Object.values(variant.options).map((value) => value.slice(0, 3).toUpperCase())].filter(Boolean).join('-')

// Shared Category tree helpers ---------------------------------------------------------

export function slugify(name, taken) {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
  return slug
}

export const flattenTree = (nodes, depth = 0, parent = null) =>
  nodes.flatMap((node) => [{ node, depth, parent }, ...flattenTree(node.children ?? [], depth + 1, node)])

/** The storefront's fixed words (no longer edited in Admin: Website Content keeps only the bars and policies). */
export const STOREFRONT_COPY = {
  bestSellersTitle: 'Best Sellers',
  viewAllLabel: 'View All',
  kdTitle: 'Recommendations',
  categoriesTitle: 'Shop by category',
  brandsTitle: 'Shop by brand',
  shopHeading: 'All handpicked by',
  dmLabel: 'DM Us Now',
  cartKdTitle: 'KD would recommend',
  tagline: 'A curated boutique selection.',
  contactText: 'Store contact details coming soon.',
}
