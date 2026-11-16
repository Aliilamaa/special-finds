// Pure catalogue rules shared by the storefront and Admin. Generic over any
// category tree depth: no category is special-cased.

/** Admin's own price fields (and its remaining mock catalogue): the sale price only when it is lower. */
export function effectivePriceCents({ priceCents, salePriceCents }) {
  return salePriceCents != null && salePriceCents < priceCents
    ? salePriceCents
    : priceCents
}

/**
 * slug -> { name, names, trail, slugs } for every node: `names` is the path
 * of names from the root (used by search), `trail` the same path as
 * { slug, name } (breadcrumbs), `slugs` the node plus all of its descendants
 * (used by the category filter).
 */
export function indexCategories(tree) {
  const index = new Map()

  function walk(nodes, path) {
    const slugsHere = []
    for (const node of nodes) {
      const trail = [...path, { slug: node.slug, name: node.name }]
      const slugs = new Set([node.slug, ...walk(node.children ?? [], trail)])
      index.set(node.slug, {
        name: node.name,
        names: trail.map((step) => step.name),
        trail,
        slugs,
      })
      slugsHere.push(...slugs)
    }
    return slugsHere
  }

  walk(tree, [])
  return index
}

const categoryIndexes = new WeakMap()

/** Return a category's breadcrumb without coupling catalogue UI to mock data. */
export function categoryPath(categories, slug) {
  if (!categoryIndexes.has(categories)) categoryIndexes.set(categories, indexCategories(categories))
  return categoryIndexes.get(categories).get(slug)?.names.join(' › ') ?? ''
}

export const PRICE_SORTS = [
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
]


/**
 * Admin's product editor: an image's media reference, its `id` (the media
 * key) or its src. A variant's `imageId` points at one of the product's
 * images this way (the file itself is never copied).
 */
export const mediaId = (image) => image.id ?? image.src

/* Storefront products, as GET /storefront/products(/:slug) returns them.
   Prices, stock and identity are the server's; nothing here recalculates
   them. A selection is { [optionId]: valueId }: every option must be chosen
   before a variant is identified, and an available quantity of 0 is sold out. */

/**
 * The variant for the chosen values (by id), or undefined while incomplete or
 * when a choice is not one of that option's own values; a simple product's
 * sellable variant.
 */
export function findVariant(product, selection) {
  if (product.options.length === 0) return product.variants.find((variant) => variant.id === product.sellableVariantId)
  return product.variants.find((variant) =>
    product.options.every((option) => {
      const valueId = selection[option.id]
      return option.values.some(({ id }) => id === valueId) && variant.optionValueIds.includes(valueId)
    }),
  )
}

/** Options the shopper has not chosen yet. */
export const missingGroups = (product, selection) => product.options.filter((option) => !selection[option.id])

/**
 * 'soldout': no in-stock variant has this value at all (never selectable).
 * 'unavailable': in stock only with other choices than the current ones
 * (selectable, so the shopper can switch, but the combination cannot be
 * added). 'available': in stock with the current other choices.
 */
export function optionValueState(product, optionId, valueId, selection) {
  const candidates = product.variants.filter((variant) => variant.optionValueIds.includes(valueId))
  if (candidates.length === 0) return 'unavailable'
  const others = product.options.filter((option) => option.id !== optionId && selection[option.id])
  const matching = candidates.filter((variant) => others.every((option) => variant.optionValueIds.includes(selection[option.id])))
  if (matching.some((variant) => variant.availableQuantity > 0)) return 'available'
  return matching.length ? 'soldout' : 'unavailable'
}

/** Options with a single in-stock value start chosen; everything else waits. */
export function initialSelection(product) {
  return Object.fromEntries(
    product.options
      .filter(
        (option) =>
          option.values.length === 1 &&
          optionValueState(product, option.id, option.values[0].id, {}) !== 'soldout',
      )
      .map((option) => [option.id, option.values[0].id]),
  )
}

/** The largest available quantity of any variant: the quantity ceiling before one is chosen. */
export const maxVariantStock = (product) =>
  Math.max(0, ...product.variants.map((variant) => variant.availableQuantity))

/** Where a variant's own image sits in the product's media; 0 (the main photo) without one. */
export const variantImageIndex = (product, variant) =>
  Math.max(0, product.media.findIndex((image) => image.id === variant.mediaId))

/** The first selected option value with an active gallery image, independent of its stock. */
export function selectedOptionImageIndex(product, selection) {
  for (const option of product.options) {
    const value = option.values.find(({ id }) => id === selection[option.id])
    if (!value?.image) continue
    const index = product.media.findIndex(({ id }) => id === value.image.id)
    if (index >= 0) return index
  }
  return null
}

/**
 * KD Recommendations a shopper can buy, in KD's order (Admin's KD
 * Recommendation order, not the catalogue order). A sold-out product drops
 * out until it is back in stock; `exclude` (product ids, e.g. what is already
 * in the cart) is skipped. Home shows them all, the cart the first three.
 */
export function kdRecommendations(products, exclude = new Set()) {
  const excludedIds = new Set([...exclude].map(String))
  return products
    .filter((product) => product.isKdRecommendation && product.availableQuantity > 0 && !excludedIds.has(String(product.id)))
    .sort((a, b) => a.kdRecommendationOrder - b.kdRecommendationOrder)
}
