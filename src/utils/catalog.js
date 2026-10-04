// Pure catalogue rules shared by the Shop page and the product card. Generic
// over any category tree depth: no category is special-cased.

/** The price a shopper pays now: the sale price only when it is lower. */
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

/** Products in a category or any of its descendants; unknown/empty = all. */
export function productsInCategory(products, index, category) {
  const entry = index.get(category)
  return entry ? products.filter((p) => entry.slugs.has(p.category)) : products
}

/**
 * Case-insensitive; every word must appear in the product's name, brand or
 * category path ("bags" finds every bag, "tote brand two" narrows to one).
 */
export function matchesSearch(product, index, query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const haystack = [
    product.name,
    product.brand,
    ...(index.get(product.category)?.names ?? []),
  ]
    .join(' ')
    .toLowerCase()
  return terms.every((term) => haystack.includes(term))
}

export const PRICE_SORTS = [
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
]

/** Stable price sort on the effective price; any other value = catalogue order. */
export function sortByPrice(products, sort) {
  const direction = { 'price-asc': 1, 'price-desc': -1 }[sort]
  if (!direction) return products
  return [...products].sort(
    (a, b) => direction * (effectivePriceCents(a) - effectivePriceCents(b)),
  )
}

/* Variants ----------------------------------------------------------------
   A selection is { [groupId]: value }. Every option group must be chosen
   before a variant is identified; stock 0 means out of stock. */

/**
 * A product image's media reference: its `id` once the media API supplies one,
 * its src in the mock. A variant's `imageId` points at one of the product's
 * images this way (the file itself is never copied).
 */
export const mediaId = (image) => image.id ?? image.src

/** Where a variant's own gallery image sits among the product's images; 0 (the main photo) without one. */
export const variantImageIndex = (product, variant) =>
  Math.max(0, (product.images ?? []).findIndex((image) => mediaId(image) === variant.imageId))

/** The variant matching every chosen option, or undefined while incomplete. */
export function findVariant(product, selection) {
  return product.variants.find((variant) =>
    product.optionGroups.every((group) => variant.options[group.id] === selection[group.id]),
  )
}

/** Option groups the shopper has not chosen yet. */
export function missingGroups(product, selection) {
  return product.optionGroups.filter((group) => !selection[group.id])
}

/**
 * 'soldout': no in-stock variant has this value at all (never selectable).
 * 'unavailable': in stock only with other choices than the current ones
 * (selectable, so the shopper can switch, but the combination cannot be
 * added). 'available': in stock with the current other choices.
 */
export function optionValueState(product, groupId, value, selection) {
  const inStock = product.variants.filter(
    (variant) => variant.options[groupId] === value && variant.stock > 0,
  )
  if (inStock.length === 0) return 'soldout'
  const others = product.optionGroups.filter(
    (group) => group.id !== groupId && selection[group.id],
  )
  return inStock.some((variant) =>
    others.every((group) => variant.options[group.id] === selection[group.id]),
  )
    ? 'available'
    : 'unavailable'
}

/** Groups with a single in-stock value start chosen; everything else waits. */
export function initialSelection(product) {
  return Object.fromEntries(
    product.optionGroups
      .filter(
        (group) =>
          group.values.length === 1 &&
          optionValueState(product, group.id, group.values[0], {}) !== 'soldout',
      )
      .map((group) => [group.id, group.values[0]]),
  )
}

/** Largest stock of any variant, the quantity ceiling before one is chosen. */
export function maxVariantStock(product) {
  return Math.max(0, ...product.variants.map((variant) => variant.stock))
}

/**
 * KD Recommendations a shopper can buy, in kd's order: the mock of Admin's
 * per-product KD Recommendation toggle and its order. A sold-out product
 * drops out until it is back in stock; `exclude` (product ids, e.g. what is
 * already in the cart) is skipped.
 */
export function kdRecommendations(products, exclude = new Set()) {
  return products
    .filter((p) => p.isKdRecommendation && maxVariantStock(p) > 0 && !exclude.has(p.id))
    .sort((a, b) => a.kdRecommendationOrder - b.kdRecommendationOrder)
}
