import { useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { Icon } from '../../components/admin/AdminIcons.jsx'
import { Card, PageHeading, RowMenu, StatusBadge } from '../../components/admin/AdminUI.jsx'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import { Checkbox, Input, Select, Textarea } from '../../components/common/FormControls.jsx'
import { ConfirmDialog, Modal } from '../../components/common/Overlays.jsx'
import { categoryPath, stockStatus } from '../../data/mock-admin.js'
import {
  MEDIA_LIBRARY,
  deleteProduct,
  flattenTree,
  isActive,
  productLifecycle,
  productSku,
  saveProduct,
  setProductStatus,
  slugify,
  useCatalog,
  variantSku,
} from '../../data/mock-store.js'
import { mediaId } from '../../utils/catalog.js'
import { formatPrice } from '../../utils/money.js'

// Product Create/Edit (Phase 3, mock), after the Cosmic Beauty editor's
// structure: Back to Products, then the header (photo, name and its status,
// SKU; Save and the lifecycle menu at the far right), product basics and
// description on the left, the media row and the options and variants
// modules on the right, each managed in its own centred dialog. Field edits
// stay a draft until Save, which writes the session catalogue the storefront
// reads; lifecycle moves (Activate, Return to Draft, Archive, Delete) take
// effect at once. A new product saves as a Draft. Low-stock thresholds belong
// to each variant and are set in Inventory.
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
const MAX_GROUPS = 3
const MAX_VALUES = 100
// ponytail: a mock gallery cap mirroring the reference; the media API sets the real limits.
const MAX_IMAGES = 8

const toDollars = (cents) => (cents == null ? '' : (cents / 100).toFixed(cents % 100 ? 2 : 0))
const toCents = (text) => Math.round(Number(text) * 100)
const optionalMoney = (text) => (text.trim() ? toCents(text) : undefined)
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`
const optional = (label) => (
  <>
    {label} <span className="field__optional">(optional)</span>
  </>
)
/** "bag-01.png": the file an image src names (without the build's content hash). */
const fileName = (src) => src.split('/').pop().split('?')[0].replace(/-[\w-]{8}(\.\w+)$/, '$1')

/** Every combination of the groups' values, as mock-storefront.js builds them ("Rose/38"). */
const combinations = (groups) =>
  groups.reduce((combos, group) => combos.flatMap((combo) => group.values.map((value) => [...combo, value])), [[]])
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

/** Every live combination: its form key (the values' keys), its values, and their price adjustments. */
const variantRows = (groups) =>
  combinations(liveGroups(groups)).map((picked) => ({
    key: variantId(picked.map((value) => value.key)),
    values: picked.map((value) => value.label.trim()),
    extraCents: picked.reduce((sum, value) => sum + adjustmentCents(value), 0),
  }))

const EMPTY_ROW = { stock: '', price: '', sale: '', sku: '', image: '' }

/** A variant as last saved, live or archived (its threshold comes back with it). */
const savedVariant = (product, id) =>
  product?.variants.find((variant) => variant.id === id) ?? product?.archivedVariants?.find((variant) => variant.id === id)

/** The moves each lifecycle state allows; the menu never offers the state a product is already in. */
const MOVES = { draft: ['active', 'archived'], active: ['draft', 'archived'], archived: ['active', 'draft'] }
const MOVE_ITEMS = {
  active: { label: 'Activate', icon: 'power' },
  draft: { label: 'Return to Draft', icon: 'draft' },
  archived: { label: 'Archive', icon: 'archive' },
}

// Manage media: which list shows, the mock library's state, what is picked to add, which description is open.
const MEDIA_TABS = [
  ['active', 'Product images'],
  ['archived', 'Archived images'],
]
const MEDIA_START = { tab: 'active', library: false, picked: [], describing: null, note: '' }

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
      isNewArrival: true,
      isKdRecommendation: false,
      kdOrder: String(kdCount + 1),
      images: [],
      archivedImages: [],
      groups: [],
      variants: {},
    }
  }
  // Products saved by this editor keep their base prices and whole option setup; the seed predates both.
  const base = product.basePriceCents ?? product.priceCents
  const baseSale = product.basePriceCents != null ? product.baseSaleCents : product.salePriceCents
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
    Object.entries(variant.options).reduce((sum, [group, label]) => sum + (adjustments.get(`${group}:${label}`) ?? 0), base)
  const row = (variant, price, sale) => ({
    sku: variant.sku ?? '',
    price: toDollars(price),
    sale: toDollars(sale),
    stock: String(variant.stock),
    image: variant.imageId ?? '',
  })
  const image = ({ id, src, alt }) => ({ id, src, alt: alt ?? '' })
  return {
    name: product.name,
    sku: productSku(product),
    brandSlug: product.brandSlug,
    category: product.category,
    description: product.description ?? '',
    basePrice: toDollars(base),
    salePrice: toDollars(baseSale),
    isNewArrival: Boolean(product.isNewArrival),
    isKdRecommendation: Boolean(product.isKdRecommendation),
    kdOrder: String(product.kdRecommendationOrder ?? catalog.products.filter((item) => item.isKdRecommendation).length + 1),
    images: (product.images ?? []).map(image),
    archivedImages: (product.archivedImages ?? []).map(image),
    groups: setup.map((group) => ({
      uid: group.id,
      id: group.id,
      name: group.name,
      active: group.active,
      isNew: false,
      values: group.values.map((value) => ({
        key: value.label,
        label: value.label,
        adjustment: value.adjustmentCents ? toDollars(value.adjustmentCents) : '',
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
        ),
      ]),
      ...(product.archivedVariants ?? []).map((variant) => [variant.id, row(variant, variant.priceCents, variant.salePriceCents)]),
    ]),
  }
}

/** Field errors in page order (the first takes focus): basics, then media, options, variants. */
function productErrors(form, { product, catalog }) {
  const errors = {}
  if (!form.name.trim()) errors['product-name'] = 'Enter the product name.'
  if (!form.brandSlug) errors['product-brand'] = 'Choose a brand.'
  if (!form.category) errors['product-category'] = 'Choose a category.'
  const sku = form.sku.trim()
  if (!sku) errors['product-sku'] = 'Enter a SKU, like SF-017.'
  else if (!SKU.test(sku)) errors['product-sku'] = 'Use letters, numbers and dashes only.'
  else if (catalog.products.some((item) => item.id !== product?.id && productSku(item).toLowerCase() === sku.toLowerCase())) {
    errors['product-sku'] = 'Another product already uses this SKU.'
  }
  if (!MONEY.test(form.basePrice.trim()) || Number(form.basePrice) <= 0) {
    errors['product-price'] = 'Enter the price in US dollars, like 68 or 68.50.'
  }
  if (form.salePrice.trim()) {
    if (!MONEY.test(form.salePrice.trim())) errors['product-sale'] = 'Enter the sale price in US dollars, like 55.'
    else if (!errors['product-price'] && Number(form.salePrice) >= Number(form.basePrice)) {
      errors['product-sale'] = 'A sale price has to be lower than the price.'
    }
  }
  if (form.isKdRecommendation && (!WHOLE.test(form.kdOrder.trim()) || Number(form.kdOrder) < 1)) {
    errors['product-kd-order'] = 'Enter a position from 1.'
  }
  form.images.forEach((image, index) => {
    if (!image.alt.trim()) errors[`product-image-${index}`] = 'Describe this photo for shoppers who cannot see it.'
  })
  form.groups.forEach((group, index) => {
    const name = group.name.trim()
    if (!name) errors[`product-group-${index}`] = 'Name this option, like Color or Size.'
    else if (form.groups.some((other, j) => j < index && other.name.trim().toLowerCase() === name.toLowerCase())) {
      errors[`product-group-${index}`] = 'Two options cannot share a name.'
    }
    if (group.values.length === 0) {
      errors[`product-group-${index}-values`] = `Add at least one ${name || 'option'} value, or ${group.isNew ? 'remove' : 'archive'} this option.`
    } else if (group.active && !group.values.some((value) => value.active)) {
      errors[`product-group-${index}-values`] = `Keep at least one ${name || 'option'} value active, or archive this option.`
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
  for (const { key } of variantRows(form.groups)) {
    const row = form.variants[key] ?? EMPTY_ROW
    if (!WHOLE.test(row.stock.trim())) errors[`variant-${key}-stock`] = 'Enter the stock as a whole number.'
    if (row.price.trim() && !MONEY.test(row.price.trim())) errors[`variant-${key}-price`] = 'Enter the price like 68 or 68.50.'
    if (row.sale.trim() && !MONEY.test(row.sale.trim())) errors[`variant-${key}-sale`] = 'Enter the sale price like 55.'
    if (row.sku.trim() && !SKU.test(row.sku.trim())) errors[`variant-${key}-sku`] = 'Use letters, numbers and dashes.'
  }
  return errors
}

/** The dialog a field lives in (photos, options, variants), or none for the page's own fields. */
const panelOf = (key) =>
  key.startsWith('product-image-') ? 'media' : key.startsWith('product-group-') ? 'options' : key.startsWith('variant-') ? 'variants' : null

function buildProduct(form, { product, catalog }) {
  const base = toCents(form.basePrice)
  const baseSale = optionalMoney(form.salePrice)
  const takenIds = new Set(form.groups.map((group) => group.id).filter(Boolean))
  const optionSetup = form.groups.map((group) => {
    const id = group.id || slugify(group.name, takenIds)
    takenIds.add(id)
    return {
      id,
      name: group.name.trim(),
      active: group.active,
      values: group.values.map((value) => ({ label: value.label.trim(), active: value.active, adjustmentCents: adjustmentCents(value) })),
    }
  })
  // What shoppers see: the live options with their active values, in the order variantRows reads them.
  const optionGroups = liveGroups(optionSetup).map((group) => ({ id: group.id, name: group.name, values: group.values.map((value) => value.label) }))
  const image = ({ id, src, alt }) => ({ ...(id && { id }), src, alt: alt.trim() })
  const images = form.images.map(image)
  // A variant keeps its gallery image only while that image is in the active gallery.
  const imageIds = new Set(images.map(mediaId))
  const rows = variantRows(form.groups)
  const variants = rows.map(({ key, values, extraCents }) => {
    const row = form.variants[key] ?? { ...EMPTY_ROW, stock: '0' }
    const priceCents = optionalMoney(row.price) ?? base + extraCents
    const saleCents = optionalMoney(row.sale) ?? baseSale
    // A threshold saved in Inventory stays with its variant, renamed or not.
    const threshold = savedVariant(product, key)?.lowStockThreshold
    return {
      id: variantId(values),
      options: Object.fromEntries(optionGroups.map((group, i) => [group.id, values[i]])),
      priceCents,
      ...(saleCents != null && saleCents < priceCents && { salePriceCents: saleCents }),
      stock: Number(row.stock),
      ...(row.sku.trim() && { sku: row.sku.trim() }),
      ...(imageIds.has(row.image) && { imageId: row.image }),
      ...(threshold != null && { lowStockThreshold: threshold }),
    }
  })
  // Rows whose combination has an archived value or option wait for its return, named by their values.
  const parts = new Map(
    form.groups.flatMap((group) =>
      group.values.map((value) => [value.key, { label: value.label.trim(), archived: !group.active || !value.active }]),
    ),
  )
  const live = new Set(rows.map((row) => row.key))
  const archivedVariants = Object.entries(form.variants).flatMap(([key, row]) => {
    const values = key === 'default' ? [] : key.split('/').map((part) => parts.get(part))
    if (live.has(key) || values.some((value) => !value) || !values.some((value) => value.archived) || !WHOLE.test(row.stock.trim())) return []
    const threshold = savedVariant(product, key)?.lowStockThreshold
    return [
      {
        id: variantId(values.map((value) => value.label)),
        stock: Number(row.stock),
        ...(row.sku.trim() && { sku: row.sku.trim() }),
        ...(MONEY.test(row.price.trim()) && { priceCents: toCents(row.price) }),
        ...(MONEY.test(row.sale.trim()) && { salePriceCents: toCents(row.sale) }),
        ...(imageIds.has(row.image) && { imageId: row.image }),
        ...(threshold != null && { lowStockThreshold: threshold }),
      },
    ]
  })
  const slug = product?.slug ?? slugify(form.name, new Set(catalog.products.map((item) => item.slug)))
  const brand = catalog.brands.find((item) => item.slug === form.brandSlug)
  return {
    ...product,
    id: product?.id ?? `mock-${slug}`,
    slug,
    status: product ? productLifecycle(product) : 'draft',
    name: form.name.trim(),
    sku: form.sku.trim(),
    brand: brand.name,
    brandSlug: brand.slug,
    category: form.category,
    description: form.description.trim() || undefined,
    images,
    archivedImages: form.archivedImages.map(image),
    isNewArrival: form.isNewArrival,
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
  const catalog = useCatalog()
  const product = id ? catalog.products.find((item) => item.id === id) : null
  const [initial, setInitial] = useState(() => formFor(product, catalog))
  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState({})
  const [attempted, setAttempted] = useState(false)
  const [panel, setPanel] = useState(null)
  const [media, setMediaState] = useState(MEDIA_START)
  // An id, or a selector starting with "[" (a media card's menu button).
  const [focusId, setFocusId] = useState(null)
  const [confirming, setConfirming] = useState(false)
  // Back to the list as it was left (its filters ride in the address).
  const backTo = `/admin/products${location.state?.back ?? ''}`

  // A field takes focus once its dialog has opened (it focuses Close first) or a new row has rendered.
  useEffect(() => {
    if (!focusId) return undefined
    const frame = requestAnimationFrame(() => {
      ;(focusId.startsWith('[') ? document.querySelector(focusId) : document.getElementById(focusId))?.focus()
      setFocusId(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [focusId])

  if (id && !product) {
    return (
      <div className="admin-page pe-page">
        <PageHeading title="Product not found" description="It may have been deleted from the mock catalogue." />
        <p>
          <Button variant="secondary" onClick={() => navigate(backTo)}>
            <Icon name="back" size={18} />
            Back to Products
          </Button>
        </p>
      </div>
    )
  }

  const context = { product, catalog }
  function update(changes) {
    const next = { ...form, ...changes }
    setForm(next)
    if (attempted) setErrors(productErrors(next, context))
  }
  const field = (name, key) => ({
    id: `product-${name}`,
    value: form[key],
    error: errors[`product-${name}`],
    onChange: (event) => update({ [key]: event.target.value }),
  })
  const setVariant = (key, name, value) =>
    update({ variants: { ...form.variants, [key]: { ...(form.variants[key] ?? EMPTY_ROW), [name]: value } } })
  const setMedia = (changes) => setMediaState((current) => ({ ...current, ...changes }))

  /**
   * Save keeps the editor open: an existing product takes its saved state
   * (nothing left unsaved), a new one takes its own address. The toast
   * confirms; a problem opens the dialog that holds it, at the field.
   */
  function save(event) {
    event.preventDefault()
    const found = productErrors(form, context)
    setErrors(found)
    setAttempted(true)
    const first = Object.keys(found)[0]
    if (first) {
      const inPanel = panelOf(first)
      if (inPanel === 'media') setMediaState({ ...MEDIA_START, describing: Number(first.split('-').pop()) })
      if (inPanel) {
        setPanel(inPanel)
        setFocusId(first)
      } else document.getElementById(first)?.focus()
      return
    }
    const stored = saveProduct(buildProduct(form, context))
    if (!product) {
      navigate(`/admin/products/${stored.id}`, { replace: true, state: location.state })
      return
    }
    const saved = formFor(stored, catalog)
    setInitial(saved)
    setForm(saved)
    setErrors({})
    setAttempted(false)
  }

  const lifecycle = product ? productLifecycle(product) : 'draft'
  function remove() {
    // Leave first, so the editor never renders a product that is gone.
    navigate(backTo)
    deleteProduct(product.id)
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

  // Media: pick from the mock library, then add; order, archive, restore ---------------------
  const spaces = MAX_IMAGES - form.images.length
  const inProduct = new Set([...form.images, ...form.archivedImages].map((image) => image.src))
  const cardMenu = (src) => `[data-image="${CSS.escape(src)}"] .admin-row-action`
  function openMedia() {
    setMediaState(MEDIA_START)
    setPanel('media')
  }
  const pick = (src) =>
    setMedia({ picked: media.picked.includes(src) ? media.picked.filter((item) => item !== src) : [...media.picked, src], note: '' })
  function addPicked() {
    const added = media.picked
      .slice(0, spaces)
      .map((src) => MEDIA_LIBRARY.find((image) => image.src === src))
      .map((image) => ({ src: image.src, alt: image.alt ?? form.name }))
    update({ images: [...form.images, ...added] })
    setMedia({ picked: [], library: false })
    if (added.length) setFocusId(cardMenu(added[0].src))
  }
  function moveImage(index, to) {
    const images = [...form.images]
    const [moved] = images.splice(index, 1)
    images.splice(to, 0, moved)
    update({ images })
    setFocusId(cardMenu(moved.src))
  }
  function archiveImage(index) {
    const images = form.images.filter((_, i) => i !== index)
    update({ images, archivedImages: [form.images[index], ...form.archivedImages] })
    const next = images[index] ?? images[index - 1]
    setFocusId(next ? cardMenu(next.src) : 'pe-media-drop')
  }
  function restoreImage(index) {
    const archivedImages = form.archivedImages.filter((_, i) => i !== index)
    update({ images: [...form.images, form.archivedImages[index]], archivedImages })
    const next = archivedImages[index] ?? archivedImages[index - 1]
    setFocusId(next ? cardMenu(next.src) : 'pe-media-tab-active')
  }
  const setAlt = (index, alt) => update({ images: form.images.map((item, i) => (i === index ? { ...item, alt } : item)) })
  function describe(index) {
    setMedia({ describing: index })
    setFocusId(`product-image-${index}`)
  }
  function doneDescribing(index) {
    if (!form.images[index]?.alt.trim()) return
    setMedia({ describing: null })
  }
  function switchTab(tab, focus = false) {
    setMedia({ tab })
    if (focus) setFocusId(`pe-media-tab-${tab}`)
  }

  const rows = variantRows(form.groups)
  const valued = liveGroups(form.groups)
  const activeGroups = form.groups.filter((group) => group.active).length
  const errorKeys = Object.keys(errors)
  const panelErrors = (name) => errorKeys.filter((key) => panelOf(key) === name).length
  const previewSku = (values) =>
    variantSku({ sku: form.sku.trim() || 'SKU' }, { options: Object.fromEntries(values.map((value, i) => [i, value])) })
  const stocks = rows.map(({ key }) => Number(form.variants[key]?.stock ?? 0) || 0)
  const inStock = stocks.reduce((sum, stock) => sum + stock, 0)
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)
  const cover = form.images[0]
  const close = () => setPanel(null)
  const moduleError = (name, text) =>
    panelErrors(name) > 0 && <p className="field__message field__message--error pe-module__error">{text}</p>
  const groupNames = valued.map((group) => group.name.trim()).filter(Boolean)
  const basePrice = MONEY.test(form.basePrice.trim()) ? toCents(form.basePrice) : null
  const imageIds = new Set(form.images.map(mediaId))
  const menuItems = product && [
    ...(lifecycle === 'active' ? [{ label: 'View in store', icon: 'external', href: `/product/${product.slug}` }] : []),
    ...MOVES[lifecycle].map((to) => ({ ...MOVE_ITEMS[to], onSelect: () => setProductStatus(product.id, to) })),
    { label: 'Delete', icon: 'trash', danger: true, onSelect: () => setConfirming(true) },
  ]

  return (
    <div className="admin-page pe-page">
      <div className="pe-top">
        <Button variant="secondary" className="button--compact" onClick={() => navigate(backTo)}>
          <Icon name="back" size={16} />
          Back to Products
        </Button>
      </div>

      <header className="pe-head">
        <span className="pe-thumb">{cover ? <img src={cover.src} alt="" /> : <span>No image</span>}</span>
        <div className="pe-head__titleline">
          <h1 className="pe-head__title">{product ? product.name : 'New product'}</h1>
          <StatusBadge status={lifecycle} />
          {dirty && <Badge tone="warning">Unsaved changes</Badge>}
        </div>
        <div className="pe-head__actions">
          <Button type="submit" form="product-form" className="button--compact">
            Save<span className="visually-hidden"> product</span>
          </Button>
          {product && <RowMenu label={`Actions for ${product.name}`} items={menuItems} />}
        </div>
      </header>

      <form id="product-form" className="admin-editor" onSubmit={save} noValidate>
        <div className="admin-editor__main">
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
              <div className="pe-row pe-row--3">
                <Input {...field('sku', 'sku')} label="SKU" maxLength={24} required />
                <Input {...field('price', 'basePrice')} label="Base price (USD)" inputMode="decimal" required />
                <Input {...field('sale', 'salePrice')} label={optional('Sale price')} inputMode="decimal" />
              </div>
              <p className="admin-hint">Variant SKUs start from this SKU; variants without a price of their own use these prices.</p>

              <fieldset className="pe-flags pe-row pe-row--3">
                <legend className="visually-hidden">Storefront picks</legend>
                <Checkbox
                  id="product-new"
                  checked={form.isNewArrival}
                  onChange={(event) => update({ isNewArrival: event.target.checked })}
                  label="New Arrival"
                  description="Joins New arrivals on Home, with its badge."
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

        <div className="admin-editor__side">
          <section className="admin-card pe-media" aria-labelledby="pe-media-title">
            <span className="pe-thumb pe-thumb--small">{cover ? <img src={cover.src} alt="" /> : <span>No image</span>}</span>
            <div className="pe-media__text">
              <h2 className="type-title" id="pe-media-title">
                Product media
              </h2>
              <p className="admin-card__description">{form.images.length ? plural(form.images.length, 'image') : 'No images yet'}</p>
            </div>
            <Button variant="secondary" className="pe-media__manage" aria-haspopup="dialog" onClick={openMedia}>
              Manage media
            </Button>
            {moduleError('media', 'A photo needs a description. Open Manage media.')}
          </section>

          <div className="pe-modules">
            <Card title="Product options" icon="options" description="Manage product options like color or size." className="pe-module">
              <p className="pe-module__count">{plural(activeGroups, 'option type')}</p>
              <p className="admin-hint">{groupNames.length ? groupNames.join(', ') : 'Sold as one item.'}</p>
              <button className="pe-module__manage" type="button" aria-haspopup="dialog" onClick={() => setPanel('options')}>
                Manage options
                <Icon name="next" size={16} />
              </button>
              {moduleError('options', 'An option needs attention.')}
            </Card>

            <Card title="Product variants" icon="variants" description="Manage each variant’s price and stock." className="pe-module">
              <p className="pe-module__count">{plural(rows.length, 'variant')}</p>
              <p className="admin-hint">
                {inStock} in stock · {stocks.filter((stock) => stock === 0).length} sold out
              </p>
              <button className="pe-module__manage" type="button" aria-haspopup="dialog" onClick={() => setPanel('variants')}>
                Manage variants
                <Icon name="next" size={16} />
              </button>
              {moduleError('variants', `${plural(panelErrors('variants'), 'variant field')} to fix.`)}
            </Card>
          </div>
        </div>
      </form>

      <Modal
        className="admin-modal pe-dialog pe-dialog--media"
        closeOnBackdrop
        open={panel === 'media'}
        onClose={close}
        title="Manage product media"
        actions={
          <>
            <p className="pe-dialog__count">
              {form.images.length} of {MAX_IMAGES} active images. Maximum {MAX_IMAGES}.
            </p>
            <Button className="button--compact" onClick={close}>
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
        <p className="pe-media-note">Media changes apply to the product when you save it, gallery order included.</p>

        <section className="pe-media-panel" role="tabpanel" id="pe-media-active" aria-labelledby="pe-media-tab-active" hidden={media.tab !== 'active'}>
          <button
            className="pe-drop"
            type="button"
            id="pe-media-drop"
            aria-expanded={media.library}
            aria-controls="pe-media-library"
            onClick={() => setMedia({ library: !media.library })}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              setMedia({ library: true, note: 'File uploads arrive with the backend: choose from the mock photo library for now.' })
            }}
          >
            <span className="pe-drop__title">Drop images here or click to select</span>
            <span className="pe-drop__hint">JPEG, PNG or WebP · 3 MB maximum per image</span>
          </button>
          {media.library && (
            <fieldset className="admin-library pe-library" id="pe-media-library">
              <legend>Mock photo library</legend>
              <div className="admin-library__grid">
                {MEDIA_LIBRARY.map((image) => {
                  const added = inProduct.has(image.src)
                  const picked = media.picked.includes(image.src)
                  const full = !picked && media.picked.length >= spaces
                  return (
                    <button
                      key={image.src}
                      type="button"
                      className="admin-library__item"
                      aria-pressed={picked || added}
                      disabled={added}
                      aria-disabled={full ? true : undefined}
                      onClick={() => !full && pick(image.src)}
                    >
                      <img src={image.src} alt="" loading="lazy" />
                      <span className="visually-hidden">
                        {image.alt}
                        {added ? ', already in this product' : ''}
                      </span>
                    </button>
                  )
                })}
              </div>
            </fieldset>
          )}
          <p className="pe-media-limits" aria-live="polite">
            JPEG, PNG or WebP, up to 3 MB each, from the mock photo library until uploads arrive with the backend.{' '}
            {spaces} {spaces === 1 ? 'space' : 'spaces'} remaining.{media.note && ` ${media.note}`}
          </p>
          <Button className="pe-upload" disabled={media.picked.length === 0} onClick={addPicked}>
            Upload selected images{media.picked.length > 0 && ` (${media.picked.length})`}
          </Button>
          {form.images.length === 0 ? (
            <p className="pe-empty">No images yet: the storefront shows its empty photo slot.</p>
          ) : (
            <ol className="pe-media-grid" aria-label="Product images, the first is the primary image">
              {form.images.map((image, index) => {
                const editing = media.describing === index || !image.alt.trim() || Boolean(errors[`product-image-${index}`])
                return (
                  <li className={`pe-media-card${index === 0 ? ' is-primary' : ''}`} key={image.src} data-image={image.src}>
                    <div className="pe-media-card__preview">
                      <img src={image.src} alt="" />
                      {index === 0 && <span className="pe-media-card__primary">Primary</span>}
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
                          { label: 'Edit description', icon: 'edit', onSelect: () => describe(index) },
                          { label: 'Archive', icon: 'archive', onSelect: () => archiveImage(index) },
                        ]}
                      />
                    </div>
                    <div className="pe-media-card__caption">
                      {editing ? (
                        <Input
                          id={`product-image-${index}`}
                          label={
                            <>
                              Description<span className="visually-hidden"> of image {index + 1}</span>
                            </>
                          }
                          value={image.alt}
                          maxLength={120}
                          error={errors[`product-image-${index}`]}
                          onChange={(event) => setAlt(index, event.target.value)}
                          onBlur={() => doneDescribing(index)}
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter') return
                            event.preventDefault()
                            doneDescribing(index)
                            setFocusId(cardMenu(image.src))
                          }}
                        />
                      ) : (
                        <>
                          <p className="pe-media-card__label">{image.alt}</p>
                          <p className="pe-media-card__file">{fileName(image.src)}</p>
                        </>
                      )}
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
            {spaces === 0 && <p className="admin-hint pe-media-full">The gallery is full: archive an image to restore one.</p>}
            <ol className="pe-media-grid" aria-label="Archived images">
              {form.archivedImages.map((image, index) => (
                <li className="pe-media-card" key={image.src} data-image={image.src}>
                  <div className="pe-media-card__preview">
                    <img src={image.src} alt="" />
                    {spaces > 0 && (
                      <RowMenu
                        label={`Actions for archived image ${index + 1}`}
                        items={[{ label: 'Restore', icon: 'power', onSelect: () => restoreImage(index) }]}
                      />
                    )}
                  </div>
                  <div className="pe-media-card__caption">
                    <p className="pe-media-card__label">{image.alt}</p>
                    <p className="pe-media-card__file">{fileName(image.src)}</p>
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
            {activeGroups}/{MAX_GROUPS} active
          </p>
          {activeGroups < MAX_GROUPS && (
            <Button className="button--compact" id="pe-add-option" onClick={addOption}>
              <Icon name="plus" size={16} />
              Add option
            </Button>
          )}
        </div>
        <div className="pe-options">
          {form.groups.length === 0 && <p className="pe-empty">No options: the product is sold as one item.</p>}
          {form.groups.map((group, index) => {
            const title = group.name.trim() || `Option ${index + 1}`
            const live = group.values.filter((value) => value.active).length
            const valuesError = errors[`product-group-${index}-values`]
            // Reactivating takes one of the MAX_GROUPS active places.
            const full = !group.active && activeGroups >= MAX_GROUPS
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
                      disabled={full}
                      onClick={() => setGroup(index, { active: !group.active })}
                    >
                      {group.active ? 'Archive' : 'Reactivate'}
                      <span className="visually-hidden"> option {title}</span>
                    </button>
                  )}
                </div>
                {full && <p className="admin-hint">{MAX_GROUPS} options are active: archive one to reactivate this one.</p>}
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
        className="admin-modal pe-dialog pe-dialog--wide pe-dialog--variants"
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
        </div>
        <p className="pe-variants__note">
          One variant per combination of active option values (add values in Product options). An empty price follows the
          calculated price (the base price plus the values&apos; adjustments); an empty SKU uses the generated one; without a
          gallery image a variant shows the main photo. Low-stock thresholds are set in Inventory.
        </p>
        <ol className="pe-variants">
          {rows.map(({ key, values, extraCents }) => {
            const row = form.variants[key] ?? EMPTY_ROW
            const title = values.length
              ? valued.map((group, i) => `${group.name.trim() || 'Option'}: ${values[i]}`).join(' · ')
              : 'Single item'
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
              onChange: (event) => setVariant(key, name, event.target.value),
            })
            const own = row.price.trim() !== ''
            const stock = WHOLE.test(row.stock.trim()) ? Number(row.stock) : null
            const threshold = savedVariant(product, key)?.lowStockThreshold
            const calculated = basePrice == null ? null : basePrice + extraCents
            return (
              <li className="pe-variant" key={key}>
                <div className="pe-variant__head">
                  <h3 className="pe-variant__title">{title}</h3>
                  <p className="pe-variant__meta">
                    <span>
                      SKU <span className="admin-sku">{row.sku.trim() || previewSku(values)}</span>
                    </span>
                    {stock != null && <StatusBadge status={stockStatus(stock, threshold ?? null)} />}
                  </p>
                </div>
                <dl className="pe-variant__pricing">
                  <div>
                    <dt>Calculated regular price</dt>
                    <dd>{calculated == null ? '—' : formatPrice(calculated)}</dd>
                  </div>
                  <div>
                    <dt>Pricing mode</dt>
                    <dd>{own ? <span className="pe-override">Manual override</span> : 'Calculated'}</dd>
                  </div>
                </dl>
                {valued.length > 0 && (
                  <fieldset className="pe-selections">
                    <legend>Option selections</legend>
                    <dl className="pe-selections__list">
                      {valued.map((group, i) => (
                        <div className="pe-selection" key={group.uid}>
                          <dt>{group.name.trim() || 'Option'}</dt>
                          <dd>{values[i]}</dd>
                        </div>
                      ))}
                    </dl>
                  </fieldset>
                )}
                <div className="pe-variant__fields">
                  <Input {...cell('sku')} label={named('SKU')} placeholder={previewSku(values)} maxLength={32} />
                  <div className="pe-variant__price">
                    <Input
                      {...cell('price')}
                      label={named('Regular price (USD)')}
                      placeholder={calculated == null ? '0' : toDollars(calculated)}
                      inputMode="decimal"
                    />
                    {own && (
                      <button className="pe-soft-button" type="button" onClick={() => setVariant(key, 'price', '')}>
                        Reset to calculated price<span className="visually-hidden"> for {title}</span>
                      </button>
                    )}
                  </div>
                  <Input {...cell('sale')} label={named(optional('Sale price'))} placeholder={form.salePrice} inputMode="decimal" />
                  <Input {...cell('stock')} label={named('Stock')} inputMode="numeric" required />
                  <div className="pe-variant__image">
                    <Select
                      id={`variant-${key}-image`}
                      label={named(optional('Gallery image'))}
                      value={imageIds.has(row.image) ? row.image : ''}
                      onChange={(event) => setVariant(key, 'image', event.target.value)}
                    >
                      <option value="">No gallery image: main photo</option>
                      {form.images.map((image, index) => (
                        <option key={image.src} value={mediaId(image)}>
                          Image {index + 1}: {image.alt.trim() || fileName(image.src)}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>
              </li>
            )
          })}
        </ol>
      </Modal>

      {product && (
        <ConfirmDialog
          open={confirming}
          onCancel={() => setConfirming(false)}
          onConfirm={remove}
          title={`Delete ${product.name}?`}
          message="It leaves the catalogue and the storefront for this session. Orders already placed keep their own copy of it. This cannot be undone."
          confirmLabel="Delete product"
          danger
        />
      )}
    </div>
  )
}

/** Keyed by product, so moving from one product's editor to another starts a fresh form. */
function ProductEditorPage() {
  const { id } = useParams()
  return <ProductEditor key={id ?? 'new'} id={id} />
}

export default ProductEditorPage
