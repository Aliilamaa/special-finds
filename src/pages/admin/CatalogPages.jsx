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
import { Input, Select, Textarea, Toggle } from '../../components/common/FormControls.jsx'
import { Modal } from '../../components/common/Overlays.jsx'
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
  IMAGE_TYPES,
  adjustStock,
  deleteBrand,
  deleteCategory,
  flattenTree,
  isActive,
  productName,
  saveBrand,
  saveCategory,
  setBrandActive,
  setCategoryActive,
  setStockThreshold,
  uploadImage,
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
  name: (a, b) => productName(a).localeCompare(productName(b)),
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
 * to the list as it was left; Clear all filters drops search, category and
 * status at once (the sort stays: it orders the list, it does not narrow it).
 * Each row's one action is Edit.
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
      (!text || `${productName(product)} ${product.brand}`.toLowerCase().includes(text)),
  )
  if (SORTERS[sort]) results.sort(SORTERS[sort])
  const paged = usePaged(results, `${query}|${category}|${status}|${sort}`)

  function clearFilters(event) {
    // The button leaves with the filters: the search box takes the focus.
    const search = event.currentTarget.closest('.admin-toolbar').querySelector('input')
    setQuery('')
    setCategory('')
    setStatus('')
    search.focus()
  }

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
          {(query || category || status) && (
            <button className="admin-clear" type="button" onClick={clearFilters}>
              Clear all filters
            </button>
          )}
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
                          <span className="admin-item__name">
                            {productName(product)}
                            {product.isNewArrival && (
                              <Badge tone="new-arrival" className="admin-item__badge">
                                New Arrival
                              </Badge>
                            )}
                          </span>
                        </span>
                      </span>
                    </th>
                    <td>{categoryPath(categories, product.category)}</td>
                    <td>{product.brand}</td>
                    <td>
                      {/* A Draft may not have its base price yet. */}
                      {product.basePriceCents === null ? (
                        <span className="text-muted">No price yet</span>
                      ) : (
                        <Price item={product} from={product.hasPriceRange} className="admin-price" />
                      )}
                    </td>
                    <td className="is-num">{totalStock(product)}</td>
                    <td>
                      <StatusBadge status={productStatus(product)} />
                    </td>
                    <td className="is-action">
                      <EditButton
                        name={productName(product)}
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

// Category images and brand logos ----------------------------------------------------------

/**
 * An image from the Admin's own device (laptop, phone): its preview, Upload
 * or Replace (a file input), Remove, a hint, and a wrong-type error.
 * `uploadImage` stands in for the media API, so `onChange` gets a session
 * URL, or null once removed.
 */
function ImageUpload({ id, label, noun, src, slot, hint, onChange }) {
  const [error, setError] = useState('')

  async function pick(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const url = await uploadImage(file)
    setError(url ? '' : 'Choose a JPEG, PNG or WebP image.')
    if (url) onChange(url)
  }

  return (
    <div className="admin-image-field">
      <p className="field__label">
        {label} <span className="field__optional">(optional)</span>
      </p>
      <div className="admin-image-field__row">
        <span className={slot}>
          {src ? <img src={src} alt="" /> : <span>No {noun}</span>}
          {src && <span className="visually-hidden">Current {noun}</span>}
        </span>
        <div className="admin-image-field__actions">
          <label className="button button--secondary button--compact admin-upload">
            <input
              id={id}
              className="visually-hidden"
              type="file"
              accept={IMAGE_TYPES.join(',')}
              aria-describedby={error ? `${id}-message` : `${id}-hint`}
              onChange={pick}
            />
            <Icon name="upload" size={16} />
            {src ? `Replace ${noun}` : `Upload ${noun}`}
          </label>
          {src && (
            <Button variant="secondary" className="button--compact" onClick={() => onChange(null)}>
              Remove {noun}
            </Button>
          )}
        </div>
      </div>
      <p className="admin-hint" id={`${id}-hint`}>
        {hint} JPEG, PNG or WebP from this device, kept for this session until uploads arrive with the backend.
      </p>
      {error && (
        <p className="field__message field__message--error" id={`${id}-message`}>
          {error}
        </p>
      )}
    </div>
  )
}

/**
 * Delete for an archived category or brand: a confirm, or, while anything
 * still depends on it (`blockers`, a sentence each), why it cannot go yet.
 */
function DeleteDialog({ item, noun, blockers, onConfirm, onClose }) {
  const blocked = blockers.length > 0
  return (
    <Modal
      className="admin-modal admin-form-dialog"
      open={Boolean(item)}
      onClose={onClose}
      title={!item ? `Delete ${noun}?` : blocked ? `${item.name} can’t be deleted yet` : `Delete ${item.name}?`}
      actions={
        blocked ? (
          <Button variant="secondary" onClick={onClose}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="danger" onClick={onConfirm}>
              Delete {noun}
            </Button>
          </>
        )
      }
    >
      {blocked ? (
        <>
          <p>{item.name} is still in use:</p>
          <ul className="admin-reasons">
            {blockers.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>It is deleted for this session and cannot be undone.</p>
      )}
    </Modal>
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
 * After the Cosmic Beauty category editor: name, image (from the Admin's
 * device), parent, display order, status.
 */
function CategoryForm({ categories, editing, onSaved }) {
  const node = editing.node
  const startParent = editing.parent ?? ''
  const [values, setValues] = useState(() => ({
    name: node?.name ?? '',
    parent: startParent,
    image: node?.image?.src ?? null,
    isActive: node ? isActive(node) : true,
    order: String(
      node ? siblingsOf(categories, startParent).indexOf(node) + 1 : siblingsOf(categories, startParent).length + 1,
    ),
  }))
  const [errors, setErrors] = useState({})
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
    saveCategory({
      slug: node?.slug,
      name,
      parent: values.parent || null,
      image: values.image ? { src: values.image, alt: name } : null,
      isActive: values.isActive,
      order: Number(values.order),
    })
    onSaved(values.parent)
  }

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
      <ImageUpload
        id="category-image"
        label="Image"
        noun="image"
        src={values.image}
        slot="admin-image-field__preview"
        hint="The photo on its card, here and on Home."
        onChange={(src) => set('image', src)}
      />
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

/** A category's menu: Edit, Add subcategory and Archive while active; Edit, Reactivate and Delete once archived. */
function categoryActions(node, parent, { onEdit, onStatus, onDelete }) {
  const edit = { label: 'Edit', icon: 'edit', onSelect: () => onEdit({ node, parent: parent?.slug ?? null }) }
  return isActive(node)
    ? [
        edit,
        { label: 'Add subcategory', icon: 'plus', onSelect: () => onEdit({ node: null, parent: node.slug }) },
        { label: 'Archive', icon: 'archive', tone: 'warning', onSelect: () => onStatus(node, false) },
      ]
    : [
        edit,
        { label: 'Reactivate', icon: 'check', tone: 'success', onSelect: () => onStatus(node, true) },
        { label: 'Delete', icon: 'trash', tone: 'danger', onSelect: () => onDelete(node) },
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
      {isActive(node) && (
        <div className="cat-card__foot">
          <Button className="button--compact" onClick={() => onEdit({ node: null, parent: node.slug })}>
            <Icon name="plus" size={16} />
            Add subcategory<span className="visually-hidden"> to {node.name}</span>
          </Button>
        </div>
      )}
    </li>
  )
}

/** Why a category cannot be deleted yet: its subcategories, then the products filed under it. */
function categoryBlockers(catalog, node) {
  const children = node.children?.length ?? 0
  const products = catalog.products.filter((product) => product.category === node.slug).length
  return [
    ...(children ? [`It still has ${subcategories(children)}: delete or move ${children === 1 ? 'it' : 'them'} first.`] : []),
    ...(products
      ? [`${plural(products, 'product')} still ${products === 1 ? 'uses' : 'use'} it: move ${products === 1 ? 'it' : 'them'} to another category first.`]
      : []),
  ]
}

/**
 * After the Cosmic Beauty categories page: a heading card, then one card per
 * top-level category; its subcategories (any depth) open inside the card.
 * Add and Edit category share one centred dialog; a successful save closes
 * it and the toast confirms. An archived category can be deleted once nothing
 * depends on it (the dialog says what still does).
 */
export function CategoriesPage() {
  const catalog = useCatalog()
  const { categories } = catalog
  const [expanded, setExpanded] = useState(() => new Set())
  // { slug (null while adding), parent (for a new one) }.
  const [editing, setEditing] = useState(null)
  const [deleting, setDeleting] = useState(null)

  function toggle(slug) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(slug)) next.delete(slug)
      else next.add(slug)
      return next
    })
  }

  const onEdit = ({ node, parent }) => setEditing({ slug: node?.slug ?? null, parent })
  const onStatus = (node, active) => setCategoryActive(node.slug, active)
  const view = { catalog, expanded, toggle, onEdit, onStatus, onDelete: setDeleting }
  const entry = editing?.slug && flattenTree(categories).find(({ node }) => node.slug === editing.slug)
  const target = editing && (entry ? { node: entry.node, parent: entry.parent?.slug ?? null } : { node: null, parent: editing.parent })

  function remove() {
    deleteCategory(deleting.slug)
    setDeleting(null)
  }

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
      >
        {target && (
          <CategoryForm
            categories={categories}
            editing={target}
            onSaved={(parent) => {
              setEditing(null)
              // Open the cards and rows above it, so the saved category is in view.
              if (parent) setExpanded((current) => new Set([...current, ...withAncestors(categories, parent)]))
            }}
          />
        )}
      </FormDialog>

      <DeleteDialog
        item={deleting}
        noun="category"
        blockers={deleting ? categoryBlockers(catalog, deleting) : []}
        onConfirm={remove}
        onClose={() => setDeleting(null)}
      />
    </div>
  )
}

// Brands ---------------------------------------------------------------------------------

/** After the Cosmic Beauty brand editor: name, logo (from the Admin's device), display order, status. */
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
    saveBrand({ slug: brand?.slug, name, logo: values.logo, isActive: values.isActive, order: Number(values.order) })
    onSaved()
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
      <ImageUpload
        id="brand-logo"
        label="Logo"
        noun="logo"
        src={values.logo}
        slot="admin-logo-slot"
        hint="Shown on its card and Home’s brand wall."
        onChange={(src) => set('logo', src)}
      />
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

const brandBlocker = (carried) =>
  `${plural(carried, 'product')} still ${carried === 1 ? 'carries' : 'carry'} it: choose another brand for ${carried === 1 ? 'it' : 'them'} first.`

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
 * product count, status, menu). Add and Edit share one centred dialog; a
 * successful save closes it and the toast confirms. An archived brand can be
 * deleted once no product carries it (the dialog says when one still does).
 */
export function BrandsPage() {
  const { brands, products } = useCatalog()
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('order')
  // { slug (null while adding) }.
  const [editing, setEditing] = useState(null)
  const [deleting, setDeleting] = useState(null)
  const count = (brand) => brandProductCount(products, brand.slug)
  const text = query.trim().toLowerCase()
  const filter = BRAND_TABS.find((item) => item.value === tab)
  const results = brands.filter((brand) => filter.test(brand) && brand.name.toLowerCase().includes(text))
  if (sort === 'name') results.sort((a, b) => a.name.localeCompare(b.name))
  if (sort === 'name-desc') results.sort((a, b) => b.name.localeCompare(a.name))
  if (sort === 'products') results.sort((a, b) => count(b) - count(a))

  const open = (slug) => setEditing({ slug })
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
                      ...(isActive(brand)
                        ? [{ label: 'Archive', icon: 'archive', tone: 'warning', onSelect: () => setStatus(brand, false) }]
                        : [
                            { label: 'Reactivate', icon: 'check', tone: 'success', onSelect: () => setStatus(brand, true) },
                            { label: 'Delete', icon: 'trash', tone: 'danger', onSelect: () => setDeleting(brand) },
                          ]),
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
      >
        {editing && <BrandForm brands={brands} brand={editingBrand} onSaved={() => setEditing(null)} />}
      </FormDialog>

      <DeleteDialog
        item={deleting}
        noun="brand"
        blockers={deleting && count(deleting) ? [brandBlocker(count(deleting))] : []}
        onConfirm={remove}
        onClose={() => setDeleting(null)}
      />
    </div>
  )
}

// Inventory ------------------------------------------------------------------------------

/** What moved stock, as history names it: Adjust, product editor saves (manual), and the sample entries' reasons. */
const REASONS = {
  adjustment: 'Stock adjustment',
  manual: 'Manual correction',
  restock: 'Restock',
  'sale-correction': 'Sale correction',
  damaged: 'Damaged',
  lost: 'Lost',
  returned: 'Returned',
}
const reasonLabel = (value) => REASONS[value] ?? value
const signed = (change) => (change > 0 ? `+${change}` : `−${Math.abs(change)}`)

/** Focuses `id` once its modal has opened (it focuses its Close button first). */
function useFocusOnOpen(id, open = true) {
  useEffect(() => {
    if (!open) return undefined
    const frame = requestAnimationFrame(() => document.getElementById(id)?.focus())
    return () => cancelAnimationFrame(frame)
  }, [id, open])
}

/** The variant a Threshold, History or Adjust panel is about. */
function VariantFacts({ row, children }) {
  return (
    <dl className="order-facts admin-adjust__facts">
      <div>
        <dt>Product</dt>
        <dd>{productName(row.product)}</dd>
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
 * Saving or removing closes the panel; the toast confirms.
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
    onDone()
  }

  function remove() {
    setStockThreshold(row.product.id, row.variant.id, null)
    onDone()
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

/**
 * A signed change to one variant's stock. Adding applies at once; deducting
 * first asks why in a small dialog, where the reason is optional (kept in the
 * stock history only when written). Either way the panel closes and the toast
 * confirms.
 */
function AdjustStockForm({ row, onDone }) {
  const [change, setChange] = useState('')
  const [error, setError] = useState('')
  const [deducting, setDeducting] = useState(false)
  const [note, setNote] = useState('')
  const parsed = /^[+-]?\d+$/.test(change.trim()) ? Number(change.trim()) : null
  const result = parsed === null ? null : row.stock + parsed
  useFocusOnOpen('adjust-change')
  useFocusOnOpen('adjust-note', deducting)

  function submit(event) {
    event.preventDefault()
    let message = ''
    if (parsed === null || parsed === 0) message = 'Enter a whole number other than zero, like 5 or -2.'
    else if (result < 0) message = `That would leave ${result} in stock. Stock cannot go below zero (${row.stock} on hand).`
    setError(message)
    if (message) {
      document.getElementById('adjust-change')?.focus()
      return
    }
    if (parsed < 0) setDeducting(true)
    else apply()
  }

  function apply(text = '') {
    adjustStock(row.product.id, row.variant.id, parsed, text.trim() || undefined)
    onDone()
  }

  return (
    <>
      <form id="adjust-form" className="admin-fields" onSubmit={submit} noValidate>
        <VariantFacts row={row} />
        <Input
          id="adjust-change"
          label="Quantity change"
          value={change}
          inputMode="numeric"
          placeholder="e.g. 5 or -2"
          error={error}
          helperText="A positive number adds stock; a negative one deducts it."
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

      <Modal
        className="admin-modal admin-form-dialog admin-reason-dialog"
        open={deducting}
        onClose={() => setDeducting(false)}
        title="Reason for deduction"
        actions={
          <>
            <Button variant="secondary" onClick={() => setDeducting(false)}>
              Cancel
            </Button>
            <Button onClick={() => apply(note)}>Confirm deduction</Button>
          </>
        }
      >
        <div className="admin-fields">
          <p className="admin-adjust__result">
            Deducting {parsed === null ? 0 : Math.abs(parsed)} from {productName(row.product)}, {row.options}:{' '}
            <strong>{result === null ? '—' : `${row.stock} → ${result}`}</strong>
          </p>
          <Textarea
            id="adjust-note"
            label={
              <>
                Reason <span className="field__optional">(optional)</span>
              </>
            }
            value={note}
            maxLength={200}
            placeholder="e.g. Damaged in storage"
            helperText="Kept with this change in the variant’s stock history."
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </Modal>
    </>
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
  // { kind, id (the variant row) }: a successful save closes it.
  const [panel, setPanel] = useState(null)

  const rows = inventoryRows(products)
  // Every word typed must appear in the product, option or SKU ("ivory 38", "luna rose").
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const results = rows.filter(
    (row) =>
      inCategory(categories, category)(row.product) &&
      (!STOCK_FILTERS[status] || STOCK_FILTERS[status].test(row)) &&
      words.every((word) => `${productName(row.product)} ${row.options} ${row.sku}`.toLowerCase().includes(word)),
  )
  const paged = usePaged(results, `${query}|${category}|${status}`)
  const shown = panel && PANELS[panel.kind]
  const row = panel && rows.find((item) => item.id === panel.id)
  const close = () => setPanel(null)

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
                          <span className="admin-item__name">{productName(row.product)}</span>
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
                        label={`Actions for ${productName(row.product)}, ${row.options}`}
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
                Cancel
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
        {row && panel.kind === 'threshold' && <ThresholdForm key={row.id} row={row} onDone={close} />}
        {row && panel.kind === 'history' && <StockHistory row={row} stockLog={stockLog} />}
        {row && panel.kind === 'adjust' && <AdjustStockForm key={row.id} row={row} onDone={close} />}
      </Modal>
    </div>
  )
}
