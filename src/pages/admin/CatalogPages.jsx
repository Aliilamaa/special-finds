import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { Icon } from '../../components/admin/AdminIcons.jsx'
import {
  Card,
  EditButton,
  EmptyRow,
  FilterSelect,
  FormDialog,
  PageHeading,
  RowMenu,
  SearchField,
  StatusBadge,
  TableFooter,
  TableScroll,
  Thumb,
  Toolbar,
} from '../../components/admin/AdminUI.jsx'
import { STATUS, formatWhen, usePaged, useQueryParam } from '../../components/admin/admin-helpers.js'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import { Input, Select, Toggle } from '../../components/common/FormControls.jsx'
import { ConfirmDialog, Modal } from '../../components/common/Overlays.jsx'
import Price from '../../components/storefront/Price.jsx'
import {
  brandProductCount,
  categoryIndexOf,
  categoryPath,
  categoryProductCount,
  inventoryRows,
  productStatus,
  stockHistory,
  stockStatus,
  totalStock,
} from '../../data/mock-admin.js'
import {
  MEDIA_LIBRARY,
  adjustStock,
  deleteBrand,
  flattenTree,
  isActive,
  saveBrand,
  saveCategory,
  setBrandActive,
  setCategoryActive,
  setStockThreshold,
  useCatalog,
} from '../../data/mock-store.js'
import { effectivePriceCents } from '../../utils/catalog.js'

// Catalog (Phase 3, mock): Products, Categories, Brands and Inventory read
// and edit the one session catalogue the storefront shows (mock-store.js).

const WHOLE = /^\d+$/
const categoryOptions = (categories) => [
  { value: '', label: 'All categories' },
  ...flattenTree(categories).map(({ node }) => ({ value: node.slug, label: categoryPath(categories, node.slug) })),
]
const inCategory = (categories, category) => (product) =>
  !category || categoryIndexOf(categories).get(category)?.slugs.has(product.category)
const activeStatus = (item) => (isActive(item) ? 'active' : 'archived')
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

// Products -------------------------------------------------------------------------------

const SORTS = [
  { value: 'default', label: 'Catalogue order' },
  { value: 'name', label: 'Name A–Z' },
  { value: 'price-asc', label: 'Price: Low to High' },
  { value: 'price-desc', label: 'Price: High to Low' },
  { value: 'stock', label: 'Stock: Low to High' },
]
const SORTERS = {
  name: (a, b) => a.name.localeCompare(b.name),
  'price-asc': (a, b) => effectivePriceCents(a) - effectivePriceCents(b),
  'price-desc': (a, b) => effectivePriceCents(b) - effectivePriceCents(a),
  stock: (a, b) => totalStock(a) - totalStock(b),
}
const PRODUCT_STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  ...['active', 'low_stock', 'out_of_stock', 'draft', 'archived'].map((value) => ({ value, label: STATUS[value].label })),
]

/**
 * The filters live in the address, so the editor's Back to Products returns
 * to the list as it was left. Each row's one action is Edit.
 */
export function ProductsPage() {
  const { products, categories } = useCatalog()
  const location = useLocation()
  const navigate = useNavigate()
  const [query, setQuery] = useQueryParam('q')
  const [category, setCategory] = useQueryParam('category')
  const [status, setStatus] = useQueryParam('status')
  const [sort, setSort] = useQueryParam('sort', 'default')

  const text = query.trim().toLowerCase()
  const results = products.filter(
    (product) =>
      inCategory(categories, category)(product) &&
      (!status || productStatus(product) === status) &&
      (!text || `${product.name} ${product.brand}`.toLowerCase().includes(text)),
  )
  if (SORTERS[sort]) results.sort(SORTERS[sort])
  const paged = usePaged(results, `${query}|${category}|${status}|${sort}`)

  return (
    <div className="admin-page">
      <PageHeading title="Products" description="Everything the storefront sells, with its stock across every option.">
        <Link className="button button--primary" to="/admin/products/new">
          <Icon name="plus" size={18} />
          Add Product
        </Link>
      </PageHeading>

      <Card>
        <Toolbar>
          <SearchField label="Search products" placeholder="Search by product or brand" value={query} onChange={setQuery} />
          <FilterSelect label="Category" value={category} onChange={setCategory} options={categoryOptions(categories)} />
          <FilterSelect label="Status" value={status} onChange={setStatus} options={PRODUCT_STATUS_OPTIONS} />
          <FilterSelect label="Sort" value={sort} onChange={setSort} options={SORTS} />
        </Toolbar>

        <TableScroll label="Products">
          <table className="admin-table">
            <caption className="visually-hidden">Products</caption>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">Category</th>
                <th scope="col">Brand</th>
                <th scope="col">Price</th>
                <th scope="col" className="is-num">
                  Stock
                </th>
                <th scope="col">Status</th>
                <th scope="col" className="is-action">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.length === 0 ? (
                <EmptyRow colSpan={7}>No products match these filters.</EmptyRow>
              ) : (
                paged.rows.map((product) => (
                  <tr key={product.id}>
                    <th scope="row">
                      <span className="admin-item">
                        <Thumb image={product.images?.[0]} />
                        <span className="admin-item__text">
                          <span className="admin-item__name">{product.name}</span>
                          {product.isNewArrival && (
                            <span className="admin-item__flags">
                              <Badge tone="new-arrival" className="badge--sm">
                                New arrival
                              </Badge>
                            </span>
                          )}
                        </span>
                      </span>
                    </th>
                    <td>{categoryPath(categories, product.category)}</td>
                    <td>{product.brand}</td>
                    <td>
                      <Price item={product} from={product.hasPriceRange} className="admin-price" />
                    </td>
                    <td className="is-num">{totalStock(product)}</td>
                    <td>
                      <StatusBadge status={productStatus(product)} />
                    </td>
                    <td className="is-action">
                      <EditButton
                        name={product.name}
                        onClick={() => navigate(`/admin/products/${product.id}`, { state: { back: location.search } })}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableScroll>
        <TableFooter paged={paged} noun="products" />
      </Card>
    </div>
  )
}

// Categories --------------------------------------------------------------------------

const subcategories = (count) => `${count} ${count === 1 ? 'subcategory' : 'subcategories'}`

/** The categories a category may sit under: anything but itself and its own subcategories. */
function parentOptions(categories, slug) {
  const own = slug ? categoryIndexOf(categories).get(slug).slugs : new Set()
  return flattenTree(categories).filter(({ node }) => !own.has(node.slug))
}

function siblingsOf(categories, parent) {
  if (!parent) return categories
  return flattenTree(categories).find(({ node }) => node.slug === parent)?.node.children ?? []
}

/** `slug` and every category above it, so a saved subcategory can be shown open. */
function withAncestors(categories, slug) {
  const parents = new Map(flattenTree(categories).map(({ node, parent }) => [node.slug, parent?.slug]))
  const chain = []
  for (let at = slug; at; at = parents.get(at)) chain.push(at)
  return chain
}

/**
 * After the Cosmic Beauty category editor: name, image, parent, display
 * order, status. A new category is saved first; its image is added from
 * Edit category (as uploads will need the saved category).
 */
function CategoryForm({ categories, editing, onSaved }) {
  const node = editing.node
  const startParent = editing.parent ?? ''
  const [values, setValues] = useState(() => ({
    name: node?.name ?? '',
    parent: startParent,
    image: node?.image?.src ?? '',
    isActive: node ? isActive(node) : true,
    order: String(
      node ? siblingsOf(categories, startParent).indexOf(node) + 1 : siblingsOf(categories, startParent).length + 1,
    ),
  }))
  const [errors, setErrors] = useState({})
  const [picking, setPicking] = useState(false)
  const siblings = siblingsOf(categories, values.parent).filter((item) => item.slug !== node?.slug)
  const maxOrder = siblings.length + 1
  const set = (key, value) => setValues((current) => ({ ...current, [key]: value }))

  function submit(event) {
    event.preventDefault()
    const found = {}
    const name = values.name.trim()
    if (!name) found['category-name'] = 'Enter the category name.'
    else if (siblings.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
      found['category-name'] = 'A category with this name already sits here.'
    }
    if (node && values.parent && categoryIndexOf(categories).get(node.slug).slugs.has(values.parent)) {
      found['category-parent'] = 'A category cannot sit inside itself or one of its own subcategories.'
    }
    if (!WHOLE.test(values.order.trim()) || Number(values.order) < 1 || Number(values.order) > maxOrder) {
      found['category-order'] = `Enter a position from 1 to ${maxOrder}.`
    }
    setErrors(found)
    const first = Object.keys(found)[0]
    if (first) {
      document.getElementById(first)?.focus()
      return
    }
    const image = MEDIA_LIBRARY.find((item) => item.src === values.image)
    const slug = saveCategory({
      slug: node?.slug,
      name,
      parent: values.parent || null,
      image: image ? { src: image.src, alt: name } : null,
      isActive: values.isActive,
      order: Number(values.order),
    })
    onSaved(slug, values.parent)
  }

  const image = MEDIA_LIBRARY.find((item) => item.src === values.image)

  return (
    <form id="category-form" className="admin-fields" onSubmit={submit} noValidate>
      <Input
        id="category-name"
        label="Category name"
        placeholder="e.g. Shoulder Bags"
        value={values.name}
        maxLength={40}
        error={errors['category-name']}
        helperText={`${values.name.length}/40`}
        onChange={(event) => set('name', event.target.value)}
        required
      />
      <div className="admin-image-field">
        <p className="field__label">Image</p>
        {node ? (
          <>
            <div className="admin-image-field__row">
              <span className="admin-image-field__preview admin-image-field__preview--wide">
                {image ? <img src={image.src} alt="" /> : <span>No image</span>}
                {image && <span className="visually-hidden">Current image: {image.alt}</span>}
              </span>
              <div className="admin-image-field__actions">
                <Button
                  variant="secondary"
                  className="button--compact"
                  aria-expanded={picking}
                  aria-controls="category-library"
                  onClick={() => setPicking((open) => !open)}
                >
                  <Icon name="image" size={16} />
                  {image ? 'Replace image' : 'Choose image'}
                </Button>
                {image && (
                  <Button variant="secondary" className="button--compact" onClick={() => set('image', '')}>
                    Remove image
                  </Button>
                )}
              </div>
            </div>
            <p className="admin-hint">The photo on its card, here and on Home. From the mock photo library until uploads arrive.</p>
            {picking && (
              <fieldset className="admin-library" id="category-library">
                <legend className="visually-hidden">Choose the category image</legend>
                <div className="admin-library__grid">
                  {MEDIA_LIBRARY.map((item) => (
                    <label className="admin-library__item" key={item.src}>
                      <input
                        type="radio"
                        name="category-image"
                        value={item.src}
                        checked={values.image === item.src}
                        onChange={() => set('image', item.src)}
                      />
                      <img src={item.src} alt="" loading="lazy" />
                      <span className="visually-hidden">{item.alt}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </>
        ) : (
          <p className="admin-hint">Save the category first, then add its image from Edit category.</p>
        )}
      </div>
      <Select
        id="category-parent"
        label="Parent category"
        value={values.parent}
        error={errors['category-parent']}
        helperText={`Top level categories get their own card in the grid.${node ? ' Its subcategories move with it.' : ''}`}
        onChange={(event) =>
          setValues((current) => ({
            ...current,
            parent: event.target.value,
            order: String(siblingsOf(categories, event.target.value).filter((item) => item.slug !== node?.slug).length + 1),
          }))
        }
      >
        <option value="">None (Top level category)</option>
        {parentOptions(categories, node?.slug).map(({ node: option }) => (
          <option key={option.slug} value={option.slug}>
            {categoryPath(categories, option.slug)}
          </option>
        ))}
      </Select>
      <Input
        id="category-order"
        label="Display order"
        value={values.order}
        inputMode="numeric"
        error={errors['category-order']}
        helperText={`Lower numbers appear first among categories sharing a parent: 1 to ${maxOrder}.`}
        onChange={(event) => set('order', event.target.value)}
      />
      <fieldset className="admin-status-field">
        <legend className="field__label">Status</legend>
        <Toggle
          id="category-active"
          checked={values.isActive}
          onChange={(event) => set('isActive', event.target.checked)}
          label="Active"
          description="Archived categories (and their subcategories) are hidden from the storefront’s menus, Home cards and Shop filters."
        />
      </fieldset>
    </form>
  )
}

/** A category's menu: Edit, Add subcategory, then Archive or Reactivate. */
function categoryActions(node, parent, { onEdit, onStatus }) {
  return [
    { label: 'Edit', icon: 'edit', onSelect: () => onEdit({ node, parent: parent?.slug ?? null }) },
    { label: 'Add subcategory', icon: 'plus', onSelect: () => onEdit({ node: null, parent: node.slug }) },
    isActive(node)
      ? { label: 'Archive', icon: 'archive', onSelect: () => onStatus(node, false) }
      : { label: 'Reactivate', icon: 'power', onSelect: () => onStatus(node, true) },
  ]
}

/** Subcategories inside a card, any depth: each level nests (and indents) under its parent's row. */
function CategoryTree({ nodes, parent, id, view }) {
  const { catalog, expanded, toggle } = view
  return (
    <ul className="cat-tree" id={id}>
      {nodes.map((node) => {
        const children = node.children ?? []
        const open = expanded.has(node.slug)
        const listId = `cat-${node.slug}-children`
        return (
          <li key={node.slug}>
            <div className="cat-tree__row">
              {children.length > 0 ? (
                <button
                  className="cat-tree__toggle"
                  type="button"
                  aria-expanded={open}
                  aria-controls={open ? listId : undefined}
                  onClick={() => toggle(node.slug)}
                >
                  <Icon name="chevron" size={18} />
                  <span className="visually-hidden">
                    {open ? 'Hide' : 'Show'} subcategories of {node.name}
                  </span>
                </button>
              ) : (
                <span className="cat-tree__spacer" />
              )}
              <span className="cat-tree__text">
                <span className="cat-tree__name">
                  {node.name}
                  <span className="visually-hidden">, in {parent.name}</span>
                </span>
                <span className="cat-tree__meta">
                  {plural(categoryProductCount(catalog, node.slug), 'product')}
                  {children.length > 0 && ` · ${subcategories(children.length)}`}
                  {!isActive(node) && (
                    <>
                      {' · '}
                      <span className="cat-tree__archived">Archived</span>
                    </>
                  )}
                </span>
              </span>
              <RowMenu label={`Actions for ${node.name}`} items={categoryActions(node, parent, view)} />
            </div>
            {open && children.length > 0 && <CategoryTree nodes={children} parent={node} id={listId} view={view} />}
          </li>
        )
      })}
    </ul>
  )
}

/** A top-level category's card (Cosmic Beauty): name, count and menu, its photo, its subcategories, Add subcategory. */
function CategoryCard({ node, view }) {
  const { catalog, expanded, toggle, onEdit } = view
  const children = node.children ?? []
  const open = expanded.has(node.slug)
  const listId = `cat-${node.slug}-children`
  return (
    <li className="cat-card">
      <div className="cat-card__head">
        <div className="cat-card__titles">
          <h2 className="cat-card__name">{node.name}</h2>
          <p className="cat-card__meta">
            {plural(categoryProductCount(catalog, node.slug), 'product')}
            <StatusBadge status={activeStatus(node)} />
          </p>
        </div>
        <RowMenu label={`Actions for ${node.name}`} items={categoryActions(node, null, view)} />
      </div>
      <div className="cat-card__media">{node.image ? <img src={node.image.src} alt="" loading="lazy" /> : <span>No image</span>}</div>
      {children.length > 0 ? (
        <button
          className="cat-card__toggle"
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => toggle(node.slug)}
        >
          <Icon name="chevron" size={18} />
          {subcategories(children.length)}
          <span className="visually-hidden"> of {node.name}</span>
        </button>
      ) : (
        <p className="cat-card__none">No subcategories yet</p>
      )}
      {open && children.length > 0 && <CategoryTree nodes={children} parent={node} id={listId} view={view} />}
      <div className="cat-card__foot">
        <Button className="button--compact" onClick={() => onEdit({ node: null, parent: node.slug })}>
          <Icon name="plus" size={16} />
          Add subcategory<span className="visually-hidden"> to {node.name}</span>
        </Button>
      </div>
    </li>
  )
}

/**
 * After the Cosmic Beauty categories page: a heading card, then one card per
 * top-level category; its subcategories (any depth) open inside the card.
 * Add and Edit category share one centred dialog. Saving keeps it open on
 * the category as stored (a new one turns into its Edit form, where its
 * image can be added) until it is closed; the toast confirms.
 */
export function CategoriesPage() {
  const catalog = useCatalog()
  const { categories } = catalog
  const [expanded, setExpanded] = useState(() => new Set())
  // { slug (null while adding), parent (for a new one), saved }.
  const [editing, setEditing] = useState(null)
  const [formKey, setFormKey] = useState(0)

  function toggle(slug) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(slug)) next.delete(slug)
      else next.add(slug)
      return next
    })
  }

  function onEdit({ node, parent }) {
    setEditing({ slug: node?.slug ?? null, parent, saved: false })
    setFormKey((key) => key + 1)
  }

  const onStatus = (node, active) => setCategoryActive(node.slug, active)
  const view = { catalog, expanded, toggle, onEdit, onStatus }
  const entry = editing?.slug && flattenTree(categories).find(({ node }) => node.slug === editing.slug)
  const target = editing && (entry ? { node: entry.node, parent: entry.parent?.slug ?? null } : { node: null, parent: editing.parent })

  return (
    <div className="admin-page">
      <PageHeading icon="categories" title="Categories" description="Organise the storefront’s categories, nested as deep as they need to go.">
        <Button onClick={() => onEdit({ node: null, parent: null })}>
          <Icon name="plus" size={18} />
          Add category
        </Button>
      </PageHeading>

      {categories.length === 0 ? (
        <p className="pe-empty">No categories yet. Add the first one.</p>
      ) : (
        <ul className="cat-grid" aria-label="Top level categories">
          {categories.map((node) => (
            <CategoryCard key={node.slug} node={node} view={view} />
          ))}
        </ul>
      )}

      <FormDialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={target?.node ? 'Edit category' : 'Add category'}
        formId="category-form"
        submitLabel="Save category"
        firstField="category-name"
        cancelLabel={editing?.saved ? 'Close' : 'Cancel'}
      >
        {target && (
          <CategoryForm
            key={formKey}
            categories={categories}
            editing={target}
            onSaved={(slug, parent) => {
              setEditing({ slug, parent, saved: true })
              setFormKey((key) => key + 1)
              // Open the cards and rows above it, so the saved category is in view.
              if (parent) setExpanded((current) => new Set([...current, ...withAncestors(categories, parent)]))
            }}
          />
        )}
      </FormDialog>
    </div>
  )
}

// Brands ---------------------------------------------------------------------------------

/**
 * After the Cosmic Beauty brand editor: name, logo, display order, status.
 * A new brand is saved first; its logo is uploaded from Edit brand.
 */
function BrandForm({ brands, brand, onSaved }) {
  const [values, setValues] = useState(() => ({
    name: brand?.name ?? '',
    logo: brand?.logo ?? null,
    isActive: brand ? isActive(brand) : true,
    order: String(brand ? brands.indexOf(brand) + 1 : brands.length + 1),
  }))
  const [errors, setErrors] = useState({})
  const maxOrder = brand ? brands.length : brands.length + 1
  const set = (key, value) => setValues((current) => ({ ...current, [key]: value }))

  function pickLogo(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setErrors((current) => ({ ...current, 'brand-logo': 'Choose an image file: PNG, JPG, SVG or WebP.' }))
      return
    }
    setErrors((current) => ({ ...current, 'brand-logo': undefined }))
    // ponytail: a session object URL stands in for the upload; the media API replaces it (never revoked, the mock resets on reload).
    set('logo', URL.createObjectURL(file))
  }

  function submit(event) {
    event.preventDefault()
    const found = {}
    const name = values.name.trim()
    if (!name) found['brand-name'] = 'Enter the brand name.'
    else if (brands.some((item) => item !== brand && item.name.toLowerCase() === name.toLowerCase())) {
      found['brand-name'] = 'Another brand already has this name.'
    }
    if (!WHOLE.test(values.order.trim()) || Number(values.order) < 1 || Number(values.order) > maxOrder) {
      found['brand-order'] = `Enter a position from 1 to ${maxOrder}.`
    }
    setErrors(found)
    const first = Object.keys(found)[0]
    if (first) {
      document.getElementById(first)?.focus()
      return
    }
    onSaved(saveBrand({ slug: brand?.slug, name, logo: values.logo, isActive: values.isActive, order: Number(values.order) }))
  }

  return (
    <form id="brand-form" className="admin-fields" onSubmit={submit} noValidate>
      <Input
        id="brand-name"
        label="Name"
        placeholder="Brand name"
        value={values.name}
        maxLength={40}
        error={errors['brand-name']}
        helperText={`${values.name.length}/40${brand ? ' · A new name reaches every product of this brand.' : ''}`}
        onChange={(event) => set('name', event.target.value)}
        required
      />
      <div className="admin-image-field">
        <p className="field__label">Logo</p>
        <div className="admin-image-field__row">
          <span className="admin-logo-slot">
            {values.logo ? (
              <img src={values.logo} alt="" />
            ) : (
              <span className="admin-logo-slot__empty">
                <Icon name="image" size={22} />
              </span>
            )}
            <span className="visually-hidden">{values.logo ? 'Current logo' : 'No logo yet'}</span>
          </span>
          {brand ? (
            <div className="admin-image-field__actions">
              <label className="button button--secondary button--compact admin-upload">
                <input
                  id="brand-logo"
                  className="visually-hidden"
                  type="file"
                  accept="image/*"
                  aria-describedby={errors['brand-logo'] ? 'brand-logo-message' : 'brand-logo-hint'}
                  onChange={pickLogo}
                />
                <Icon name="upload" size={16} />
                {values.logo ? 'Replace logo' : 'Upload logo'}
              </label>
              {values.logo && (
                <Button variant="secondary" className="button--compact" onClick={() => set('logo', null)}>
                  Remove logo
                </Button>
              )}
            </div>
          ) : (
            <p className="admin-hint admin-image-field__note">Save the brand first, then upload its logo.</p>
          )}
        </div>
        {brand && (
          <p className="admin-hint" id="brand-logo-hint">
            Shown on its card and Home’s brand wall. Kept for this session until uploads arrive with the backend.
          </p>
        )}
        {errors['brand-logo'] && (
          <p className="field__message field__message--error" id="brand-logo-message">
            {errors['brand-logo']}
          </p>
        )}
      </div>
      <Input
        id="brand-order"
        label="Display order"
        value={values.order}
        inputMode="numeric"
        error={errors['brand-order']}
        helperText={`Lower numbers come first on Home’s brand wall and in the Shop filter: 1 to ${maxOrder}.`}
        onChange={(event) => set('order', event.target.value)}
      />
      <fieldset className="admin-status-field">
        <legend className="field__label">Status</legend>
        <Toggle
          id="brand-active"
          checked={values.isActive}
          onChange={(event) => set('isActive', event.target.checked)}
          label="Active"
          description="Archived brands leave the brand wall and the Shop filter; their products stay on sale."
        />
      </fieldset>
    </form>
  )
}

const BRAND_TABS = [
  { value: 'all', label: 'All brands', test: () => true },
  { value: 'active', label: 'Active', test: isActive },
  { value: 'archived', label: 'Archived', test: (brand) => !isActive(brand) },
]

const BRAND_SORTS = [
  { value: 'order', label: 'Sort: Display order' },
  { value: 'name', label: 'Sort: Name A–Z' },
  { value: 'name-desc', label: 'Sort: Name Z–A' },
  { value: 'products', label: 'Sort: Most products' },
]

/**
 * After the Cosmic Beauty brands page: a heading card, All / Active /
 * Archived, search and sort, then a grid of brand cards (logo, name,
 * product count, status, menu). A brand no product carries can be deleted.
 * Saving keeps the brand dialog open on the brand as stored (a new one turns
 * into its Edit form, where its logo can be uploaded); the toast confirms.
 */
export function BrandsPage() {
  const { brands, products } = useCatalog()
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('order')
  // { slug (null while adding), saved }.
  const [editing, setEditing] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const [formKey, setFormKey] = useState(0)
  const count = (brand) => brandProductCount(products, brand.slug)
  const text = query.trim().toLowerCase()
  const filter = BRAND_TABS.find((item) => item.value === tab)
  const results = brands.filter((brand) => filter.test(brand) && brand.name.toLowerCase().includes(text))
  if (sort === 'name') results.sort((a, b) => a.name.localeCompare(b.name))
  if (sort === 'name-desc') results.sort((a, b) => b.name.localeCompare(a.name))
  if (sort === 'products') results.sort((a, b) => count(b) - count(a))

  function open(slug, saved = false) {
    setEditing({ slug, saved })
    setFormKey((key) => key + 1)
  }

  const setStatus = (brand, active) => setBrandActive(brand.slug, active)

  function remove() {
    deleteBrand(deleting.slug)
    setDeleting(null)
  }

  const editingBrand = editing?.slug ? (brands.find((brand) => brand.slug === editing.slug) ?? null) : null

  return (
    <div className="admin-page">
      <PageHeading icon="brands" title="Brands" description="Manage the brands on the storefront. Add, edit and archive brands.">
        <Button onClick={() => open(null)}>
          <Icon name="plus" size={18} />
          Add brand
        </Button>
      </PageHeading>

      <div className="brand-bar">
        <div className="admin-tabs brand-bar__tabs" role="group" aria-label="Show brands">
          {BRAND_TABS.map((item) => (
            <button
              key={item.value}
              className="admin-tab"
              type="button"
              aria-pressed={tab === item.value}
              onClick={() => setTab(item.value)}
            >
              {item.label} ({brands.filter(item.test).length})
            </button>
          ))}
        </div>
        <div className="brand-bar__tools">
          <SearchField label="Search brands" placeholder="Search brands…" value={query} onChange={setQuery} />
          <FilterSelect label="Sort brands" value={sort} onChange={setSort} options={BRAND_SORTS} />
        </div>
      </div>

      <p className="visually-hidden" role="status">
        {results.length} {results.length === 1 ? 'brand' : 'brands'} shown
      </p>
      {results.length === 0 ? (
        <p className="pe-empty">{text ? `No brands match “${query.trim()}”.` : tab === 'all' ? 'No brands yet.' : `No ${tab} brands.`}</p>
      ) : (
        <ul className="brand-grid" aria-label="Brands">
          {results.map((brand) => {
            const carried = count(brand)
            return (
              <li className="brand-card" key={brand.slug}>
                <div className="brand-card__logo">
                  {brand.logo ? <img src={brand.logo} alt="" /> : <span className="brand-card__wordmark" aria-hidden="true">{brand.name}</span>}
                </div>
                <div className="brand-card__row">
                  <div className="brand-card__text">
                    <h2 className="brand-card__name">{brand.name}</h2>
                    <p className="brand-card__count">{plural(carried, 'product')}</p>
                  </div>
                  <RowMenu
                    label={`Actions for ${brand.name}`}
                    items={[
                      { label: 'Edit', icon: 'edit', onSelect: () => open(brand.slug) },
                      isActive(brand)
                        ? { label: 'Archive', icon: 'archive', onSelect: () => setStatus(brand, false) }
                        : { label: 'Reactivate', icon: 'power', onSelect: () => setStatus(brand, true) },
                      ...(carried === 0 ? [{ label: 'Delete', icon: 'trash', danger: true, onSelect: () => setDeleting(brand) }] : []),
                    ]}
                  />
                </div>
                <StatusBadge status={activeStatus(brand)} />
              </li>
            )
          })}
        </ul>
      )}

      <FormDialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        title={editingBrand ? 'Edit brand' : 'Add brand'}
        formId="brand-form"
        submitLabel="Save"
        firstField="brand-name"
        cancelLabel={editing?.saved ? 'Close' : 'Cancel'}
      >
        {editing && (
          <BrandForm key={formKey} brands={brands} brand={editingBrand} onSaved={(slug) => open(slug, true)} />
        )}
      </FormDialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        onCancel={() => setDeleting(null)}
        onConfirm={remove}
        title={deleting ? `Delete ${deleting.name}?` : 'Delete brand?'}
        message="No product carries this brand. It is deleted for this session and cannot be undone."
        confirmLabel="Delete brand"
        danger
      />
    </div>
  )
}

// Inventory ------------------------------------------------------------------------------

/** Why stock moves, and which way: Restock and Returned add, Damaged and Lost remove, corrections either. */
const REASONS = [
  { value: 'restock', label: 'Restock', sign: 1 },
  { value: 'sale-correction', label: 'Sale correction', sign: 0 },
  { value: 'damaged', label: 'Damaged', sign: -1 },
  { value: 'lost', label: 'Lost', sign: -1 },
  { value: 'returned', label: 'Returned', sign: 1 },
  { value: 'manual', label: 'Manual correction', sign: 0 },
]
const reasonLabel = (value) => REASONS.find((item) => item.value === value)?.label ?? value
const signed = (change) => (change > 0 ? `+${change}` : `−${Math.abs(change)}`)

/** Focuses `id` once the modal has opened (it focuses its Close button first). */
function useFocusOnOpen(id) {
  useEffect(() => {
    const frame = requestAnimationFrame(() => document.getElementById(id)?.focus())
    return () => cancelAnimationFrame(frame)
  }, [id])
}

/** The variant a Threshold, History or Adjust panel is about. */
function VariantFacts({ row, children }) {
  return (
    <dl className="order-facts admin-adjust__facts">
      <div>
        <dt>Product</dt>
        <dd>{row.product.name}</dd>
      </div>
      <div>
        <dt>Option</dt>
        <dd>{row.options}</dd>
      </div>
      <div>
        <dt>SKU</dt>
        <dd>{row.sku}</dd>
      </div>
      <div>
        <dt>Current stock</dt>
        <dd>{row.stock}</dd>
      </div>
      {children}
    </dl>
  )
}

/**
 * One variant's explicit low-stock threshold. Without one the variant is
 * never Low stock (no default is assumed); Remove threshold returns it there.
 * Saving keeps the panel open on the variant as stored.
 */
function ThresholdForm({ row, onDone }) {
  const [value, setValue] = useState(row.threshold == null ? '' : String(row.threshold))
  const [error, setError] = useState('')
  useFocusOnOpen('threshold-value')
  const text = value.trim()
  const valid = WHOLE.test(text) && Number(text) >= 1 && Number(text) <= 999

  function submit(event) {
    event.preventDefault()
    if (!valid) {
      setError(`Enter a whole number from 1 to 999${row.threshold == null ? '' : ', or remove the threshold'}.`)
      document.getElementById('threshold-value')?.focus()
      return
    }
    setStockThreshold(row.product.id, row.variant.id, Number(text))
    setValue(String(Number(text)))
    onDone()
  }

  function remove() {
    setStockThreshold(row.product.id, row.variant.id, null)
    setValue('')
    onDone()
    // Remove threshold leaves with the threshold: focus goes back to the field.
    requestAnimationFrame(() => document.getElementById('threshold-value')?.focus())
  }

  return (
    <form id="threshold-form" className="admin-fields" onSubmit={submit} noValidate>
      <VariantFacts row={row}>
        <div>
          <dt>Current threshold</dt>
          <dd>{row.threshold ?? 'Not set'}</dd>
        </div>
      </VariantFacts>
      <Input
        id="threshold-value"
        label="Low-stock threshold"
        value={value}
        inputMode="numeric"
        maxLength={3}
        error={error}
        helperText="Shows Low stock at or below this number while any are left. With no threshold, this variant never shows Low stock."
        onChange={(event) => {
          setValue(event.target.value)
          setError('')
        }}
        required
      />
      <p className="admin-adjust__result" aria-live="polite">
        Status with this threshold: <StatusBadge status={stockStatus(row.stock, valid ? Number(text) : row.threshold)} />
      </p>
      {row.threshold != null && (
        <div>
          <Button variant="secondary" className="button--compact" onClick={remove}>
            <Icon name="close" size={16} />
            Remove threshold
          </Button>
        </div>
      )}
    </form>
  )
}

/** Read-only: this session's movements above the mock's sample entries, newest first. */
function StockHistory({ row, stockLog }) {
  const entries = stockHistory(stockLog, row)
  return (
    <div className="admin-fields">
      <VariantFacts row={row} />
      {entries.length === 0 ? (
        <p className="text-muted">No stock movements recorded yet.</p>
      ) : (
        <ol className="admin-history" aria-label="Stock movements, newest first">
          {entries.map((entry) => (
            <li className="admin-history__item" key={`${entry.at}-${entry.from}-${entry.to}`}>
              <span className="admin-history__reason">{reasonLabel(entry.reason)}</span>
              <span className={`admin-history__change ${entry.change > 0 ? 'is-up' : 'is-down'}`}>
                {signed(entry.change)}
              </span>
              <span className="admin-history__meta">
                <time dateTime={entry.at}>{formatWhen(entry.at)}</time> · Stock {entry.from} → {entry.to}
                {entry.note && ` · ${entry.note}`}
                {entry.session && ' · This session'}
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="admin-hint">
        Mock history: older entries are sample data, and changes made this session are added at the top. The full
        audit log arrives with the backend.
      </p>
    </div>
  )
}

function AdjustStockForm({ row, onDone }) {
  const [reason, setReason] = useState('restock')
  const [change, setChange] = useState('')
  const [error, setError] = useState('')
  const rule = REASONS.find((item) => item.value === reason)
  const parsed = /^[+-]?\d+$/.test(change.trim()) ? Number(change.trim()) : null
  const result = parsed === null ? null : row.stock + parsed
  useFocusOnOpen('adjust-reason')

  function submit(event) {
    event.preventDefault()
    let message = ''
    if (parsed === null || parsed === 0) message = 'Enter a whole number other than zero, like 5 or -2.'
    else if (rule.sign === 1 && parsed < 0) message = `${rule.label} adds stock: enter a positive number.`
    else if (rule.sign === -1 && parsed > 0) message = `${rule.label} removes stock: enter a negative number, like -1.`
    else if (result < 0) message = `That would leave ${result} in stock. Stock cannot go below zero (${row.stock} on hand).`
    setError(message)
    if (message) {
      document.getElementById('adjust-change')?.focus()
      return
    }
    adjustStock(row.product.id, row.variant.id, parsed, reason)
    // The facts above now show the new stock; the next adjustment starts empty.
    setChange('')
    onDone()
  }

  return (
    <form id="adjust-form" className="admin-fields" onSubmit={submit} noValidate>
      <VariantFacts row={row} />
      <Select
        id="adjust-reason"
        label="Reason"
        value={reason}
        helperText="Restock and Returned add stock; Damaged and Lost remove it; corrections go either way."
        onChange={(event) => setReason(event.target.value)}
      >
        {REASONS.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </Select>
      <Input
        id="adjust-change"
        label="Quantity change"
        value={change}
        inputMode="numeric"
        placeholder={rule.sign === -1 ? 'e.g. -1' : 'e.g. 5'}
        error={error}
        helperText="A positive number adds stock, a negative one removes it."
        onChange={(event) => {
          setChange(event.target.value)
          setError('')
        }}
        required
      />
      <p className="admin-adjust__result" aria-live="polite">
        Resulting stock: <strong>{result === null ? '—' : `${row.stock} → ${result}`}</strong>
        {result !== null && result < 0 && <span className="admin-adjust__warn"> (below zero, not allowed)</span>}
      </p>
    </form>
  )
}

/** "Low or out of stock" first: Overview's Inventory alerts open on it (?status=alerts). */
const STOCK_FILTERS = {
  alerts: { label: 'Low or out of stock', test: (row) => row.status !== 'in_stock' },
  ...Object.fromEntries(
    ['in_stock', 'low_stock', 'out_of_stock'].map((value) => [value, { label: STATUS[value].label, test: (row) => row.status === value }]),
  ),
}
const stockOptions = (rows) => [
  { value: '', label: 'All stock states' },
  ...Object.entries(STOCK_FILTERS).map(([value, filter]) => ({
    value,
    label: `${filter.label} (${rows.filter(filter.test).length})`,
  })),
]

const PANELS = {
  threshold: { title: 'Low-stock threshold', form: 'threshold-form', submit: 'Save threshold' },
  history: { title: 'Stock history' },
  adjust: { title: 'Adjust stock', form: 'adjust-form', submit: 'Save adjustment' },
}

/**
 * One row per variant (SKU). Its three-dot menu holds Threshold, History and
 * Adjust, each in a focused modal. Search, category and status sit in the
 * address: Overview's alerts open ?status=alerts, an alert row ?q=<SKU>.
 */
export function InventoryPage() {
  const { products, categories, stockLog } = useCatalog()
  const [query, setQuery] = useQueryParam('q')
  const [category, setCategory] = useQueryParam('category')
  const [status, setStatus] = useQueryParam('status')
  // { kind, id (the variant row), saved }: the panel follows the row as stored, so a save keeps it open.
  const [panel, setPanel] = useState(null)

  const rows = inventoryRows(products)
  // Every word typed must appear in the product, option or SKU ("ivory 38", "luna rose").
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const results = rows.filter(
    (row) =>
      inCategory(categories, category)(row.product) &&
      (!STOCK_FILTERS[status] || STOCK_FILTERS[status].test(row)) &&
      words.every((word) => `${row.product.name} ${row.options} ${row.sku}`.toLowerCase().includes(word)),
  )
  const paged = usePaged(results, `${query}|${category}|${status}`)
  const shown = panel && PANELS[panel.kind]
  const row = panel && rows.find((item) => item.id === panel.id)
  const close = () => setPanel(null)
  const done = () => setPanel((current) => ({ ...current, saved: true }))

  return (
    <div className="admin-page">
      <PageHeading
        title="Inventory"
        description="Stock on hand for every option a shopper can choose. A variant counts as Low stock only once it has an explicitly saved threshold."
      />

      <Card>
        <div className="admin-filterbar">
          <SearchField showLabel label="Search" placeholder="Product name, option or SKU" value={query} onChange={setQuery} />
          <FilterSelect showLabel label="Category" value={category} onChange={setCategory} options={categoryOptions(categories)} />
          <FilterSelect showLabel label="Stock" value={status} onChange={setStatus} options={stockOptions(rows)} />
        </div>
        <p className="admin-results" role="status">
          {results.length === 0
            ? 'No variants match these filters.'
            : `${results.length} ${results.length === 1 ? 'variant' : 'variants'}, showing ${paged.from}–${paged.to}.`}
        </p>

        <TableScroll label="Inventory">
          <table className="admin-table">
            <caption className="visually-hidden">Inventory</caption>
            <thead>
              <tr>
                <th scope="col">Product / Variant / SKU</th>
                <th scope="col" className="is-num">
                  On hand
                </th>
                <th scope="col" className="is-num">
                  Threshold
                </th>
                <th scope="col">State</th>
                <th scope="col" className="is-action">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.length === 0 ? (
                <EmptyRow colSpan={5}>No stock matches these filters.</EmptyRow>
              ) : (
                paged.rows.map((row) => (
                  <tr key={row.id}>
                    <th scope="row">
                      <span className="admin-item">
                        <Thumb image={row.product.images?.[0]} />
                        <span className="admin-item__text">
                          <span className="admin-item__name">{row.product.name}</span>
                          <span className="admin-item__meta">{row.options}</span>
                          <span className="admin-item__meta">
                            SKU <span className="admin-sku">{row.sku}</span>
                          </span>
                        </span>
                      </span>
                    </th>
                    <td className="is-num">{row.stock}</td>
                    <td className="is-num">{row.threshold ?? <span className="text-muted">Not set</span>}</td>
                    <td>
                      <StatusBadge status={row.status} />
                    </td>
                    <td className="is-action">
                      <RowMenu
                        label={`Actions for ${row.product.name}, ${row.options}`}
                        items={[
                          { label: 'Threshold', icon: 'threshold', onSelect: () => setPanel({ kind: 'threshold', id: row.id }) },
                          { label: 'History', icon: 'history', onSelect: () => setPanel({ kind: 'history', id: row.id }) },
                          { label: 'Adjust', icon: 'adjust', onSelect: () => setPanel({ kind: 'adjust', id: row.id }) },
                        ]}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </TableScroll>
        <TableFooter paged={paged} noun="variants" />
      </Card>

      <Modal
        className="admin-modal"
        open={Boolean(panel)}
        onClose={close}
        title={shown?.title ?? 'Inventory'}
        actions={
          shown?.form ? (
            <>
              <Button variant="secondary" onClick={close}>
                {panel.saved ? 'Close' : 'Cancel'}
              </Button>
              <Button type="submit" form={shown.form}>
                {shown.submit}
              </Button>
            </>
          ) : (
            <Button variant="secondary" onClick={close}>
              Close
            </Button>
          )
        }
      >
        {row && panel.kind === 'threshold' && <ThresholdForm key={row.id} row={row} onDone={done} />}
        {row && panel.kind === 'history' && <StockHistory row={row} stockLog={stockLog} />}
        {row && panel.kind === 'adjust' && <AdjustStockForm key={row.id} row={row} onDone={done} />}
      </Modal>
    </div>
  )
}
