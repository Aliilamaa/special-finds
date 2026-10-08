import { useSyncExternalStore } from 'react'
import { effectivePriceCents, indexCategories } from '../utils/catalog.js'
import { MOCK_BRANDS, MOCK_CATEGORIES, MOCK_PRODUCTS, MOCK_PROMOTION, MOCK_STORE } from './mock-storefront.js'
import { INSTAGRAM_URL } from './navigation.js'

// Session mock store (Phase 3): the ONE catalogue that Admin edits and the
// storefront shows, plus Admin's store settings and website content. It
// starts as the very mock-storefront.js objects, so nothing is duplicated;
// every edit replaces state immutably and re-renders every reader. It lives
// in memory for the session: a reload restores the mock. Replaced by the
// catalogue, settings and content APIs later.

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

function readSession(key, fallback) {
  try {
    const saved = globalThis.sessionStorage?.getItem(key)
    return saved ? JSON.parse(saved) : fallback
  } catch {
    return fallback
  }
}

function writeSession(key, value) {
  try {
    globalThis.sessionStorage?.setItem(key, JSON.stringify(value))
  } catch {
    // The in-memory mock still works when browser storage is unavailable.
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
const catalog = createStore({ products: MOCK_PRODUCTS, categories: MOCK_CATEGORIES, brands: MOCK_BRANDS, stockLog: [] })

/** The whole catalogue, inactive items included (Admin). */
export const useCatalog = () => useSyncExternalStore(catalog.subscribe, catalog.get)

/**
 * Live on the storefront. Categories and brands carry `isActive`; products a
 * lifecycle `status` (productLifecycle). Absent means active: the seed data
 * predates both.
 */
export const isActive = (item) => item.isActive !== false && (item.status ?? 'active') === 'active'

/** A product's lifecycle: draft (not shown yet), active (on the storefront) or archived (withdrawn). */
export const productLifecycle = (product) => product.status ?? 'active'

const activeTree = (nodes) =>
  nodes.filter(isActive).map((node) => (node.children ? { ...node, children: activeTree(node.children) } : node))

const views = new WeakMap()
/** One storefront view per catalogue state, so readers re-render only when it changes. */
function storefrontView(state) {
  if (!views.has(state)) {
    const categories = activeTree(state.categories)
    views.set(state, {
      products: state.products.filter(isActive),
      categories,
      categoryIndex: indexCategories(categories),
      brands: state.brands.filter(isActive),
    })
  }
  return views.get(state)
}

/**
 * What shoppers see: active products, categories and brands only, plus the
 * category index. A product in an inactive category stays on sale; only the
 * category leaves menus and filters.
 */
export const useStorefrontCatalog = () => useSyncExternalStore(catalog.subscribe, () => storefrontView(catalog.get()))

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

/** KD Recommendation order stays 1…n: `pinned` (the product just saved) takes its chosen place. */
function resequenceKd(products, pinned) {
  const picks = products
    .filter((product) => product.isKdRecommendation && product.id !== pinned?.id)
    .sort((a, b) => a.kdRecommendationOrder - b.kdRecommendationOrder)
  if (pinned) picks.splice(Math.min(Math.max(pinned.order - 1, 0), picks.length), 0, pinned)
  const order = new Map(picks.map((product, index) => [product.id, index + 1]))
  return products.map((product) => {
    const next = order.get(product.id)
    return product.kdRecommendationOrder === next ? product : { ...product, kdRecommendationOrder: next }
  })
}

/**
 * Adds or replaces a product (matched by id) and returns it as stored. A new
 * one leads the catalogue, so the lists that show it page by page (Products,
 * Inventory) have it on their first page. Stock the editor changed is logged
 * as a manual correction, so a variant's history always ends at its stock.
 * The editor's Activate saves through here too (`status: 'active'`, after its
 * activation check), in this one write.
 */
export function saveProduct(input) {
  const before = catalog.get().products.find((item) => item.id === input.id)
  catalog.set((state) => {
    const product = withDerived(input)
    const products = before
      ? state.products.map((item) => (item.id === product.id ? product : item))
      : [product, ...state.products]
    const pinned = product.isKdRecommendation ? { id: product.id, order: product.kdRecommendationOrder } : null
    const at = new Date().toISOString()
    const moves = (before?.variants ?? []).flatMap((old) => {
      const variant = product.variants.find((item) => item.id === old.id)
      return variant && variant.stock !== old.stock
        ? [{ at, productId: product.id, variantId: old.id, reason: 'manual', change: variant.stock - old.stock, from: old.stock, to: variant.stock, note: 'Product editor' }]
        : []
    })
    return { ...state, products: resequenceKd(products, pinned), stockLog: [...state.stockLog, ...moves] }
  })
  const activated = before && input.status === 'active' && productLifecycle(before) !== 'active'
  showToast(activated ? 'Product activated.' : 'Product saved.')
  return catalog.get().products.find((item) => item.id === input.id)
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

const MOVED = { draft: 'Product returned to draft.', archived: 'Product archived.' }

/**
 * Moves a product to Draft or Archived at once, apart from any unsaved
 * edits. Activating goes through the editor's activation check and saveProduct.
 */
export function setProductStatus(id, status) {
  catalog.set((state) => ({
    ...state,
    products: state.products.map((product) => (product.id === id ? { ...product, status } : product)),
  }))
  showToast(MOVED[status])
}

/** Session only: the product leaves the catalogue (orders keep their own snapshot of it). */
export function deleteProduct(id) {
  catalog.set((state) => ({ ...state, products: resequenceKd(state.products.filter((item) => item.id !== id)) }))
  showToast('Product deleted.')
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

// Categories (a tree of any depth) ------------------------------------------------------

export function slugify(name, taken) {
  const base = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item'
  let slug = base
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`
  return slug
}

export const flattenTree = (nodes, depth = 0, parent = null) =>
  nodes.flatMap((node) => [{ node, depth, parent }, ...flattenTree(node.children ?? [], depth + 1, node)])

function removeNode(nodes, slug) {
  let removed = null
  const walk = (list) =>
    list.flatMap((node) => {
      if (node.slug === slug) {
        removed = node
        return []
      }
      return node.children ? [{ ...node, children: walk(node.children) }] : [node]
    })
  return [walk(nodes), removed]
}

function insertNode(nodes, parentSlug, node, index) {
  const place = (list) => {
    const next = [...list]
    next.splice(Math.min(Math.max(index, 0), next.length), 0, node)
    return next
  }
  if (!parentSlug) return place(nodes)
  return nodes.map((item) => {
    if (item.slug === parentSlug) return { ...item, children: place(item.children ?? []) }
    return item.children ? { ...item, children: insertNode(item.children, parentSlug, node, index) } : item
  })
}

/**
 * Adds a category (no `slug`) or edits one: name, image, active, and its
 * place, under `parent` (none = top level) at 1-based `order` among siblings.
 * Its subcategories travel with it; products keep pointing at its slug.
 * Returns its slug.
 */
export function saveCategory({ slug, name, parent, image, isActive: active, order }) {
  let saved
  catalog.set((state) => {
    const [tree, existing] = slug ? removeNode(state.categories, slug) : [state.categories, null]
    const node = {
      ...(existing ?? { slug: slugify(name, new Set(flattenTree(state.categories).map(({ node: item }) => item.slug))) }),
      name: name.trim(),
      image,
      isActive: active,
    }
    saved = node.slug
    return { ...state, categories: insertNode(tree, parent, node, order - 1) }
  })
  showToast(slug ? 'Category updated.' : 'Category created.')
  return saved
}

function mapTree(nodes, slug, change) {
  return nodes.map((node) => {
    if (node.slug === slug) return change(node)
    return node.children ? { ...node, children: mapTree(node.children, slug, change) } : node
  })
}

/** Archives (hides from the storefront, subcategories included) or reactivates a category. */
export function setCategoryActive(slug, active) {
  catalog.set((state) => ({ ...state, categories: mapTree(state.categories, slug, (item) => ({ ...item, isActive: active })) }))
  showToast(active ? 'Category reactivated.' : 'Category archived.')
}

/** Session only, for an archived category with no subcategories and no products (Admin says why otherwise). */
export function deleteCategory(slug) {
  catalog.set((state) => ({ ...state, categories: removeNode(state.categories, slug)[0] }))
  showToast('Category deleted.')
}

// Brands ---------------------------------------------------------------------------------

/**
 * Adds or edits a brand (a new one has no logo yet) and returns its slug; a
 * rename reaches every product that carries it.
 */
export function saveBrand({ slug, name, logo = null, isActive: active, order }) {
  let saved
  catalog.set((state) => {
    const existing = slug && state.brands.find((brand) => brand.slug === slug)
    const brand = {
      ...(existing ?? { slug: slugify(name, new Set(state.brands.map((item) => item.slug))) }),
      name: name.trim(),
      logo,
      isActive: active,
    }
    saved = brand.slug
    const brands = state.brands.filter((item) => item.slug !== brand.slug)
    brands.splice(Math.min(Math.max(order - 1, 0), brands.length), 0, brand)
    const products = existing
      ? state.products.map((product) =>
          product.brandSlug === brand.slug && product.brand !== brand.name ? { ...product, brand: brand.name } : product,
        )
      : state.products
    return { ...state, brands, products }
  })
  showToast(slug ? 'Brand updated.' : 'Brand created.')
  return saved
}

export function setBrandActive(slug, active) {
  catalog.set((state) => ({
    ...state,
    brands: state.brands.map((brand) => (brand.slug === slug ? { ...brand, isActive: active } : brand)),
  }))
  showToast(active ? 'Brand reactivated.' : 'Brand archived.')
}

/** Session only, for an archived brand no product carries (Admin says why otherwise). */
export function deleteBrand(slug) {
  catalog.set((state) => ({ ...state, brands: state.brands.filter((brand) => brand.slug !== slug) }))
  showToast('Brand deleted.')
}

/** The image files Admin uploads take (product photos, category images, brand logos). */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp']

/**
 * Stands in for the media upload API: an image picked on the Admin's own
 * device becomes a session object URL to preview and keep. Nothing reaches a
 * server and a reload drops it. Resolves to null for any other file type.
 * Async like the real upload, so its callers already wait for one.
 */
export async function uploadImage(file) {
  if (!IMAGE_TYPES.includes(file.type)) return null
  // ponytail: object URLs are never revoked (the mock resets on reload); the media API returns a stored URL instead.
  return URL.createObjectURL(file)
}

// Store settings and website content (Admin only for now) ------------------------------------

const feeText = (cents) => (cents == null ? '' : String(cents / 100))

/** Delivery is priced per zone (DELIVERY_ZONES in orders.js), in US dollars as typed; empty is not set yet. */
const SETTINGS_SESSION_KEY = 'sf-mock-store-settings'
const initialSettings = {
  supportEmail: '',
  businessPhone: '',
  instagramUrl: INSTAGRAM_URL,
  orderEmail: '',
  freeDelivery: MOCK_PROMOTION.freeDelivery,
  deliveryFeeInside: feeText(MOCK_STORE.deliveryFeeInsideCents),
  deliveryFeeOutside: feeText(MOCK_STORE.deliveryFeeOutsideCents),
}
const settings = createStore({ ...initialSettings, ...readSession(SETTINGS_SESSION_KEY, {}) })

export const useStoreSettings = () => useSyncExternalStore(settings.subscribe, settings.get)
export function saveStoreSettings(values) {
  settings.set(() => values)
  writeSession(SETTINGS_SESSION_KEY, values)
  showToast('Store details saved.')
}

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

/**
 * The policies Website Content edits. None is written yet (no policy text is
 * invented), so each starts unpublished; the storefront has no policy pages yet.
 */
export const POLICIES = [
  { key: 'delivery', name: 'Delivery policy' },
  { key: 'returns', name: 'Cancellation and refund policy' },
  { key: 'privacy', name: 'Privacy policy' },
  { key: 'terms', name: 'Terms and conditions' },
]

const LOADED_AT = new Date().toISOString()
const section = (values, version = 1) => ({ version, savedAt: version ? LOADED_AT : null, values })

/** One versioned section per editor tab or policy: a save (publish) makes its next version. */
const CONTENT_SESSION_KEY = 'sf-mock-website-content'
const initialContent = {
  announcement: section({ enabled: MOCK_PROMOTION.freeDelivery, text: 'Free delivery for the first month' }),
  textBar: section({ enabled: false, text: '' }, 0),
  ...Object.fromEntries(POLICIES.map(({ key, name }) => [key, section({ title: name, body: '' }, 0)])),
}
const content = createStore({ ...initialContent, ...readSession(CONTENT_SESSION_KEY, {}) })

export const useWebsiteContent = () => useSyncExternalStore(content.subscribe, content.get)

/** A save makes the next version of that section. */
export function saveWebsiteContent(key, values) {
  const current = content.get()
  const next = {
    ...current,
    [key]: { version: current[key].version + 1, savedAt: new Date().toISOString(), values },
  }
  content.set(() => next)
  writeSession(CONTENT_SESSION_KEY, next)
  showToast(POLICIES.some((item) => item.key === key) ? 'Policy published.' : 'Website content saved.')
}

export function selectStorefrontAnnouncement(storeSettings, websiteContent) {
  const announcement = websiteContent.announcement.values
  return {
    visible: Boolean(storeSettings.freeDelivery && announcement.enabled),
    text: announcement.text,
  }
}

export function getStorefrontAnnouncement() {
  return selectStorefrontAnnouncement(settings.get(), content.get())
}

export function useStorefrontAnnouncement() {
  return selectStorefrontAnnouncement(useStoreSettings(), useWebsiteContent())
}
