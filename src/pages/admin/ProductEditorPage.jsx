import { useCallback, useEffect, useRef, useState } from 'react'
import { useBeforeUnload, useBlocker, useLocation, useNavigate, useParams } from 'react-router-dom'
import { Icon } from '../../components/admin/AdminIcons.jsx'
import { Card, PageHeading, RowMenu, StatusBadge } from '../../components/admin/AdminUI.jsx'
import { stockStatus } from '../../components/admin/admin-helpers.js'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import { Checkbox, Input, Select, Textarea } from '../../components/common/FormControls.jsx'
import { ConfirmDialog, Modal } from '../../components/common/Overlays.jsx'
import { ApiError } from '../../api/client.js'
import {
  commitProductSaveOperation,
  deleteAdminProduct,
  getAdminProduct,
  getProductSaveOperation,
  openProductSaveOperation,
  productForEditor,
  productPayload,
  rebaseProductSaveOperation,
  setAdminProductStatus,
  uploadProductSaveImage,
} from '../../api/products.js'
import { categoryPath } from '../../utils/catalog.js'
import {
  flattenTree,
  isActive,
  productLifecycle,
  productName,
  productSku,
  showToast,
  slugify,
  useCatalog,
  variantSku,
} from '../../data/mock-store.js'
import { mediaId } from '../../utils/catalog.js'
import { formatPrice } from '../../utils/money.js'
import {
  MAX_PRODUCT_IMAGES,
  PRODUCT_MEDIA_TYPES,
  releaseProductMedia,
  selectProductMedia,
} from '../../utils/product-media.js'
import { readProductDraft, removeProductDraft, restorePendingFiles, writeProductDraft } from '../../utils/product-save-drafts.js'

// Product Create/Edit, after the Cosmic Beauty editor's
// structure: Back to Products, then the header (photo, name and its status;
// Save and the lifecycle menu at the far right), product basics and
// description on the left, the media row and the options and variants
// modules on the right, each managed in its own centred dialog. Field edits
// stay a draft until Save, which writes the PostgreSQL Product aggregate.
// Save requires Brand and Category; other unfinished Draft fields may remain empty. Activate is the strict gate (readiness): it
// saves the product as Active only when it is ready to sell; otherwise
// nothing changes, an error toast says so and every problem is marked where
// it is (the field, and its card's exact lines). Return to Draft, Archive
// and Delete take effect at once. Low-stock thresholds belong to each
// variant and are set in Inventory.
//
// Options follow the Cosmic Beauty dialog: every option and value is Active or
// Archived (a new, unsaved one is simply removed), and a value may carry a
// price adjustment, added to the base price of each variant that has it (a
// variant's own price still wins). Only active options and values reach the
// storefront (`optionGroups`); the whole setup is kept in `optionSetup`, and
// the variants of archived values wait in `archivedVariants`, stock, prices
// and threshold included, until they are reactivated.

const MONEY = /^\d+(\.\d{1,2})?$/
const WHOLE = /^\d+$/
const SKU = /^[A-Za-z0-9-]+$/
const MAX_VALUES = 100
const MAX_IMAGES = MAX_PRODUCT_IMAGES

const toDollars = (cents) => (cents == null ? '' : (cents / 100).toFixed(cents % 100 ? 2 : 0))
const toCents = (text) => Math.round(Number(text) * 100)
const optionalMoney = (text) => (text.trim() ? toCents(text) : undefined)
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const optional = (label) => (
  <>
    {label} <span className="field__optional">(optional)</span>
  </>
)
/** "black-front.jpg": an uploaded image keeps its file's name; a seed photo shows the file its src names (without the build's content hash). */
const fileName = (image) => image.fileName ?? image.src.split('/').pop().split('?')[0].replace(/-[\w-]{8}(\.\w+)$/, '$1')

const variantId = (values) => (values.length ? values.join('/') : 'default')

// Each value keeps a key for the editing session: a saved value's key is its
// saved name, a new one gets a fresh key. Variant rows are keyed by those, so
// renaming a value keeps its row (stock, prices) and its Inventory threshold.
let valueSeq = 0
const newKey = () => `new:${++valueSeq}`
const newValue = () => ({ key: newKey(), label: '', adjustment: '', active: true, isNew: true })

const adjustmentCents = (value) => (MONEY.test(value.adjustment.trim()) ? toCents(value.adjustment) : 0)

/** The options that make variants: active ones with an active value, keeping their active values. */
const liveGroups = (groups) =>
  groups
    .filter((group) => group.active && group.values.some((value) => value.active))
    .map((group) => ({ ...group, values: group.values.filter((value) => value.active) }))

/** Only explicitly present variant rows. Existing rows keep their option-value keys. */
const variantRows = (groups, variants) => {
  const live = liveGroups(groups)
  if (!live.length) return [{ key: 'default', values: [], picked: [], extraCents: 0 }]
  return Object.entries(variants).flatMap(([key, row]) => {
    if (row.removed || row.isActive === false) return []
    if (!key.startsWith('manual:') && key !== 'default' && key.split('/').length !== live.length) return []
    const keys = key.startsWith('manual:')
      ? live.map((group) => row.selection?.[group.uid] ?? '')
      : live.map((group, index) => row.selection?.[group.uid] ?? key.split('/')[index] ?? '')
    const picked = live.map((group, index) => group.values.find((value) => value.key === keys[index]))
    if (keys.length !== live.length || picked.some((value) => !value)) return (key.startsWith('manual:') || row.selection)
      ? [{ key, values: picked.map((value) => value?.label.trim() ?? ''), picked, extraCents: picked.reduce((sum, value) => sum + (value ? adjustmentCents(value) : 0), 0), incomplete: true }]
      : []
    return [{ key, values: picked.map((value) => value.label.trim()), picked, extraCents: picked.reduce((sum, value) => sum + adjustmentCents(value), 0) }]
  })
}

let variantSeq = 0

const EMPTY_ROW = { stock: '', price: '', sale: '', sku: '', image: '' }

/** "Size: 42", "Color: Black · Size: 37": a variant named by its options. */
const variantTitle = (groups, values) => groups.map((group, i) => `${group.name.trim() || 'Option'}: ${values[i]}`).join(' · ')

const sellable = (stock) => WHOLE.test(stock) && Number(stock) > 0
const listFormat = new Intl.ListFormat('en', { type: 'conjunction' })
const NEEDS = { sku: 'a variant SKU', stock: 'a stock quantity', image: 'a gallery image' }

/**
 * The activation contract, Activate's one gate (a Draft save never applies
 * it): the messages its fields and cards show, by field key, and the Product
 * variants card's lines (what the variants still need, by name).
 *
 * Every product sells through variants. With no options it has one default
 * variant, served by the product's own SKU and photos: its stock must be
 * entered and above 0. With options, every active combination needs its
 * variant, with its own SKU, its stock entered (0 is fine: that variant
 * shows sold out) and a gallery image from the active photos ("main photo"
 * does not count); and one variant at least must have stock above 0, so
 * there is something to buy.
 */
function readiness(form) {
  const errors = {}
  if (!form.name.trim()) errors['product-name'] = 'Enter the product name.'
  // A configurable product (live options) sells under its variants' SKUs only.
  if (!liveGroups(form.groups).length && !form.sku.trim()) errors['product-sku'] = 'Enter the product SKU, like SF-017.'
  const price = form.basePrice.trim()
  if (!MONEY.test(price) || Number(price) <= 0) errors['product-price'] = 'Enter a base price above 0, like 68 or 68.50.'
  if (form.images.length === 0) errors['product-images'] = 'Add at least one product image.'
  form.groups.forEach((group, index) => {
    if (group.active && !group.values.some((value) => value.active)) {
      errors[`product-group-${index}-values`] = `Add an active ${group.name.trim() || 'option'} value, or archive this option.`
    }
  })
  const groups = liveGroups(form.groups)
  const lines = []
  if (groups.length === 0) {
    if (!sellable(form.variants.default?.stock.trim() ?? '')) {
      errors['variant-default-stock'] = 'Add stock before activating this product.'
      lines.push(errors['variant-default-stock'])
    }
    return { errors, lines }
  }
  const rows = variantRows(form.groups, form.variants)
  const imageIds = new Set(form.images.map(mediaId))
  const missing = []
  const lacking = { sku: [], stock: [], image: [] }
  for (const { key, values } of rows) {
    const row = form.variants[key]
    const title = variantTitle(groups, values)
    if (rows.find((item) => item.key === key)?.incomplete) {
      errors[`variant-${key}`] = `${title || 'New variant'} needs a value for every option.`
      lines.push(errors[`variant-${key}`])
      continue
    }
    // Nothing entered or saved for this combination yet.
    if (!row) {
      missing.push(title)
      errors[`variant-${key}`] = `${title} is missing its corresponding variant: enter its SKU, stock and gallery image.`
      continue
    }
    const has = { sku: row.sku.trim(), stock: row.stock.trim(), image: imageIds.has(row.image) }
    for (const need of Object.keys(NEEDS)) {
      if (has[need]) continue
      lacking[need].push(title)
      errors[`variant-${key}-${need}`] = `${title} needs ${NEEDS[need]}.`
    }
  }
  const named = (titles) => (titles.length > 1 && titles.length === rows.length ? `All ${titles.length} variants` : listFormat.format(titles))
  if (missing.length) {
    lines.push(`${listFormat.format(missing)} ${missing.length === 1 ? 'is missing its corresponding variant' : 'are missing their corresponding variants'}.`)
  }
  for (const [need, titles] of Object.entries(lacking)) {
    if (titles.length) lines.push(`${named(titles)} ${titles.length === 1 ? 'needs' : 'need'} ${NEEDS[need]}.`)
  }
  if (!rows.some(({ key }) => sellable(form.variants[key]?.stock.trim() ?? ''))) {
    errors['product-variants'] = 'At least one variant must have stock greater than 0 before activating this product.'
    lines.push(errors['product-variants'])
  }
  return { errors, lines }
}

const NOT_CHECKED = { errors: {}, lines: [] }

const BASIC_FIELDS = { name: 'Name', brand: 'Brand', category: 'Category', sku: 'SKU', price: 'Base price', sale: 'Sale price', 'kd-order': 'KD order' }
const VARIANT_FIELDS = { sku: 'SKU', price: 'regular price', sale: 'sale price', stock: 'stock', image: 'gallery image' }

/** A field's place in words, for its card's lines: "Size value 3", "Size: 42 sale price". */
function fieldPlace(key, form) {
  if (key.startsWith('variant-')) {
    const at = key.lastIndexOf('-')
    const values = variantRows(form.groups, form.variants).find((row) => row.key === key.slice('variant-'.length, at))?.values ?? []
    return `${values.length ? variantTitle(liveGroups(form.groups), values) : 'Default variant'} ${VARIANT_FIELDS[key.slice(at + 1)]}`
  }
  const [, index, part, position] = /^product-group-(\d+)(?:-(values|value|adjust))?(?:-(\d+))?$/.exec(key) ?? []
  if (index) {
    const option = form.groups[index].name.trim() || `Option ${Number(index) + 1}`
    if (part === 'value') return `${option} value ${Number(position) + 1}`
    if (part === 'adjust') return `${option} value ${Number(position) + 1} price adjustment`
    return option
  }
  return BASIC_FIELDS[key.slice('product-'.length)]
}

/** A variant as last saved, live or archived (its threshold comes back with it). */
const savedVariant = (product, id) =>
  [...(product?.variants ?? []), ...(product?.archivedVariants ?? [])].find((variant) => variant.id === id || variant.databaseId === id)
/** A saved variant as loaded (by database id), with the stock it had then: what Save sends back as expectedOnHand. */
const loadedStock = (product, databaseId) => {
  const loaded = databaseId && [...(product?.variants ?? []), ...(product?.archivedVariants ?? [])].find((variant) => variant.databaseId === databaseId)
  return loaded ? { expectedOnHand: loaded.stockBaseline ?? null } : {}
}

/** The moves each lifecycle state allows; the menu never offers the state a product is already in. */
const MOVES = { draft: ['active', 'archived'], active: ['draft', 'archived'], archived: ['active', 'draft'] }
const MOVE_ITEMS = {
  active: { label: 'Activate', icon: 'check', tone: 'success' },
  draft: { label: 'Return to Draft', icon: 'draft' },
  archived: { label: 'Archive', icon: 'archive', tone: 'warning' },
}

  // Manage media: the active or archived list, local previews, upload feedback, and drag state.
const MEDIA_TABS = [
  ['active', 'Product images'],
  ['archived', 'Archived images'],
]
const MEDIA_START = { tab: 'active', pending: [], refused: [], summary: null, over: false }
function formFor(product, catalog) {
  if (!product) {
    const kdCount = catalog.products.filter((item) => item.isKdRecommendation).length
    return {
      name: '',
      sku: '',
      brandSlug: '',
      category: '',
      description: '',
      basePrice: '',
      salePrice: '',
      isBestSeller: false,
      isKdRecommendation: false,
      kdOrder: String(kdCount + 1),
      images: [],
      archivedImages: [],
      groups: [],
      variants: {},
    }
  }
  // Products saved by this editor keep their base prices (null: a Draft without one yet) and whole
  // option setup; the seed predates both.
  const saved = product.basePriceCents !== undefined
  const base = saved ? product.basePriceCents : product.priceCents
  const baseSale = saved ? product.baseSaleCents : product.salePriceCents
  const setup =
    product.optionSetup ??
    product.optionGroups.map((group) => ({
      id: group.id,
      name: group.name,
      active: true,
      values: group.values.map((label) => ({ label, active: true, adjustmentCents: 0 })),
    }))
  const adjustments = new Map(setup.flatMap((group) => group.values.map((value) => [`${group.id}:${value.label}`, value.adjustmentCents])))
  const calculated = (variant) =>
    Object.entries(variant.options).reduce((sum, [group, label]) => sum + (adjustments.get(`${group}:${label}`) ?? 0), base ?? 0)
  const row = (variant, price, sale, isActive = true) => ({
    databaseId: variant.databaseId,
    sku: variant.sku ?? '',
    price: toDollars(price),
    sale: toDollars(sale),
    stock: variant.stockUnset ? '' : String(variant.stock),
    image: variant.imageId ?? '',
    isActive,
  })
  const image = ({ id, mediaFileId, associationId, key, src, alt, fileName: file, stagedImageKey }) => ({ id, mediaFileId, associationId, key, ...(stagedImageKey && { stagedImageKey }), src, alt: alt ?? '', ...(file && { fileName: file }) })
  return {
    name: product.name,
    sku: productSku(product),
    brandSlug: product.brandSlug,
    category: product.category,
    description: product.description ?? '',
    basePrice: toDollars(base),
    salePrice: toDollars(baseSale),
    isBestSeller: Boolean(product.isBestSeller),
    isKdRecommendation: Boolean(product.isKdRecommendation),
    kdOrder: String(product.kdRecommendationOrder ?? catalog.products.filter((item) => item.isKdRecommendation).length + 1),
    images: (product.images ?? []).map(image),
    archivedImages: (product.archivedImages ?? []).map(image),
    groups: setup.map((group) => ({
      uid: group.id,
      id: group.id,
      databaseId: group.databaseId,
      name: group.name,
      active: group.active,
      isNew: false,
      values: group.values.map((value) => ({
        key: value.key ?? value.label,
        databaseId: value.databaseId,
        label: value.label,
        adjustment: value.adjustmentCents ? toDollars(value.adjustmentCents) : '',
        imageId: value.imageId ?? '',
        active: value.active,
        isNew: false,
      })),
    })),
    // A variant's price fields stay empty while they equal its calculated price and the base sale price:
    // they follow them. Archived variants kept only their own prices.
    variants: Object.fromEntries([
      ...product.variants.map((variant) => [
        variant.id,
        row(
          variant,
          variant.priceCents === calculated(variant) ? null : variant.priceCents,
          variant.salePriceCents === baseSale ? null : variant.salePriceCents,
          true,
        ),
      ]),
      ...(product.archivedVariants ?? []).map((variant) => [variant.id, row(variant, variant.priceCents, variant.salePriceCents, false)]),
    ]),
  }
}

/**
 * Save's check, in page order (basics, then media, options, variants):
 * Brand and Category plus valid values. A Draft may lack its name (listed as
 * "Untitled product" meanwhile), SKU, base price, photos, option values,
 * variant SKUs, gallery images or stock.
 * Completeness is Activate's (readiness); a product already live or archived
 * keeps its stored photo metadata when saved.
 */
function productErrors(form) {
  const errors = {}
  if (!form.brandSlug) errors['product-brand'] = 'Choose a brand.'
  if (!form.category) errors['product-category'] = 'Choose a category.'
  const sku = liveGroups(form.groups).length ? '' : form.sku.trim()
  if (sku && !SKU.test(sku)) errors['product-sku'] = 'Use letters, numbers and dashes only.'
  const price = form.basePrice.trim()
  if (price && !MONEY.test(price)) errors['product-price'] = 'Enter the price in US dollars, like 68 or 68.50.'
  const sale = form.salePrice.trim()
  if (sale && !MONEY.test(sale)) errors['product-sale'] = 'Enter the sale price in US dollars, like 55.'
  else if (sale && MONEY.test(price) && Number(sale) >= Number(price)) errors['product-sale'] = 'A sale price has to be lower than the price.'
  if (form.isKdRecommendation && (!WHOLE.test(form.kdOrder.trim()) || Number(form.kdOrder) < 1)) {
    errors['product-kd-order'] = 'Enter a position from 1.'
  }
  form.groups.forEach((group, index) => {
    const name = group.name.trim()
    if (!name) errors[`product-group-${index}`] = 'Name this option, like Color or Size.'
    else if (form.groups.some((other, j) => j < index && other.name.trim().toLowerCase() === name.toLowerCase())) {
      errors[`product-group-${index}`] = 'Two options cannot share a name.'
    }
    group.values.forEach((value, j) => {
      const text = value.label.trim().toLowerCase()
      if (!text) errors[`product-group-${index}-value-${j}`] = value.isNew ? 'Enter the value, or remove it.' : 'Enter the value.'
      else if (group.values.some((other, k) => k < j && other.label.trim().toLowerCase() === text)) {
        errors[`product-group-${index}-value-${j}`] = 'Two values cannot share a name.'
      }
      if (value.adjustment.trim() && !MONEY.test(value.adjustment.trim())) {
        errors[`product-group-${index}-adjust-${j}`] = 'Enter an amount in US dollars, like 5 or 5.50.'
      }
    })
  })
  for (const { key } of variantRows(form.groups, form.variants)) {
    const row = form.variants[key] ?? EMPTY_ROW
    if (variantRows(form.groups, form.variants).find((item) => item.key === key)?.incomplete) {
      errors[`variant-${key}`] = 'Choose a value for every option, or remove this unfinished variant.'
    }
    const stock = row.stock.trim()
    if (stock && !WHOLE.test(stock)) {
      errors[`variant-${key}-stock`] = Number(stock) < 0 ? 'Stock cannot be below 0.' : 'Enter the stock as a whole number.'
    }
    if (row.price.trim() && !MONEY.test(row.price.trim())) errors[`variant-${key}-price`] = 'Enter the price like 68 or 68.50.'
    if (row.sale.trim() && !MONEY.test(row.sale.trim())) errors[`variant-${key}-sale`] = 'Enter the sale price like 55.'
    if (row.sku.trim() && !SKU.test(row.sku.trim())) errors[`variant-${key}-sku`] = 'Use letters, numbers and dashes.'
  }
  const combinations = variantRows(form.groups, form.variants).filter((row) => !row.incomplete).map((row) => row.picked.map(({ key }) => key).join('/'))
  if (new Set(combinations).size !== combinations.length) errors['product-variants'] = 'Each option combination can have only one variant.'
  return errors
}

/** The card and dialog a problem lives in (media, options, variants), or none for the page's own fields. */
const panelOf = (key) =>
  key.startsWith('product-image')
    ? 'media'
    : key.startsWith('product-group-')
      ? 'options'
      : key.startsWith('variant-') || key === 'product-variants'
        ? 'variants'
        : null

/** The product as the form would store it, in `status` (by default the one it has; a new product starts as a Draft). */
function buildProduct(form, { product, catalog }, status = product ? productLifecycle(product) : 'draft') {
  const base = MONEY.test(form.basePrice.trim()) ? toCents(form.basePrice) : null
  const baseSale = optionalMoney(form.salePrice)
  const takenIds = new Set(form.groups.map((group) => group.id).filter(Boolean))
  const optionSetup = form.groups.map((group) => {
    const id = group.id || slugify(group.name, takenIds)
    takenIds.add(id)
    return {
      databaseId: group.databaseId,
      id,
      name: group.name.trim(),
      active: group.active,
      values: group.values.map((value) => ({ databaseId: value.databaseId, key: value.key, label: value.label.trim(), active: value.active, adjustmentCents: adjustmentCents(value), imageId: value.imageId ?? '' })),
    }
  })
  // What shoppers see: the live options with their active values, in the order variantRows reads them.
  const optionGroups = liveGroups(optionSetup).map((group) => ({ id: group.id, name: group.name, values: group.values.map((value) => value.label) }))
  // An uploaded image is { src, alt, fileName } until the media API gives it an id and a stored URL.
  const image = ({ id, mediaFileId, associationId, key, src, alt, fileName: file, stagedImageKey }) => ({ ...(id && { id }), ...(mediaFileId && { mediaFileId }), ...(associationId && { associationId }), ...(key && { key }), ...(stagedImageKey && { stagedImageKey }), src, alt: (alt ?? '').trim(), ...(file && { fileName: file }) })
  const images = form.images.map(image)
  // A variant keeps its gallery image only while that image is in the active gallery.
  const imageIds = new Set(images.map(mediaId))
  const rows = variantRows(form.groups, form.variants)
  const variants = rows.filter(({ incomplete }) => !incomplete).map(({ key, values, picked, extraCents }) => {
    const row = form.variants[key] ?? EMPTY_ROW
    const priceCents = optionalMoney(row.price) ?? (base ?? 0) + extraCents
    const saleCents = optionalMoney(row.sale) ?? baseSale
    // A threshold saved in Inventory stays with its variant, renamed or not.
    const threshold = savedVariant(product, key)?.lowStockThreshold
    return {
      databaseId: row.databaseId,
      ...loadedStock(product, row.databaseId),
      id: variantId(values),
      options: Object.fromEntries(optionGroups.map((group, i) => [group.id, picked[i].label.trim()])),
      priceCents,
      priceOverrideCents: optionalMoney(row.price) ?? null,
      salePriceOverrideCents: optionalMoney(row.sale) ?? null,
      ...(saleCents != null && saleCents < priceCents && { salePriceCents: saleCents }),
      // Stock not entered yet: 0 for shoppers and Inventory, still empty in the editor.
      stock: Number(row.stock.trim() || 0),
      ...(!row.stock.trim() && { stockUnset: true }),
      ...(row.sku.trim() && { sku: row.sku.trim() }),
      ...(imageIds.has(row.image) && { imageId: row.image }),
      ...(threshold != null && { lowStockThreshold: threshold }),
    }
  })
  // Rows whose combination has an archived value or option wait for its return, named by their values.
  const parts = new Map(
    optionSetup.flatMap((option) =>
      option.values.map((value) => [value.key, { option: option.id, label: value.label, archived: !option.active || !value.active }]),
    ),
  )
  const live = new Set(rows.filter(({ incomplete }) => !incomplete).map((row) => row.key))
  const archivedVariants = Object.entries(form.variants).flatMap(([key, row]) => {
    if (key.startsWith('manual:')) return []
    const values = key === 'default' ? [] : key.split('/').map((part) => parts.get(part))
    const stock = row.stock.trim() || '0'
    if (live.has(key) || values.some((value) => !value) || (row.isActive !== false && !row.removed && !values.some((value) => value.archived)) || !WHOLE.test(stock)) return []
    const threshold = savedVariant(product, key)?.lowStockThreshold
    return [
      {
        databaseId: row.databaseId,
        ...loadedStock(product, row.databaseId),
        id: variantId(values.map((value) => value.label)),
        // Its option values, as live variants carry them: the payload names them by key (productPayload).
        options: Object.fromEntries(values.map((value) => [value.option, value.label])),
        stock: Number(stock),
        ...(!row.stock.trim() && { stockUnset: true }),
        ...(row.sku.trim() && { sku: row.sku.trim() }),
        ...(MONEY.test(row.price.trim()) && { priceCents: toCents(row.price) }),
        ...(MONEY.test(row.sale.trim()) && { salePriceCents: toCents(row.sale) }),
        priceOverrideCents: optionalMoney(row.price) ?? null,
        salePriceOverrideCents: optionalMoney(row.sale) ?? null,
        ...(imageIds.has(row.image) && { imageId: row.image }),
        ...(threshold != null && { lowStockThreshold: threshold }),
      },
    ]
  })
  // A product's address comes from its name; a Draft saved untitled takes its own once it is named (it
  // has not been live yet). New addresses and ids stay clear of every other product's.
  const taken = new Set(
    catalog.products.filter((item) => item.id !== product?.id).flatMap((item) => [item.slug, item.id.replace(/^mock-/, '')]),
  )
  const slug = product?.name ? product.slug : slugify(form.name || 'Untitled product', taken)
  const brand = catalog.brands.find((item) => item.slug === form.brandSlug)
  return {
    ...product,
    id: product?.id ?? `mock-${slug}`,
    slug,
    status,
    name: form.name.trim(),
    sku: liveGroups(form.groups).length ? '' : form.sku.trim(),
    brand: brand?.name ?? '',
    brandSlug: form.brandSlug,
    category: form.category,
    description: form.description.trim() || undefined,
    images,
    archivedImages: form.archivedImages.map(image),
    isBestSeller: form.isBestSeller,
    isKdRecommendation: form.isKdRecommendation,
    kdRecommendationOrder: form.isKdRecommendation ? Number(form.kdOrder) : undefined,
    basePriceCents: base,
    baseSaleCents: baseSale,
    optionSetup,
    optionGroups,
    variants,
    archivedVariants,
  }
}

function ProductEditor({ id }) {
  const navigate = useNavigate()
  const location = useLocation()
  const referenceCatalog = useCatalog()
  const referenceCatalogRef = useRef(referenceCatalog)
  useEffect(() => { referenceCatalogRef.current = referenceCatalog }, [referenceCatalog])
  const [product, setProduct] = useState(null)
  const catalog = { ...referenceCatalog, products: product ? [product] : [] }
  const [initial, setInitial] = useState(null)
  const [form, setForm] = useState(null)
  const [loadState, setLoadState] = useState('loading')
  const [saving, setSaving] = useState(false)
  const [serverErrors, setServerErrors] = useState({})
  const [stockWarning, setStockWarning] = useState(false)
  // Which problems show, live as the form changes: Save's ('save'), Activate's ('activate', Save's
  // included), or none until one of them is tried.
  const [check, setCheck] = useState(null)
  const [panel, setPanel] = useState(null)
  const [media, setMediaState] = useState(MEDIA_START)
  // An id, or a selector starting with "[" (a media card's menu button).
  const [focusId, setFocusId] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [archiveOffer, setArchiveOffer] = useState(false)
  const [saveProgress, setSaveProgress] = useState('')
  const [draftNotice, setDraftNotice] = useState('')
  const [conflictReview, setConflictReview] = useState(null)
  const [draftReady, setDraftReady] = useState(false)
  // A saved variant's stock as typed while it is not a valid stock yet, by row key; and the Stock field
  // being edited (one history entry per edit).
  const mediaPreviews = useRef(new Set())
  const savingRef = useRef(false)
  const operationKey = useRef(null)
  const expectedRevision = useRef(null)
  const commitStarted = useRef(false)
  const draftEnabled = useRef(false)
  const draftWrite = useRef(Promise.resolve())
  const submittedPayload = useRef(null)
  const allowNavigation = useRef(false)
  const draftScope = id ? `product:${id}` : 'new'
  const dirty = Boolean(form && initial && JSON.stringify(form) !== JSON.stringify(initial)) || media.pending.length > 0
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && !allowNavigation.current && currentLocation.pathname !== nextLocation.pathname,
  )
  useBeforeUnload(useCallback((event) => {
    if (!dirty || allowNavigation.current) return
    event.preventDefault()
    event.returnValue = ''
  }, [dirty]))
  // Back to the list as it was left (its filters ride in the address).
  const backTo = `/admin/products${location.state?.back ?? ''}`

  useEffect(() => {
    let active = true
    draftEnabled.current = false
    // oxlint-disable-next-line react/set-state-in-effect -- route changes start async local draft recovery.
    setLoadState('loading')
    setDraftReady(false)
    const initialize = async () => {
      let savedDraft = null
      try { savedDraft = await readProductDraft(draftScope) }
      catch { if (active) setDraftNotice('Local recovery storage is unavailable. Keep this tab open until the product is saved.') }
      if (!active) return
      let adapted = null
      if (id) {
        const value = await getAdminProduct(id)
        if (!active) return
        adapted = productForEditor(value)
        setProduct(adapted)
      } else setProduct(null)
      const baseline = formFor(adapted, { ...referenceCatalogRef.current, products: adapted ? [adapted] : [] })
      const pending = savedDraft ? restorePendingFiles(savedDraft.pending ?? []) : []
      pending.forEach((item) => mediaPreviews.current.add(item.src))
      const pendingByKey = new Map(pending.map((item) => [item.clientImageKey, item]))
      const recovered = savedDraft?.form
        ? { ...savedDraft.form, images: savedDraft.form.images.map((image) => {
            const item = pendingByKey.get(image.stagedImageKey)
            return item ? { ...image, id: item.clientImageKey, src: item.src, fileName: item.file.name, file: item.file } : image
          }) }
        : baseline
      operationKey.current = savedDraft?.operationKey ?? crypto.randomUUID()
      expectedRevision.current = savedDraft?.expectedRevision ?? adapted?.revision ?? null
      commitStarted.current = Boolean(savedDraft?.commitStarted)
      submittedPayload.current = savedDraft?.commitPayload ?? null
      setMediaState({ ...MEDIA_START, pending })
      setInitial(baseline)
      setForm(recovered)
      setDraftNotice(savedDraft ? 'Recovered an unsaved product draft from this browser.' : '')
      allowNavigation.current = false
      draftEnabled.current = true
      setDraftReady(true)
      setLoadState('ready')
    }
    initialize().catch((error) => active && setLoadState(error instanceof ApiError && error.status === 404 ? 'not_found' : 'error'))
    return () => { active = false }
  }, [id, draftScope])

  useEffect(() => {
    if (!draftReady || !draftEnabled.current || !form) return
    if (!dirty) {
      draftWrite.current = draftWrite.current.catch(() => {}).then(() => removeProductDraft(draftScope)).catch(() => {})
      return
    }
    const snapshot = {
      scope: draftScope,
      operationKey: operationKey.current,
      expectedRevision: expectedRevision.current,
      form,
      pending: media.pending.map(({ clientImageKey, file }) => ({ clientImageKey, file })),
      commitStarted: commitStarted.current,
      commitPayload: submittedPayload.current,
    }
    draftWrite.current = draftWrite.current.catch(() => {}).then(() => writeProductDraft(snapshot)).catch(() => {
      setDraftNotice('This draft could not be stored locally. Keep this tab open until Save finishes.')
    })
  }, [draftReady, draftScope, form, media.pending, dirty])

  // A field takes focus once its dialog has opened (it focuses Close first) or a new row has rendered.
  useEffect(() => {
    if (!focusId) return undefined
    const frame = requestAnimationFrame(() => {
      ;(focusId.startsWith('[') ? document.querySelector(focusId) : document.getElementById(focusId))?.focus()
      setFocusId(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [focusId])

  // While Manage media is open, an image dropped beside the drop area must not open in the tab (a reload
  // would end the session's mock data).
  useEffect(() => {
    if (panel !== 'media') return undefined
    const keep = (event) => event.preventDefault()
    window.addEventListener('dragover', keep)
    window.addEventListener('drop', keep)
    return () => {
      window.removeEventListener('dragover', keep)
      window.removeEventListener('drop', keep)
    }
  }, [panel])

  useEffect(
    () => () => {
      mediaPreviews.current.forEach((src) => URL.revokeObjectURL(src))
      mediaPreviews.current.clear()
    },
    [],
  )

  const back = (
    <button className="pe-back" type="button" onClick={() => navigate(backTo)}>
      <Icon name="back" size={14} />
      Back to Products
    </button>
  )

  if (loadState === 'loading') {
    return <div className="admin-page pe-page" aria-busy="true"><PageHeading title="Loading product…" description="Loading the Product editor." /><Card><span className="visually-hidden" role="status">Loading product</span></Card></div>
  }

  if (loadState === 'error') {
    return <div className="admin-page pe-page"><PageHeading title="Product couldn’t be loaded" description="Check your connection, then try again." /><Button onClick={() => window.location.reload()}>Try again</Button></div>
  }

  if (loadState === 'not_found' || (id && !product) || !form) {
    return (
      <div className="admin-page pe-page">
        <PageHeading title="Product not found" description="It may have been deleted." />
        <p>{back}</p>
      </div>
    )
  }

  const context = { product, catalog }
  const live = form
  const ready = check === 'activate' ? readiness(live) : NOT_CHECKED
  // A malformed value's own message wins over what Activate asks of the same field.
  const errors = { ...(check ? { ...ready.errors, ...productErrors(live) } : {}), ...serverErrors }
  const update = (changes) => { if (!savingRef.current) setForm((current) => ({ ...current, ...changes })) }
  // A server message (like a taken SKU) is about the value that was sent: editing the field retires it.
  const clearServer = (id) => serverErrors[id] && setServerErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))
  const field = (name, key) => ({
    id: `product-${name}`,
    value: form[key],
    error: errors[`product-${name}`],
    onChange: (event) => {
      update({ [key]: event.target.value })
      clearServer(`product-${name}`)
    },
  })
  const setVariant = (key, name, value) =>
    update({ variants: { ...form.variants, [key]: { ...(form.variants[key] ?? EMPTY_ROW), [name]: value } } })
  const addVariant = () => {
    const key = `manual:${++variantSeq}`
    update({ variants: { ...form.variants, [key]: { ...EMPTY_ROW, selection: {} } } })
  }
  const removeVariant = (key) => {
    const row = form.variants[key]
    if (key.startsWith('manual:') && !row.databaseId) {
      const variants = { ...form.variants }
      delete variants[key]
      update({ variants })
    } else setVariant(key, 'removed', true)
  }
  const setVariantOption = (key, group, valueKey) => setVariant(key, 'selection', {
    ...(form.variants[key]?.selection ?? {}), [group.uid]: valueKey,
  })
  const setMedia = (changes) => { if (!savingRef.current) setMediaState((current) => ({ ...current, ...changes })) }

  /** What typed stock lacks ('' when it is one): a whole number, 0 or more; empty only while never entered. */
  const stockProblem = (text, saved) => {
    const value = text.trim()
    if (!value) return saved.stockUnset ? '' : 'Enter the stock, 0 or more.'
    if (/^-\d+$/.test(value)) return 'Stock cannot be below 0.'
    return WHOLE.test(value) ? '' : 'Enter the stock as a whole number.'
  }
  /** Stock remains part of the Product aggregate until Save. */
  const liveStock = (key, saved) => ({
    error: stockProblem(form.variants[key]?.stock ?? '', saved) || errors[`variant-${key}-stock`],
    onChange: (event) => {
      setVariant(key, 'stock', event.target.value)
    },
  })

  /**
   * Writes the form (in `status`, by default the product's own) and keeps the
   * editor open: an existing product takes its saved state (nothing left
   * unsaved), a new one takes its own address. The toast confirms.
   */
  const API_FIELDS = { brandId: 'product-brand', categoryId: 'product-category', name: 'product-name', productSku: 'product-sku', basePriceCents: 'product-price', salePriceCents: 'product-sale', media: 'product-images', variants: 'product-variants' }
  async function prepareSaveOperation() {
    let key = operationKey.current ?? crypto.randomUUID()
    operationKey.current = key
    const operationDetails = { productId: product?.id ?? null, ...(product && { expectedRevision: expectedRevision.current ?? product.revision }) }
    let result
    try { result = await getProductSaveOperation(key) }
    catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'save_operation_not_found') throw error
    }
    if (!result) {
      try { result = await openProductSaveOperation(key, operationDetails) }
      catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'save_operation_expired') throw error
        key = crypto.randomUUID()
        operationKey.current = key
        result = await openProductSaveOperation(key, operationDetails)
      }
    }
    return { key, result }
  }

  async function uploadSelectedImages() {
    if (savingRef.current) return false
    const selected = media.pending.filter(({ clientImageKey, file }) => clientImageKey && file)
    if (!selected.length) return false
    savingRef.current = true
    setSaving(true)
    try {
      await draftWrite.current.catch(() => {})
      await writeProductDraft({ scope: draftScope, operationKey: operationKey.current, expectedRevision: expectedRevision.current, form: live, pending: selected.map(({ clientImageKey, file }) => ({ clientImageKey, file })), commitStarted: false, commitPayload: null })
      setSaveProgress('Checking upload status…')
      const { key, result } = await prepareSaveOperation()
      await writeProductDraft({ scope: draftScope, operationKey: key, expectedRevision: expectedRevision.current, form: live, pending: selected.map(({ clientImageKey, file }) => ({ clientImageKey, file })), commitStarted: false, commitPayload: null })
      if (result.operation?.state === 'completed') throw new ApiError(409, 'save_operation_completed', 'This save already completed. Save any later edits to start a new operation.')
      for (let index = 0; index < selected.length; index += 1) {
        const image = selected[index]
        const staged = result.operation?.images?.some(({ key: stagedKey, state }) => stagedKey === image.clientImageKey && ['staged', 'promoting'].includes(state))
        if (staged) {
          setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'staged', error: '' } : item) }))
          continue
        }
        setSaveProgress(`Uploading image ${index + 1} of ${selected.length}…`)
        setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'uploading', error: '' } : item) }))
        try {
          await uploadProductSaveImage(key, image)
          setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'staged', error: '' } : item) }))
        } catch (error) {
          setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'error', error: error.message } : item) }))
          throw error
        }
      }
      showToast('Images uploaded securely. Save the product to finish.')
      return true
    } catch (error) {
      showToast(error.message || 'Couldn’t upload the selected images. Retry Upload or Save.', 'error')
      return false
    } finally {
      setSaveProgress('')
      savingRef.current = false
      setSaving(false)
    }
  }

  async function store(status, acknowledge = false) {
    if (savingRef.current) return false
    savingRef.current = true
    setSaving(true)
    setServerErrors({})
    try {
      const payload = productPayload(buildProduct(live, context), catalog, acknowledge)
      const pendingFiles = media.pending.filter(({ clientImageKey, file }) => clientImageKey && file)
      setSaveProgress('Checking save status…')
      let { key, result } = await prepareSaveOperation()
      if (result.operation?.state === 'completed') {
        const samePayload = submittedPayload.current && JSON.stringify(submittedPayload.current) === JSON.stringify(payload)
        if (!samePayload) {
          const adapted = productForEditor(result.product)
          if (!product) {
            const baseline = formFor(adapted, { ...catalog, products: [adapted] })
            const nextKey = crypto.randomUUID()
            await draftWrite.current.catch(() => {})
            await removeProductDraft('new').catch(() => {})
            await writeProductDraft({ scope: `product:${adapted.id}`, operationKey: nextKey, expectedRevision: adapted.revision, form: live, pending: pendingFiles.map(({ clientImageKey, file }) => ({ clientImageKey, file })), commitStarted: false, commitPayload: null }).catch(() => setDraftNotice('The product saved, but this browser could not store the later local edits for recovery. Keep this page open.'))
            setProduct(adapted)
            setInitial(baseline)
            setForm(live)
            operationKey.current = nextKey
            expectedRevision.current = adapted.revision
            submittedPayload.current = null
            commitStarted.current = false
            draftEnabled.current = false
            allowNavigation.current = true
            navigate(`/admin/products/${adapted.id}`, { replace: true, state: location.state })
            showToast('The previous save completed. Your later edits were recovered.')
          } else {
            setProduct(adapted)
            setInitial(formFor(adapted, { ...catalog, products: [adapted] }))
            operationKey.current = crypto.randomUUID()
            expectedRevision.current = adapted.revision
            submittedPayload.current = null
            commitStarted.current = false
            setConflictReview({ latest: result.product, completed: true })
            setDraftNotice('A previous Save finished. Your later edits are still here and were not overwritten.')
            await writeProductDraft({ scope: draftScope, operationKey: operationKey.current, expectedRevision: adapted.revision, form: live, pending: pendingFiles.map(({ clientImageKey, file }) => ({ clientImageKey, file })), commitStarted: false, commitPayload: null })
          }
          return false
        }
      }
      if (result.operation?.state !== 'completed') {
        for (let index = 0; index < pendingFiles.length; index += 1) {
          const image = pendingFiles[index]
          const staged = result.operation?.images?.some(({ key: stagedKey, state: imageState }) => stagedKey === image.clientImageKey && ['staged', 'promoting'].includes(imageState))
          if (staged) {
            setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'staged', error: '' } : item) }))
            continue
          }
          setSaveProgress(`Uploading image ${index + 1} of ${pendingFiles.length}…`)
          setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'uploading', error: '' } : item) }))
          try {
            await uploadProductSaveImage(key, image)
            setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'staged', error: '' } : item) }))
          } catch (error) {
            setMediaState((current) => ({ ...current, pending: current.pending.map((item) => item.clientImageKey === image.clientImageKey ? { ...item, status: 'error', error: error.message } : item) }))
            throw error
          }
        }
        commitStarted.current = true
        submittedPayload.current = payload
        await draftWrite.current.catch(() => {})
        await writeProductDraft({ scope: draftScope, operationKey: key, expectedRevision: expectedRevision.current, form: live, pending: pendingFiles.map(({ clientImageKey, file }) => ({ clientImageKey, file })), commitStarted: true, commitPayload: payload }).catch(() => setDraftNotice('Local recovery storage is unavailable. Keep this tab open until the save completes.'))
        setSaveProgress('Saving product and image assignments…')
        result = { product: await commitProductSaveOperation(key, payload) }
      }
      let stored = result.product
      const adopt = (value) => {
        const adapted = productForEditor(value)
        setProduct(adapted)
        const saved = formFor(adapted, { ...catalog, products: [adapted] })
        setInitial(saved)
        setForm(saved)
        expectedRevision.current = adapted.revision
      }
      if (status && stored.status !== status) stored = await setAdminProductStatus(stored.id, status)
      draftEnabled.current = false
      commitStarted.current = false
      submittedPayload.current = null
      await draftWrite.current.catch(() => {})
      await removeProductDraft(draftScope).catch(() => {})
      releaseProductMedia(media.pending)
      mediaPreviews.current.clear()
      setMediaState((current) => ({ ...current, pending: [] }))
      adopt(stored)
      operationKey.current = crypto.randomUUID()
      expectedRevision.current = stored.revision
      draftEnabled.current = true
      setCheck(null)
      setStockWarning(false)
      setDraftNotice('')
      setConflictReview(null)
      if (!product) {
        allowNavigation.current = true
        navigate(`/admin/products/${stored.id}`, { replace: true, state: location.state })
      }
      showToast(status === 'active' ? 'Product activated.' : 'Product saved.')
      return true
    } catch (error) {
      if (error instanceof ApiError && error.code === 'stock_below_reserved') {
        setStockWarning(true)
      } else if (error instanceof ApiError && error.code === 'sku_taken') {
        const rows = variantRows(live.groups, live.variants)
        const found = Object.fromEntries(Object.entries(error.fields ?? { productSku: error.message }).map(([field, message]) => {
          const index = /^variants\.(\d+)\.sku$/.exec(field)?.[1]
          return [index == null ? API_FIELDS[field] ?? 'product-sku' : rows[index] ? `variant-${rows[index].key}-sku` : 'product-variants', message]
        }))
        setServerErrors(found)
        const variant = Object.keys(found).find((field) => /^variant-.+-sku$/.test(field))
        if (!found['product-sku'] && variant) setPanel('variants')
        setFocusId(found['product-sku'] ? 'product-sku' : variant ?? 'pe-manage-variants')
        showToast('Couldn’t save the product. Fix the highlighted fields.', 'error')
      } else if (error instanceof ApiError && error.code === 'product_changed') {
        setConflictReview({ revision: error.details?.revision ?? null, message: error.message })
        setServerErrors({ form: 'This product changed elsewhere. Your draft and selected images are saved locally; review the latest version before retrying.' })
        showToast('Product changed elsewhere. Review the latest version before retrying.', 'error')
      } else {
        const mapped = error instanceof ApiError && error.fields
          ? Object.fromEntries(Object.entries(error.fields).map(([field, message]) => [API_FIELDS[field] ?? field, message]))
          : { form: 'Product could not be saved. Your changes and images are still here; retry Save.' }
        setServerErrors(mapped)
        if (status === 'active') setCheck('activate')
        showToast(status === 'active' ? 'Product can’t be activated. Fix the highlighted fields.' : 'Couldn’t save the product. Your changes and images are still here; retry Save.', 'error')
      }
      return false
    } finally {
      setSaveProgress('')
      savingRef.current = false
      setSaving(false)
    }
  }

  /** The first problem takes the keyboard: its field on the page, else the Manage button of the card that holds it. */
  function focusFirst(found) {
    const keys = Object.keys(found)
    const panelName = ['media', 'options', 'variants'].find((name) => keys.some((key) => panelOf(key) === name))
    setFocusId(keys.find((key) => !panelOf(key)) ?? `pe-manage-${panelName}`)
  }

  /** Save requires Brand and Category and refuses malformed values (an unfinished Draft saves): an error toast, and each one marked where it is. */
  async function save(event) {
    event.preventDefault()
    const found = productErrors(live)
    if (Object.keys(found).length === 0) {
      await store()
      return
    }
    setCheck('save')
    showToast('Couldn’t save the product. Fix the highlighted fields.', 'error')
    focusFirst(found)
  }

  /**
   * Activate checks what the editor shows, all of it, before anything
   * changes: the activation contract and any malformed field. One problem
   * keeps the product as it is: an error toast, and every problem marked
   * where it is. Otherwise it is saved as Active in one write (unsaved edits
   * included: they are what was checked).
   */
  async function activate() {
    const found = { ...readiness(live).errors, ...productErrors(live) }
    if (Object.keys(found).length === 0) {
      await store('active')
      return
    }
    setCheck('activate')
    showToast('Product can’t be activated. Fix the highlighted fields.', 'error')
    focusFirst(found)
  }

  async function reviewLatestProduct() {
    if (!product) return
    try {
      const latest = await getAdminProduct(product.id)
      setConflictReview((current) => ({ ...current, latest }))
    } catch { showToast('The latest product version could not be loaded. Try again.', 'error') }
  }

  async function keepDraftAfterReview() {
    if (!conflictReview?.latest || !product) return
    const latest = productForEditor(conflictReview.latest)
    try {
      try { await rebaseProductSaveOperation(operationKey.current, latest.revision) }
      catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'save_operation_not_found') throw error
        operationKey.current = crypto.randomUUID()
      }
      expectedRevision.current = latest.revision
      setProduct(latest)
      setInitial(formFor(latest, { ...catalog, products: [latest] }))
      setConflictReview(null)
      setServerErrors({})
      await writeProductDraft({ scope: draftScope, operationKey: operationKey.current, expectedRevision: latest.revision, form, pending: media.pending.map(({ clientImageKey, file }) => ({ clientImageKey, file })), commitStarted: false, commitPayload: null })
      submittedPayload.current = null
      commitStarted.current = false
      setDraftNotice('Your draft is based on the version you reviewed. Save again to apply it.')
    } catch { showToast('The product changed again. Load the latest version and review it before retrying.', 'error') }
  }

  async function discardDraftForLatest() {
    if (!conflictReview?.latest || !product) return
    const latest = productForEditor(conflictReview.latest)
    releaseProductMedia(media.pending)
    mediaPreviews.current.clear()
    setMediaState((current) => ({ ...current, pending: [] }))
    const baseline = formFor(latest, { ...catalog, products: [latest] })
    setProduct(latest)
    setInitial(baseline)
    setForm(baseline)
    setConflictReview(null)
    setServerErrors({})
    expectedRevision.current = latest.revision
    operationKey.current = crypto.randomUUID()
    commitStarted.current = false
    submittedPayload.current = null
    await removeProductDraft(draftScope).catch(() => {})
    setDraftNotice('Loaded the latest saved version; the local draft was discarded.')
  }

  const lifecycle = product ? productLifecycle(product) : 'draft'
  async function remove() {
    if (saving) return
    setSaving(true)
    try {
      await deleteAdminProduct(product.id)
      allowNavigation.current = true
      navigate(backTo)
      showToast('Product deleted.')
    } catch (error) {
      setConfirming(false)
      // Archive-only once ever ordered (D26): offer the way out instead of an error.
      if (error instanceof ApiError && error.code === 'product_ordered') {
        if (lifecycle === 'archived') showToast('This product appears in orders, so it can’t be deleted. It stays archived.', 'error')
        else setArchiveOffer(true)
      } else setServerErrors({ form: 'Product was not deleted. Nothing changed; try again.' })
    } finally {
      setSaving(false)
    }
  }

  async function moveStatus(status) {
    if (status === 'active') return activate()
    try {
      const stored = productForEditor(await setAdminProductStatus(product.id, status))
      setProduct(stored)
      showToast(status === 'draft' ? 'Product returned to Draft.' : 'Product archived.')
    } catch { showToast('Product status could not be changed. Try again.', 'error') }
  }

  // Options: archive / reactivate what was saved, remove what was only added ----------
  const setGroup = (index, changes) =>
    update({ groups: form.groups.map((group, i) => (i === index ? { ...group, ...changes } : group)) })
  const setValue = (index, position, changes) =>
    setGroup(index, { values: form.groups[index].values.map((value, i) => (i === position ? { ...value, ...changes } : value)) })
  function addOption() {
    update({ groups: [...form.groups, { uid: newKey(), id: '', name: '', active: true, isNew: true, values: [newValue()] }] })
    setFocusId(`product-group-${form.groups.length}`)
  }
  function removeOption(index) {
    update({ groups: form.groups.filter((_, i) => i !== index) })
    setFocusId('pe-add-option')
  }
  function addValue(index) {
    setGroup(index, { values: [...form.groups[index].values, newValue()] })
    setFocusId(`product-group-${index}-value-${form.groups[index].values.length}`)
  }
  function removeValue(index, position) {
    setGroup(index, { values: form.groups[index].values.filter((_, i) => i !== position) })
    setFocusId(`product-group-${index}-values`)
  }

  // Media: images from this device (chosen or dropped), then uploaded; order, archive, restore ---------
  const spaces = MAX_IMAGES - form.images.length
  const room = spaces
  const isUploading = saving && Boolean(saveProgress)
  const cardMenu = (src) => `[data-image="${CSS.escape(src)}"] .admin-row-action`
  function openMedia() {
    setMediaState((current) => ({ ...current, refused: [], summary: null, over: false }))
    setPanel('media')
  }
  /** Chosen files join the gallery immediately and receive stable keys for the staged-save API. */
  function choose(files) {
    if (savingRef.current) return
    const selected = selectProductMedia(files, room)
    const keyed = selected.pending.map((item) => {
      const clientImageKey = crypto.randomUUID()
      mediaPreviews.current.add(item.src)
      return { ...item, clientImageKey, stagedImageKey: clientImageKey, id: clientImageKey }
    })
    setForm((current) => ({ ...current, images: [...current.images, ...keyed.map((item) => ({ ...item, fileName: item.file.name, alt: '' }))] }))
    setMedia({ pending: [...media.pending, ...keyed], refused: selected.refused, summary: null, over: false })
  }
  function moveImage(index, to) {
    const images = [...form.images]
    const [moved] = images.splice(index, 1)
    images.splice(to, 0, moved)
    update({ images })
    setFocusId(cardMenu(moved.src))
  }
  function archiveImage(index) {
    if (savingRef.current) return
    const target = form.images[index]
    const pending = media.pending.find((item) => item.clientImageKey === target.stagedImageKey)
    if (pending) {
      releaseProductMedia([pending])
      mediaPreviews.current.delete(pending.src)
      setMedia({ pending: media.pending.filter((item) => item !== pending) })
    }
    const images = form.images.filter((_, i) => i !== index)
    if (pending) {
      update({ images })
      setFocusId(images[index] ? cardMenu(images[index].src) : 'pe-media-drop')
      return
    }
    update({ images, archivedImages: [form.images[index], ...form.archivedImages] })
    const next = images[index] ?? images[index - 1]
    setFocusId(next ? cardMenu(next.src) : 'pe-media-drop')
  }
  function restoreImage(index) {
    if (room <= 0) return
    const archivedImages = form.archivedImages.filter((_, i) => i !== index)
    update({ images: [...form.images, form.archivedImages[index]], archivedImages })
    const next = archivedImages[index] ?? archivedImages[index - 1]
    setFocusId(next ? cardMenu(next.src) : 'pe-media-tab-active')
  }
  function switchTab(tab, focus = false) {
    setMedia({ tab })
    if (focus) setFocusId(`pe-media-tab-${tab}`)
  }

  const rows = variantRows(form.groups, form.variants)
  const valued = liveGroups(form.groups)
  const activeGroups = form.groups.filter((group) => group.active).length
  // Each card's lines: exactly what its dialog still needs (the dialog marks each field). Activate's own
  // variant lines name the variants; a field's own message is placed ("Size: 42 sale price — …").
  const placed = (key, message) => `${fieldPlace(key, form)} — ${message}`
  const inPanel = (name) => Object.entries(errors).filter(([key]) => panelOf(key) === name)
  const problems = {
    media: inPanel('media').map(([key, message]) => (key === 'product-images' ? message : placed(key, message))),
    options: inPanel('options').map(([key, message]) => (key.endsWith('-values') ? message : placed(key, message))),
    variants: [...ready.lines, ...inPanel('variants').filter(([key]) => !(key in ready.errors)).map(([key, message]) => placed(key, message))],
  }
  const problemList = (name) =>
    problems[name].length > 0 && (
      <ul className="admin-reasons pe-module__error" id={`pe-${name}-problems`}>
        {problems[name].map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    )
  const manage = (name) => ({
    id: `pe-manage-${name}`,
    'aria-haspopup': 'dialog',
    'aria-describedby': problems[name].length ? `pe-${name}-problems` : undefined,
    onClick: () => (name === 'media' ? openMedia() : setPanel(name)),
  })
  const configurable = liveGroups(form.groups).length > 0
  const previewSku = (values) =>
    variantSku({ sku: form.sku.trim() || 'SKU' }, { options: Object.fromEntries(values.map((value, i) => [i, value])) })
  const stocks = rows.map(({ key }) => live.variants[key]?.stock.trim() ?? '')
  const inStock = stocks.reduce((sum, stock) => sum + (Number(stock) || 0), 0)
  const cover = form.images[0]
  const close = () => setPanel(null)
  const closeMedia = () => {
    if (saving) return
    setPanel(null)
  }
  const groupNames = valued.map((group) => group.name.trim()).filter(Boolean)
  const basePrice = MONEY.test(form.basePrice.trim()) ? toCents(form.basePrice) : null
  const imageIds = new Set(form.images.map(mediaId))
  const menuItems = product && [
    ...MOVES[lifecycle].map((to) => ({
      ...MOVE_ITEMS[to],
      disabled: saving || undefined,
      disabledReason: saving ? 'Wait for the current save to finish.' : undefined,
      onSelect: () => moveStatus(to),
    })),
    { label: 'Delete product', icon: 'trash', tone: 'danger', disabled: saving || undefined, disabledReason: saving ? 'Wait for the current save to finish.' : undefined, onSelect: () => setConfirming(true) },
  ]

  return (
    <div className="admin-page pe-page">
      <div className="pe-top">{back}</div>

      <header className="pe-head">
        <span className="pe-thumb">{cover ? <img src={cover.src} alt="" /> : <span>No image</span>}</span>
        <div className="pe-head__titleline">
          <h1 className="pe-head__title">{product ? productName(product) : 'New product'}</h1>
          <StatusBadge status={lifecycle} />
          {dirty && <Badge tone="warning">Unsaved changes</Badge>}
        </div>
        <div className="pe-head__actions">
          <Button type="submit" form="product-form" className="button--compact" loading={saving} loadingText="Saving…">
            Save<span className="visually-hidden"> product</span>
          </Button>
          {product && <RowMenu label={`Actions for ${productName(product)}`} items={menuItems} />}
        </div>
      </header>

      <form id="product-form" className="admin-editor" onSubmit={save} noValidate aria-busy={saving || undefined}>
        {(errors.form || draftNotice || saveProgress) && <div className="admin-editor__status">
          {errors.form && <p className="field__message field__message--error" role="alert">{errors.form}</p>}
          {draftNotice && <p className="admin-hint" role="status">{draftNotice}</p>}
          {saveProgress && <p className="admin-hint" role="status" aria-live="polite">{saveProgress}</p>}
        </div>}
        <div className="admin-editor__main" inert={saving}>
          <Card title="Product basics" icon="products" description="Set the essential information about your product.">
            <div className="admin-fields pe-fields">
              <Input {...field('name', 'name')} label="Name" maxLength={80} required />
              <div className="pe-row pe-row--2">
                <Select {...field('brand', 'brandSlug')} label="Brand" required>
                  <option value="">Choose a brand</option>
                  {catalog.brands.map((brand) => (
                    <option key={brand.slug} value={brand.slug}>
                      {brand.name}
                      {isActive(brand) ? '' : ' (archived)'}
                    </option>
                  ))}
                </Select>
                <Select {...field('category', 'category')} label="Category" required>
                  <option value="">Choose a category</option>
                  {flattenTree(catalog.categories).map(({ node }) => (
                    <option key={node.slug} value={node.slug}>
                      {categoryPath(catalog.categories, node.slug)}
                      {isActive(node) ? '' : ' (archived)'}
                    </option>
                  ))}
                </Select>
              </div>
              <div className={`pe-row ${configurable ? 'pe-row--2' : 'pe-row--3'}`}>
                {/* A configurable product has no product SKU: each variant has its own. */}
                {!configurable && <Input {...field('sku', 'sku')} label="SKU" maxLength={24} required />}
                <Input {...field('price', 'basePrice')} label="Base price (USD)" inputMode="decimal" required />
                <Input {...field('sale', 'salePrice')} label={optional('Sale price')} inputMode="decimal" />
              </div>
              <p className="admin-hint">{configurable ? 'Each variant has its own SKU. ' : ''}Variants without a price of their own use these prices.</p>

              <fieldset className="pe-flags pe-row pe-row--3">
                <legend className="visually-hidden">Storefront picks</legend>
                <Checkbox
                  id="product-best-seller"
                  checked={form.isBestSeller}
                  onChange={(event) => update({ isBestSeller: event.target.checked })}
                  label="Best Seller"
                  description="Joins Best Sellers on Home, with its badge."
                />
                <Checkbox
                  id="product-kd"
                  checked={form.isKdRecommendation}
                  onChange={(event) => update({ isKdRecommendation: event.target.checked })}
                  label="KD Recommendation"
                  description="kd’s pick, on Home and in the cart."
                />
                {form.isKdRecommendation && (
                  <Input {...field('kd-order', 'kdOrder')} label="KD order" inputMode="numeric" helperText="1 shows first; the others move down." />
                )}
              </fieldset>
            </div>
          </Card>

          <Card title="Description and details" icon="content" description="Shown under the name on the product page.">
            <div className="admin-fields pe-fields">
              <Textarea
                {...field('description', 'description')}
                label={optional('Description')}
                maxLength={1000}
                helperText={`${form.description.length} / 1000 characters`}
              />
            </div>
          </Card>
        </div>

        <div className="admin-editor__side" inert={saving}>
          <section className={`admin-card pe-media${problems.media.length ? ' has-error' : ''}`} aria-labelledby="pe-media-title">
            <span className="pe-thumb pe-thumb--small">{cover ? <img src={cover.src} alt="" /> : <span>No image</span>}</span>
            <div className="pe-media__text">
              <h2 className="type-title" id="pe-media-title">
                Product media
              </h2>
              <p className="admin-card__description">{form.images.length ? plural(form.images.length, 'image') : 'No images yet'}</p>
            </div>
            <Button variant="secondary" className="pe-media__manage" {...manage('media')}>
              Manage media
            </Button>
            {problemList('media')}
          </section>

          <div className="pe-modules">
            <Card
              title="Product options"
              icon="options"
              description="Manage product options like color or size."
              className={`pe-module${problems.options.length ? ' has-error' : ''}`}
            >
              <p className="pe-module__count">{plural(activeGroups, 'option type')}</p>
              <p className="admin-hint">{groupNames.length ? groupNames.join(', ') : 'Sold as one item.'}</p>
              <button className="pe-module__manage" type="button" {...manage('options')}>
                Manage options
                <Icon name="next" size={16} />
              </button>
              {problemList('options')}
            </Card>

            <Card
              title="Product variants"
              icon="variants"
              description="Manage each variant’s price and stock."
              className={`pe-module${problems.variants.length ? ' has-error' : ''}`}
            >
              <p className="pe-module__count">{plural(rows.length, 'variant')}</p>
              <p className="admin-hint">
                {inStock} in stock · {stocks.filter((stock) => stock === '0').length} sold out
                {stocks.includes('') && ` · ${stocks.filter((stock) => stock === '').length} without stock entered`}
              </p>
              <button className="pe-module__manage" type="button" {...manage('variants')}>
                Manage variants
                <Icon name="next" size={16} />
              </button>
              {problemList('variants')}
            </Card>
          </div>
        </div>
      </form>

      <Modal
        className="admin-modal pe-dialog pe-dialog--media"
        closeOnBackdrop
        open={panel === 'media'}
        onClose={closeMedia}
        title="Manage product media"
        actions={
          <>
            <p className="pe-dialog__count">
              {form.images.length} of {MAX_IMAGES} active images{media.pending.length > 0 && `; ${media.pending.length} waiting for Save`}.
            </p>
            <Button className="button--compact" onClick={closeMedia} disabled={isUploading}>
              Done
            </Button>
          </>
        }
      >
        <div className="pe-segment" role="tablist" aria-label="Product media">
          {MEDIA_TABS.map(([tab, label]) => (
            <button
              key={tab}
              className="pe-segment__tab"
              type="button"
              role="tab"
              id={`pe-media-tab-${tab}`}
              aria-selected={media.tab === tab}
              aria-controls={`pe-media-${tab}`}
              tabIndex={media.tab === tab ? 0 : -1}
              onClick={() => switchTab(tab)}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
                event.preventDefault()
                switchTab(tab === 'active' ? 'archived' : 'active', true)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="pe-media-note">
          Add this product’s images from your device. Changes apply to the product when you save it, gallery order included.
        </p>

        <section className="pe-media-panel" role="tabpanel" id="pe-media-active" aria-labelledby="pe-media-tab-active" aria-busy={isUploading || undefined} hidden={media.tab !== 'active'}>
          {/* The file input is the control (click, tap or keyboard opens the device's picker); the panel around it takes drops. */}
          <label
            className={`pe-drop${media.over ? ' is-over' : ''}`}
            onDragOver={(event) => {
              event.preventDefault()
              if (!media.over) setMedia({ over: true })
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) setMedia({ over: false })
            }}
            onDrop={(event) => {
              event.preventDefault()
              choose([...event.dataTransfer.files])
            }}
          >
            <input
              className="visually-hidden"
              type="file"
              id="pe-media-drop"
              multiple
              accept={PRODUCT_MEDIA_TYPES.join(',')}
              disabled={room <= 0 || isUploading}
              aria-label="Choose one or more product images"
              aria-describedby="pe-media-formats pe-media-limits"
              onChange={(event) => {
                choose([...event.target.files])
                event.target.value = ''
              }}
            />
            <Icon name="upload" size={20} />
            <span className="pe-drop__title">Drop images here or click to choose</span>
            <span className="pe-drop__hint" id="pe-media-formats">JPEG, PNG, or WebP · 3 MB maximum each</span>
            <span className="pe-drop__hint">Choose multiple · {MAX_IMAGES} active images maximum</span>
          </label>
          {media.refused.length > 0 && (
            <div role="alert">
              <ul className="admin-reasons pe-media-refused">
                {media.refused.map((line, index) => (
                  <li key={`${index}-${line}`}>{line}</li>
                ))}
              </ul>
            </div>
          )}
          <p className="pe-media-limits" id="pe-media-limits">
            {room > 0
              ? `${plural(room, 'space')} remaining.`
              : spaces > 0
                ? 'No space remaining after the selected images.'
                : 'The gallery is full: archive an image to add another.'}{' '}
            Selected files save with the product. Remove an image here to keep it out of the gallery.
          </p>
          <Button className="pe-upload" disabled={!media.pending.some(({ clientImageKey, file }) => clientImageKey && file) || isUploading} loading={isUploading} loadingText="Uploading…" onClick={uploadSelectedImages}>
            Upload selected images{media.pending.length > 0 ? ` (${media.pending.length})` : ''}
          </Button>
          {saveProgress && <p className="pe-media-summary is-warning" role="status" aria-live="polite">{saveProgress}</p>}
          {errors['product-images'] && <p className="field__message field__message--error pe-media-error">{errors['product-images']}</p>}
          {form.images.length === 0 ? (
            <p className="pe-empty">No images yet: the storefront shows its empty photo slot.</p>
          ) : (
            <ol className="pe-media-grid" aria-label="Product images, the first is the primary image">
              {form.images.map((image, index) => {
                const pendingUpload = media.pending.find((item) => item.clientImageKey === image.stagedImageKey)
                return (
                  <li className={`pe-media-card${index === 0 ? ' is-primary' : ''}`} key={image.src} data-image={image.src}>
                    <div className="pe-media-card__preview">
                      <img src={image.src} alt="" />
                      {index === 0 && <span className="pe-media-card__primary">Primary</span>}
                      {pendingUpload && <span className={`pe-media-card__upload is-${pendingUpload.status}`} role="status">
                        {pendingUpload.status === 'pending' ? 'Ready to save' : pendingUpload.status === 'uploading' ? 'Uploading…' : pendingUpload.status === 'staged' ? 'Uploaded securely' : 'Upload failed · Save to retry'}
                      </span>}
                      <RowMenu
                        label={`Actions for image ${index + 1}`}
                        items={[
                          ...(index > 0
                            ? [
                                { label: 'Make primary', icon: 'primary', onSelect: () => moveImage(index, 0) },
                                { label: 'Move earlier', icon: 'back', onSelect: () => moveImage(index, index - 1) },
                              ]
                            : []),
                          ...(index < form.images.length - 1 ? [{ label: 'Move later', icon: 'next', onSelect: () => moveImage(index, index + 1) }] : []),
                          { label: 'Archive', icon: 'archive', tone: 'warning', onSelect: () => archiveImage(index) },
                        ]}
                      />
                    </div>
                    <div className="pe-media-card__caption">
                      {image.alt && <p className="pe-media-card__label">{image.alt}</p>}
                      <p className="pe-media-card__file">{fileName(image)}</p>
                      {pendingUpload?.error && <p className="pe-media-card__error" role="alert">{pendingUpload.error}</p>}
                    </div>
                  </li>
                )
              })}
            </ol>
          )}
        </section>

        <section className="pe-media-panel" role="tabpanel" id="pe-media-archived" aria-labelledby="pe-media-tab-archived" hidden={media.tab !== 'archived'}>
          {form.archivedImages.length === 0 ? (
            <p className="admin-hint">No archived images.</p>
          ) : (
            <>
            {room <= 0 && <p className="admin-hint pe-media-full">No space available: remove a selected image or archive an active image to restore one.</p>}
            <ol className="pe-media-grid" aria-label="Archived images">
              {form.archivedImages.map((image, index) => (
                <li className="pe-media-card" key={image.src} data-image={image.src}>
                  <div className="pe-media-card__preview">
                    <img src={image.src} alt="" />
                    {room > 0 && (
                      <RowMenu
                        label={`Actions for archived image ${index + 1}`}
                        items={[{ label: 'Restore', icon: 'restore', tone: 'success', onSelect: () => restoreImage(index) }]}
                      />
                    )}
                  </div>
                  <div className="pe-media-card__caption">
                    <p className="pe-media-card__label">{image.alt}</p>
                    <p className="pe-media-card__file">{fileName(image)}</p>
                  </div>
                </li>
              ))}
            </ol>
            </>
          )}
        </section>
      </Modal>

      <Modal
        className="admin-modal pe-dialog pe-dialog--wide pe-dialog--options"
        closeOnBackdrop
        open={panel === 'options'}
        onClose={close}
        title="Product options"
      >
        <div className="pe-dialog__bar">
          <p className="pe-count">
            {activeGroups} active option groups
          </p>
          <Button className="button--compact" id="pe-add-option" onClick={addOption}>
            <Icon name="plus" size={16} />
            Add option
          </Button>
        </div>
        <div className="pe-options">
          {form.groups.length === 0 && <p className="pe-empty">No options: the product is sold as one item.</p>}
          {form.groups.map((group, index) => {
            const title = group.name.trim() || `Option ${index + 1}`
            const live = group.values.filter((value) => value.active).length
            const valuesError = errors[`product-group-${index}-values`]
            return (
              <fieldset className="pe-option" key={group.uid}>
                <legend className="visually-hidden">{title}</legend>
                <div className="pe-option__head">
                  <div className="pe-option__titles">
                    <p className="pe-option__title" aria-hidden="true">
                      {title}
                    </p>
                    <p className="pe-option__badges">
                      <StatusBadge status={group.active ? 'active' : 'archived'} />
                      <Badge tone="brand">{plural(live, 'active value')}</Badge>
                    </p>
                  </div>
                  {group.isNew ? (
                    <button className="pe-soft-button" type="button" onClick={() => removeOption(index)}>
                      Remove<span className="visually-hidden"> option {title}</span>
                    </button>
                  ) : (
                    <button
                      className="pe-soft-button"
                      type="button"
                      onClick={() => setGroup(index, { active: !group.active })}
                    >
                      {group.active ? 'Archive' : 'Reactivate'}
                      <span className="visually-hidden"> option {title}</span>
                    </button>
                  )}
                </div>
                <Input
                  id={`product-group-${index}`}
                  label="Option type"
                  placeholder="e.g. Size"
                  value={group.name}
                  maxLength={24}
                  error={errors[`product-group-${index}`]}
                  onChange={(event) => setGroup(index, { name: event.target.value })}
                />
                <div className="pe-values">
                  <div className="pe-values__head">
                    <p className="pe-values__title">
                      Values{' '}
                      <span className="pe-values__count">
                        {live}/{MAX_VALUES} active
                      </span>
                    </p>
                    {live < MAX_VALUES && (
                      <button
                        className="pe-text-button"
                        type="button"
                        id={`product-group-${index}-values`}
                        aria-describedby={valuesError ? `product-group-${index}-values-message` : undefined}
                        onClick={() => addValue(index)}
                      >
                        <Icon name="plus" size={16} />
                        Add value<span className="visually-hidden"> to {title}</span>
                      </button>
                    )}
                  </div>
                  <p className="pe-values__note">Price adjustments are added to the product base price.</p>
                  {valuesError && (
                    <p className="field__message field__message--error" id={`product-group-${index}-values-message`}>
                      {valuesError}
                    </p>
                  )}
                  {group.values.length === 0 ? (
                    <p className="admin-hint">No values yet. Add the first choice shoppers can pick.</p>
                  ) : (
                    <ul className="pe-values__list">
                      {group.values.map((value, position) => {
                        const name = value.label.trim() || `value ${position + 1}`
                        const adjustId = `product-group-${index}-adjust-${position}`
                        const adjustError = errors[adjustId]
                        return (
                          <li className="pe-value" key={value.key}>
                            <Input
                              id={`product-group-${index}-value-${position}`}
                              label={
                                <>
                                  Option value<span className="visually-hidden"> {position + 1} of {title}</span>
                                </>
                              }
                              value={value.label}
                              maxLength={24}
                              error={errors[`product-group-${index}-value-${position}`]}
                              onChange={(event) => setValue(index, position, { label: event.target.value })}
                            />
                            <div className="field pe-adjust">
                              <label className="field__label" htmlFor={adjustId}>
                                Price adjustment <span className="field__optional">(optional)</span>
                                <span className="visually-hidden">
                                  {' '}
                                  for {name}, in US dollars
                                </span>
                              </label>
                              <span className="pe-money">
                                <input
                                  id={adjustId}
                                  className="field__control"
                                  inputMode="decimal"
                                  placeholder="0.00"
                                  value={value.adjustment}
                                  aria-invalid={adjustError ? true : undefined}
                                  aria-describedby={adjustError ? `${adjustId}-message` : undefined}
                                  onChange={(event) => setValue(index, position, { adjustment: event.target.value })}
                                />
                                <span className="pe-money__unit" aria-hidden="true">
                                  USD
                                </span>
                              </span>
                              {adjustError && (
                                <span className="field__message field__message--error" id={`${adjustId}-message`}>
                                  {adjustError}
                                </span>
                              )}
                            </div>
                            <StatusBadge status={value.active ? 'active' : 'archived'} />
                            {value.isNew ? (
                              <button className="pe-text-button pe-value__action" type="button" onClick={() => removeValue(index, position)}>
                                Remove<span className="visually-hidden"> {name}</span>
                              </button>
                            ) : (
                              <button
                                className="pe-text-button pe-value__action"
                                type="button"
                                disabled={!value.active && live >= MAX_VALUES}
                                onClick={() => setValue(index, position, { active: !value.active })}
                              >
                                {value.active ? 'Archive' : 'Reactivate'}
                                <span className="visually-hidden"> {name}</span>
                              </button>
                            )}
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              </fieldset>
            )
          })}
        </div>
      </Modal>

      <Modal
        className="admin-modal pe-dialog pe-dialog--variants"
        closeOnBackdrop
        open={panel === 'variants'}
        onClose={close}
        title="Product variants"
        actions={
          <Button className="button--compact" onClick={close}>
            Done
          </Button>
        }
      >
        <div className="pe-dialog__bar">
          <p className="pe-count">
            {plural(rows.length, 'variant')} · {inStock} in stock
          </p>
          {valued.length > 0 && <Button className="button--compact" onClick={addVariant}>Add variant</Button>}
        </div>
        <p className="pe-variants__note">
          {valued.length
            ? 'Add only the combinations you stock. Each variant needs its own SKU, stock (0 means sold out) and a gallery image before activation.'
            : 'Sold as one item, under the product’s SKU and photos. To activate the product, its stock must be above 0.'}{' '}
          An empty price follows the calculated price (base price plus adjustments). Low-stock thresholds are set in Inventory.
          {product && ' Stock is shared with Inventory: a saved variant’s stock changes as you type; the other fields save with the product.'}
        </p>
        {errors['product-variants'] && (
          <p className="field__message field__message--error pe-variants__error">{errors['product-variants']}</p>
        )}
        <ol className="pe-variants">
          {rows.map(({ key, values, picked, extraCents, incomplete }) => {
            const row = live.variants[key] ?? EMPTY_ROW
            const title = values.length ? variantTitle(valued, values) : 'Single item'
            const named = (label) => (
              <>
                {label}
                <span className="visually-hidden">, {title}</span>
              </>
            )
            const cell = (name) => ({
              id: `variant-${key}-${name}`,
              value: row[name],
              error: errors[`variant-${key}-${name}`],
              onChange: (event) => {
                setVariant(key, name, event.target.value)
                clearServer(`variant-${key}-${name}`)
              },
            })
            const own = row.price.trim() !== ''
            const stock = WHOLE.test(row.stock.trim()) ? Number(row.stock) : null
            // Saved: its stock is the catalogue record Inventory shares (liveStock).
            const saved = savedVariant(product, key)
            const threshold = saved?.lowStockThreshold
            const calculated = basePrice == null ? null : basePrice + extraCents
            // A variant of an option needs its own SKU to activate; the single item's falls back to the product's.
            const sku = row.sku.trim() || (values.length ? 'not set' : previewSku(values))
            const missing = errors[`variant-${key}`]
            const marked = missing || ['sku', 'price', 'sale', 'stock', 'image'].some((name) => errors[`variant-${key}-${name}`])
            return (
              <li className={`pe-variant${marked ? ' has-error' : ''}`} key={key}>
                <div className="pe-variant__head">
                  <div className="pe-variant__identity">
                    <h3 className="pe-variant__title">{title}</h3>
                    <p className="pe-variant__meta">
                      <span>
                        SKU <span className="admin-sku">{sku}</span>
                      </span>
                      {/* The same Available-based state as Inventory: On hand less what orders hold. */}
                      {stock != null && <StatusBadge status={stockStatus(Math.max(stock - (saved?.reserved ?? 0), 0), threshold ?? null)} />}
                    </p>
                  </div>
                  {valued.length > 0 && (
                    <button
                      className={`pe-icon-action${key.startsWith('manual:') && !row.databaseId ? ' is-danger' : ''}`}
                      type="button"
                      aria-label={`${key.startsWith('manual:') && !row.databaseId ? 'Remove' : 'Deactivate'} variant ${title}`}
                      title={key.startsWith('manual:') && !row.databaseId ? 'Remove variant' : 'Deactivate variant'}
                      disabled={saving}
                      onClick={() => removeVariant(key)}
                    >
                      <Icon name={key.startsWith('manual:') && !row.databaseId ? 'trash' : 'archive'} size={16} />
                    </button>
                  )}
                </div>
                {missing && <p className="field__message field__message--error">{missing}</p>}
                <div className="pe-variant__strip">
                  {valued.length > 0 && (
                    <div className="pe-variant__fields">
                      {valued.map((group, i) => (
                        <Select key={group.uid} id={`variant-${key}-option-${group.uid}`} label={`${group.name.trim() || `Option ${i + 1}`} choice`}
                          value={incomplete ? (row.selection?.[group.uid] ?? '') : picked[i]?.key ?? ''}
                          onChange={(event) => setVariantOption(key, group, event.target.value)}>
                          <option value="">Choose {group.name.trim() || 'option'}</option>
                          {group.values.map((value) => <option key={value.key} value={value.key}>{value.label}</option>)}
                        </Select>
                      ))}
                    </div>
                  )}
                  <dl className="pe-variant__pricing">
                    <div>
                      <dt>Calculated price</dt>
                      <dd>{calculated == null ? '—' : formatPrice(calculated)}</dd>
                    </div>
                    <div>
                      <dt>Pricing</dt>
                      <dd>{own ? <span className="pe-override">Manual override</span> : 'Calculated'}</dd>
                    </div>
                  </dl>
                  {own && (
                    <button className="pe-text-button" type="button" onClick={() => setVariant(key, 'price', '')}>
                      Reset<span className="visually-hidden"> {title} to the calculated price</span>
                    </button>
                  )}
                </div>
                <div className="pe-variant__fields">
                  <Input
                    {...cell('sku')}
                    label={named(values.length ? 'SKU' : optional('SKU'))}
                    placeholder={values.length ? undefined : previewSku(values)}
                    maxLength={32}
                  />
                  <Input
                    {...cell('price')}
                    label={named('Regular price (USD)')}
                    placeholder={calculated == null ? '0' : toDollars(calculated)}
                    inputMode="decimal"
                  />
                  <Input {...cell('sale')} label={named(optional('Sale price'))} placeholder={form.salePrice} inputMode="decimal" />
                  <Input
                    {...cell('stock')}
                    {...(saved && liveStock(key, saved))}
                    label={named('On hand')}
                    inputMode="numeric"
                    helperText={saved ? `Reserved ${saved.reserved ?? 0} · Available ${Math.max((Number(row.stock) || 0) - (saved.reserved ?? 0), 0)}` : undefined}
                  />
                  <Select
                    id={`variant-${key}-image`}
                    label={named(values.length ? 'Gallery image' : optional('Gallery image'))}
                    value={imageIds.has(row.image) ? row.image : ''}
                    error={errors[`variant-${key}-image`]}
                    onChange={(event) => setVariant(key, 'image', event.target.value)}
                  >
                    <option value="">No gallery image: main photo</option>
                    {/* This product's active images only: an archived one is no longer offered (or kept). */}
                    {form.images.map((image, index) => (
                      <option key={image.src} value={mediaId(image)}>
                        Image {index + 1}: {fileName(image)}
                      </option>
                    ))}
                  </Select>
                </div>
              </li>
            )
          })}
        </ol>
      </Modal>

      <Modal
        open={Boolean(conflictReview)}
        onClose={() => setConflictReview(null)}
        title={conflictReview?.completed ? 'Save completed with later edits pending' : 'Review the latest product version'}
        actions={
          conflictReview?.completed
            ? <Button className="button--compact" onClick={() => setConflictReview(null)}>Continue editing</Button>
            : conflictReview?.latest
              ? <>
                  <Button variant="secondary" onClick={discardDraftForLatest}>Discard draft and load latest</Button>
                  <Button className="button--compact" onClick={keepDraftAfterReview}>Keep my draft and retry</Button>
                </>
              : <Button className="button--compact" onClick={reviewLatestProduct}>Load latest version</Button>
        }
      >
        {conflictReview?.completed ? (
          <p>The previous Save completed. Your newer local edits and selected images remain in the editor. Review the saved version, then Save again to apply those later edits.</p>
        ) : conflictReview?.latest ? (
          <>
            <p><strong>Latest saved version:</strong> {conflictReview.latest.name || 'Untitled product'} · {conflictReview.latest.revision}</p>
            <p>Your draft remains intact. Keeping it will save the reviewed draft against this latest revision; fields changed by another editor may be replaced by your draft.</p>
          </>
        ) : (
          <p>{conflictReview?.message ?? 'This product changed after you opened it. Your draft is preserved locally. Load the latest version to compare before retrying.'}</p>
        )}
      </Modal>

      {product && (
        <ConfirmDialog
          open={confirming}
          onCancel={() => setConfirming(false)}
          onConfirm={remove}
          title={`Permanently delete ${productName(product)}?`}
          message="Only a product that was never ordered can be deleted. Historical orders will remain unchanged."
          confirmLabel="Delete product"
          danger
          busy={saving}
        />
      )}
      {product && (
        <ConfirmDialog
          open={archiveOffer}
          onCancel={() => setArchiveOffer(false)}
          onConfirm={() => { setArchiveOffer(false); moveStatus('archived') }}
          title={`Archive ${productName(product)} instead?`}
          message="This product appears in orders, so it can’t be deleted. Archiving hides it from the store and keeps its order history."
          confirmLabel="Archive product"
        />
      )}
      <ConfirmDialog
        open={stockWarning}
        onCancel={() => setStockWarning(false)}
        onConfirm={() => store(null, true)}
        title="Set stock below reserved quantity?"
        message="You are setting physical stock below quantity already reserved by orders. Orders will not be changed."
        confirmLabel="Save acknowledged stock"
        danger
        busy={saving}
      />
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onCancel={() => blocker.reset?.()}
        onConfirm={() => {
          if (savingRef.current) return
          allowNavigation.current = true
          blocker.proceed?.()
        }}
        title="Leave without saving?"
        message="Your unsaved product changes and any images still on this device will be lost."
        confirmLabel="Leave page"
        cancelLabel="Stay"
        danger
        busy={saving}
      />
    </div>
  )
}

function ProductEditorPage() {
  const { id } = useParams()
  return <ProductEditor id={id === 'new' ? undefined : id} />
}

export default ProductEditorPage
