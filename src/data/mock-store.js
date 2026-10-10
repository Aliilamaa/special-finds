import { useSyncExternalStore } from 'react'
import { productsWithBrands, publicBrandsForCatalog, useAdminBrands } from '../api/brands.js'
import { publicCategoriesForCatalog, useAdminCategories } from '../api/categories.js'
import { usePublicStorefront } from '../api/store-content.js'
import { effectivePriceCents, indexCategories } from '../utils/catalog.js'
import { MOCK_PRODUCTS } from './mock-storefront.js'

// Session mock store (Phase 3): the mock catalogue that Admin's remaining mock
// pages (Inventory, Overview, Orders) read, plus Admin notifications and
// toasts. Store Details, Website Content, Categories, Brands and Products now
// live behind their APIs (the storefront reads only those). Inventory remains
// in memory until its later backend gate.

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

/**
 * `stockLog` holds this session's stock movements, oldest first:
 * { at, productId, variantId, reason, change, from, to, note? }.
 */
const catalog = createStore({ products: MOCK_PRODUCTS, stockLog: [] })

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

/** Low stock needs a threshold Admin saved for that variant: none means never low, only in or out. */
export const isLowStock = (variant) =>
  variant.lowStockThreshold != null && variant.stock > 0 && variant.stock <= variant.lowStockThreshold

/** Product fields the storefront reads but the variants decide, recomputed on every change. */
function withDerived(product) {
  const sales = product.variants.map((variant) => variant.salePriceCents).filter((cents) => cents != null)
  return {
    ...product,
    priceCents: Math.min(...product.variants.map((variant) => variant.priceCents)),
    salePriceCents: sales.length ? Math.min(...sales) : undefined,
    hasPriceRange: new Set(product.variants.map(effectivePriceCents)).size > 1,
    isLowStock: product.variants.some(isLowStock),
  }
}

/** Changes one variant, live or waiting in `archivedVariants` (an archived option value's), in place. */
function updateVariant(productId, variantId, change) {
  let found
  const apply = (list) => list.map((variant) => (variant.id === variantId ? change(variant) : variant))
  const all = (product) => [...product.variants, ...(product.archivedVariants ?? [])]
  catalog.set((state) => ({
    ...state,
    products: state.products.map((product) => {
      if (product.id !== productId) return product
      const next = withDerived({
        ...product,
        variants: apply(product.variants),
        ...(product.archivedVariants && { archivedVariants: apply(product.archivedVariants) }),
      })
      found = { product: next, before: all(product).find((variant) => variant.id === variantId), variant: all(next).find((variant) => variant.id === variantId) }
      return next
    }),
  }))
  return found
}

// Seed products had no SKUs: they get one from their catalogue position.
const SEED_SKUS = new Map(MOCK_PRODUCTS.map((product, index) => [product.id, `SF-${String(index + 1).padStart(3, '0')}`]))

export const productSku = (product) => product.sku ?? SEED_SKUS.get(product.id) ?? ''

/** A product as Admin names it: a Draft saved before it had a name is "Untitled product". */
export const productName = (product) => product.name || 'Untitled product'

/** "SF-002-ROS-38": the product SKU (a Draft may not have one yet), then each option's first letters. */
export const variantSku = (product, variant) =>
  variant.sku ??
  [productSku(product), ...Object.values(variant.options).map((value) => value.slice(0, 3).toUpperCase())].filter(Boolean).join('-')

/** Inventory, searched for this variant's SKU. */
export const inventoryLink = (product, variant) => `/admin/inventory?q=${encodeURIComponent(variantSku(product, variant))}`

// Stock: each variant record above is the one stock. Inventory's Adjust and the product editor's Stock
// field both change it here, so Inventory, the editor, the storefront and every stock count read it at once.

/**
 * Inventory's Adjust: moves one variant's stock by `change` and logs it with
 * its reason and, if written, a note. Refused (false) if it would go below
 * zero, never clamped: the dialog says so first. A Draft variant whose stock
 * was never entered now has one.
 */
export function adjustStock(productId, variantId, change, reason, note) {
  const current = catalog.get().products.find((item) => item.id === productId)?.variants.find((item) => item.id === variantId)
  if (!current || current.stock + change < 0) return false
  const { before, variant } = updateVariant(productId, variantId, (item) => ({ ...item, stock: item.stock + change, stockUnset: undefined }))
  const entry = { at: new Date().toISOString(), productId, variantId, reason, change, from: before.stock, to: variant.stock }
  catalog.set((state) => ({ ...state, stockLog: [...state.stockLog, { ...entry, ...(note && { note }) }] }))
  showToast('Stock adjusted.')
  return true
}

/**
 * The product editor's Stock field, as it is typed: sets a saved variant's
 * stock (a whole number) on the same record. One edit of the field (`edit`,
 * a token per focus) is one history entry however many keystrokes it took;
 * typed back to where it started, none. Returns whether the stock changed.
 */
export function setVariantStock(productId, variantId, stock, edit) {
  const product = catalog.get().products.find((item) => item.id === productId)
  const old = [...(product?.variants ?? []), ...(product?.archivedVariants ?? [])].find((item) => item.id === variantId)
  if (!old || (old.stock === stock && !old.stockUnset)) return false
  updateVariant(productId, variantId, (item) => ({ ...item, stock, stockUnset: undefined }))
  catalog.set((state) => {
    const last = state.stockLog.at(-1)
    const same = Boolean(edit) && last?.edit === edit
    const from = same ? last.from : old.stock
    const log = same ? state.stockLog.slice(0, -1) : state.stockLog
    if (stock === from) return { ...state, stockLog: log }
    const entry = { at: new Date().toISOString(), productId, variantId, reason: 'correction', change: stock - from, from, to: stock, note: 'Product editor', edit }
    return { ...state, stockLog: [...log, entry] }
  })
  return true
}

/** Saves (a whole number) or removes (null) one variant's low-stock threshold. */
export function setStockThreshold(productId, variantId, threshold) {
  updateVariant(productId, variantId, (item) => ({ ...item, lowStockThreshold: threshold ?? undefined }))
  showToast(threshold == null ? 'Threshold removed.' : 'Threshold updated.')
}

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
