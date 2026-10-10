import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ApiError } from '../../api/client.js'
import {
  createAdminBrand,
  deleteAdminBrand,
  loadAdminBrands,
  setAdminBrandStatus,
  updateAdminBrand,
} from '../../api/brands.js'
import {
  createAdminCategory,
  deleteAdminCategory,
  loadAdminCategories,
  setAdminCategoryStatus,
  updateAdminCategory,
} from '../../api/categories.js'
import { IMAGE_TYPES, mediaUploadMessage, uploadMedia } from '../../api/media.js'
import { getAdminProducts } from '../../api/products.js'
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
  SelectMenu,
  StatusBadge,
  TableFooter,
  TableScroll,
  Thumb,
  Toolbar,
} from '../../components/admin/AdminUI.jsx'
import { STATUS, formatWhen, usePaged, useQueryParam } from '../../components/admin/admin-helpers.js'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import { Skeleton } from '../../components/common/Feedback.jsx'
import { Input, Textarea } from '../../components/common/FormControls.jsx'
import { Modal } from '../../components/common/Overlays.jsx'
import Price from '../../components/storefront/Price.jsx'
import {
  categoryIndexOf,
  categoryPath,
  inventoryRows,
  stockHistory,
  reservedUnits,
  stockStatus,
  useOrders,
} from '../../data/mock-admin.js'
import {
  adjustStock,
  flattenTree,
  isActive,
  productName,
  setStockThreshold,
  useCatalog,
} from '../../data/mock-store.js'
import { effectivePriceCents } from '../../utils/catalog.js'

// Categories and Brands are PostgreSQL-backed. Products and Inventory remain
// mocked until their own gates and only consume those real reference lists.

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

const PRODUCT_STATUS_OPTIONS = [
  { value: '', label: 'All statuses' },
  ...['draft', 'active', 'archived'].map((value) => ({ value, label: STATUS[value].label })),
]

/**
 * The filters live in the address, so the editor's Back to Products returns
 * to the list as it was left; Clear all filters drops search, category and
 * status at once. The list keeps catalogue order (newest products first).
 * Each row's one action is Edit.
 */
export function ProductsPage() {
  const { categories, brands } = useCatalog()
  const location = useLocation()
  const navigate = useNavigate()
  const [query, setQuery] = useQueryParam('q')
  const [category, setCategory] = useQueryParam('category')
  const [brand, setBrand] = useQueryParam('brand')
  const [status, setStatus] = useQueryParam('status')
  const [page, setPage] = useState(1)
  const [retry, setRetry] = useState(0)
  const [result, setResult] = useState({ items: [], pagination: { page: 1, pageSize: 10, total: 0, pages: 1 }, counts: {} })
  const requestKey = `${page}|${query}|${status}|${category}|${brand}|${retry}`
  const [load, setLoad] = useState({ key: '', status: 'loading' })
  const loadState = load.key === requestKey ? load.status : 'loading'

  useEffect(() => {
    let active = true
    getAdminProducts({ page, pageSize: 10, search: query, status, category, brand })
      .then((value) => { if (active) { setResult(value); setLoad({ key: requestKey, status: 'ready' }) } })
      .catch(() => active && setLoad({ key: requestKey, status: 'error' }))
    return () => { active = false }
  }, [page, query, status, category, brand, retry, requestKey])

  const filter = (setter) => (value) => { setPage(1); setter(value) }

  const paged = {
    ...result.pagination,
    from: result.pagination.total ? (result.pagination.page - 1) * result.pagination.pageSize + 1 : 0,
    to: Math.min(result.pagination.page * result.pagination.pageSize, result.pagination.total),
    setPage,
  }

  function clearFilters(event) {
    // The button leaves with the filters: the search box takes the focus.
    const search = event.currentTarget.closest('.admin-toolbar').querySelector('input')
    setQuery('')
    setCategory('')
    setBrand('')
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
          <SearchField label="Search products" placeholder="Search by product or brand" value={query} onChange={filter(setQuery)} />
          <FilterSelect label="Category" value={category} onChange={filter(setCategory)} options={categoryOptions(categories)} />
          <FilterSelect label="Brand" value={brand} onChange={filter(setBrand)} options={[{ value: '', label: 'All brands' }, ...brands.map((item) => ({ value: item.slug, label: item.name }))]} />
          <FilterSelect label="Status" value={status} onChange={filter(setStatus)} options={PRODUCT_STATUS_OPTIONS} />
          {(query || category || brand || status) && (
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
              {loadState === 'loading' ? (
                <tr><td colSpan={7}><span className="visually-hidden" role="status">Loading Products</span><Skeleton variant="block" /></td></tr>
              ) : loadState === 'error' ? (
                <tr><td className="admin-table__empty" colSpan={7}><p role="alert">Products couldn’t be loaded.</p><Button className="button--compact" onClick={() => setRetry((value) => value + 1)}>Try again</Button></td></tr>
              ) : result.items.length === 0 ? (
                <EmptyRow colSpan={7}>No products match these filters.</EmptyRow>
              ) : (
                result.items.map((product) => (
                  <tr key={product.id}>
                    <th scope="row">
                      <span className="admin-item">
                        <Thumb image={product.primaryImage ? { src: product.primaryImage.url, alt: product.primaryImage.alt } : null} />
                        <span className="admin-item__text">
                          <span className="admin-item__name">
                            {productName(product)}
                            {product.isBestSeller && (
                              <Badge tone="best-seller" className="admin-item__badge">
                                Best Seller
                              </Badge>
                            )}
                          </span>
                        </span>
                      </span>
                    </th>
                    <td>{product.category?.name ?? '—'}</td>
                    <td>{product.brand?.name ?? '—'}</td>
                    <td>
                      {/* A Draft may not have its base price yet. */}
                      {product.basePriceCents == null ? (
                        <span className="text-muted">No price yet</span>
                      ) : (
                        <Price price={{ regularCents: product.basePriceCents, currentCents: effectivePriceCents({ priceCents: product.basePriceCents, salePriceCents: product.salePriceCents }) }} className="admin-price" />
                      )}
                    </td>
                    <td className="is-num">{product.stock.available}</td>
                    <td>
                      <StatusBadge status={product.status} />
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

/**
 * Delete for an archived category or brand: a confirm, or, while anything
 * still depends on it (`blockers`, a sentence each), why it cannot go yet.
 */
function DeleteDialog({ item, noun, blockers, failure = '', retryable = false, busy = false, permanent = false, onConfirm, onClose }) {
  const blocked = blockers.length > 0 || (Boolean(failure) && !retryable)
  return (
    <Modal
      className="admin-modal admin-form-dialog"
      open={Boolean(item)}
      onClose={onClose}
      title={!item ? `Delete ${noun}?` : failure ? `${item.name} wasn’t deleted` : blocked ? `${item.name} can’t be deleted yet` : `Delete ${item.name}?`}
      actions={
        blocked ? (
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Close
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={onConfirm} loading={busy} loadingText="Deleting…">
              Delete {noun}
            </Button>
          </>
        )
      }
    >
      {failure ? (
        <p className="field__message field__message--error" role="alert">{failure}</p>
      ) : blocked ? (
        <>
          <p>{item.name} is still in use:</p>
          <ul className="admin-reasons">
            {blockers.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>{permanent ? 'It will be permanently deleted and cannot be undone.' : 'It is deleted for this session and cannot be undone.'}</p>
      )}
    </Modal>
  )
}

// Categories --------------------------------------------------------------------------

const subcategories = (count) => `${count} ${count === 1 ? 'subcategory' : 'subcategories'}`

function descendantIds(node) {
  return new Set([node.id, ...(node.children ?? []).flatMap((child) => [...descendantIds(child)])])
}

/** The categories a category may sit under: anything but itself and its own subcategories. */
function parentOptions(categories, id) {
  const current = id && flattenTree(categories).find(({ node }) => node.id === id)?.node
  const own = current ? descendantIds(current) : new Set()
  return flattenTree(categories).filter(({ node }) => !own.has(node.id))
}

function siblingsOf(categories, parentId) {
  if (!parentId) return categories
  return flattenTree(categories).find(({ node }) => node.id === parentId)?.node.children ?? []
}

/** `id` and every category above it, so a saved subcategory can be shown open. */
function withAncestors(categories, id) {
  const parents = new Map(flattenTree(categories).map(({ node, parent }) => [node.id, parent?.id]))
  const chain = []
  for (let at = id; at; at = parents.get(at)) chain.push(at)
  return chain
}

const CATEGORY_SERVER_FIELDS = {
  name: 'category-name',
  parentId: 'category-parent',
  imageMediaId: 'category-image',
  position: 'category-order',
}

function CategoryImageUpload({ image, status, error, disabled, onPick, onRetry, onRemove }) {
  const src = image?.src
  const fileName = image?.file?.name ?? image?.fileName
  return (
    <div className="admin-image-field">
      <p className="field__label">
        Image <span className="field__optional">(optional)</span>
      </p>
      <div className="admin-image-field__row">
        <span className="admin-image-field__preview cat-image-preview">
          {src ? <img key={src} src={src} alt="" onError={(event) => { event.currentTarget.hidden = true }} /> : <span>No image</span>}
          {src && <span className="visually-hidden">Selected image</span>}
        </span>
        <div className="admin-image-field__actions">
          <label className="button button--secondary button--compact admin-upload">
            <input
              id="category-image"
              className="visually-hidden"
              type="file"
              accept={IMAGE_TYPES.join(',')}
              disabled={disabled || status === 'uploading'}
              aria-describedby={error ? 'category-image-message' : 'category-image-hint'}
              onChange={onPick}
            />
            <Icon name="upload" size={16} />
            {status === 'uploading' ? 'Uploading…' : src ? 'Replace image' : 'Upload image'}
          </label>
          {status === 'error' && (
            <Button variant="secondary" className="button--compact" onClick={onRetry} disabled={disabled}>
              Retry upload
            </Button>
          )}
          {src && (
            <Button variant="secondary" className="button--compact" onClick={onRemove} disabled={disabled}>
              Remove image
            </Button>
          )}
          {fileName && <span className="cat-image-filename" title={fileName}>{fileName}</span>}
        </div>
      </div>
      <p className="admin-hint" id="category-image-hint">
        The photo on its card, here and on Home. JPEG, PNG or WebP from this device.
      </p>
      {error && (
        <p className="field__message field__message--error" id="category-image-message" role="alert">
          {error}
        </p>
      )}
      {status === 'uploading' && <p className="visually-hidden" role="status">Uploading category image.</p>}
    </div>
  )
}

/**
 * After the Cosmic Beauty category editor: name, image (from the Admin's
 * device), parent and display order. Lifecycle stays in the action menu.
 */
function CategoryForm({ categories, editing, onSaved, onPendingChange }) {
  const node = editing.node
  const startParent = editing.parentId ?? ''
  const [values, setValues] = useState(() => ({
    name: node?.name ?? '',
    parentId: startParent,
    image: node?.image ?? null,
    order: String(
      node ? siblingsOf(categories, startParent).indexOf(node) + 1 : siblingsOf(categories, startParent).length + 1,
    ),
  }))
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [upload, setUpload] = useState({ status: 'idle', file: null, error: '' })
  const uploadToken = useRef(0)
  const previewUrl = useRef(null)
  const siblings = siblingsOf(categories, values.parentId).filter((item) => item.id !== node?.id)
  const maxOrder = siblings.length + 1
  const set = (key, value) => setValues((current) => ({ ...current, [key]: value }))

  function releasePreview() {
    if (!previewUrl.current) return
    URL.revokeObjectURL(previewUrl.current)
    previewUrl.current = null
  }

  useEffect(() => () => {
    uploadToken.current += 1
    releasePreview()
  }, [])

  async function uploadFile(file) {
    const token = ++uploadToken.current
    setUpload({ status: 'uploading', file, error: '' })
    onPendingChange('uploading')
    try {
      const { media } = await uploadMedia(file)
      if (token !== uploadToken.current) return
      releasePreview()
      set('image', { ...media, src: media.url, alt: values.name.trim() })
      setUpload({ status: 'ready', file: null, error: '' })
      onPendingChange('')
      setErrors((current) => {
        const next = { ...current }
        delete next['category-image']
        return next
      })
    } catch (error) {
      if (token !== uploadToken.current) return
      setUpload({ status: 'error', file, error: mediaUploadMessage(error) })
      onPendingChange('')
    }
  }

  function pickImage(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    releasePreview()
    const src = URL.createObjectURL(file)
    previewUrl.current = src
    set('image', { src, file })
    uploadFile(file)
  }

  function removeImage() {
    uploadToken.current += 1
    releasePreview()
    set('image', null)
    setUpload({ status: 'idle', file: null, error: '' })
    onPendingChange('')
    setErrors((current) => {
      const next = { ...current }
      delete next['category-image']
      return next
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (saving) return
    const found = {}
    const name = values.name.trim()
    if (!name) found['category-name'] = 'Enter the category name.'
    else if (siblings.some((item) => item.name.toLowerCase() === name.toLowerCase())) {
      found['category-name'] = `A category named “${name}” already exists here.`
    }
    if (node && values.parentId && descendantIds(node).has(values.parentId)) {
      found['category-parent'] = 'A category cannot sit inside itself or one of its own subcategories.'
    }
    if (!WHOLE.test(values.order.trim()) || Number(values.order) < 1 || Number(values.order) > maxOrder) {
      found['category-order'] = `Enter a position from 1 to ${maxOrder}.`
    }
    if (upload.status === 'uploading') found['category-image'] = 'Wait for the image upload to finish.'
    if (upload.status === 'error') found['category-image'] = upload.error
    setErrors(found)
    const first = Object.keys(found)[0]
    if (first) {
      document.getElementById(first)?.focus()
      return
    }
    const payload = {
      name,
      parentId: values.parentId || null,
      imageMediaId: values.image?.id ?? null,
      position: Number(values.order),
    }
    setSaving(true)
    onPendingChange('saving')
    try {
      if (node) await updateAdminCategory(node.id, payload)
      else await createAdminCategory(payload)
      showToast(node ? 'Category updated.' : 'Category created.')
      onSaved(values.parentId)
    } catch (error) {
      const serverFields = error instanceof ApiError && error.fields
        ? Object.fromEntries(Object.entries(error.fields).map(([key, message]) => [CATEGORY_SERVER_FIELDS[key] ?? key, message]))
        : {}
      if (error instanceof ApiError && error.code === 'category_conflict') {
        serverFields['category-name'] = `A category named “${name}” already exists here.`
      }
      const safeMessage = error instanceof ApiError && error.status < 500
        ? error.message
        : 'Category could not be saved. Your changes are still here; try again.'
      setErrors({ ...serverFields, ...(!Object.keys(serverFields).length && { form: safeMessage }) })
      const first = Object.keys(serverFields)[0]
      if (first) document.getElementById(first)?.focus()
    } finally {
      setSaving(false)
      onPendingChange('')
    }
  }

  return (
    <form id="category-form" className="admin-fields" onSubmit={submit} noValidate aria-busy={saving || undefined}>
      <Input
        id="category-name"
        label="Category name"
        placeholder="e.g. Shoulder Bags"
        value={values.name}
        maxLength={40}
        error={errors['category-name']}
        helperText={`${values.name.length}/40`}
        onChange={(event) => set('name', event.target.value)}
        disabled={saving}
        required
      />
      <CategoryImageUpload
        image={values.image}
        status={upload.status}
        error={errors['category-image'] || upload.error}
        disabled={saving}
        onPick={pickImage}
        onRetry={() => upload.file && uploadFile(upload.file)}
        onRemove={removeImage}
      />
      <SelectMenu
        id="category-parent"
        label="Parent category"
        value={values.parentId}
        options={[
          { value: '', label: 'None (Top level category)' },
          ...parentOptions(categories, node?.id).map(({ node: option }) => ({
            value: option.id,
            label: categoryPath(categories, option.slug),
          })),
        ]}
        error={errors['category-parent']}
        helperText={`Top level categories get their own card in the grid.${node ? ' Its subcategories move with it.' : ''}`}
        disabled={saving}
        onChange={(parentId) =>
          setValues((current) => ({
            ...current,
            parentId,
            order: String(siblingsOf(categories, parentId).filter((item) => item.id !== node?.id).length + 1),
          }))
        }
      />
      <Input
        id="category-order"
        label="Display order"
        value={values.order}
        inputMode="numeric"
        error={errors['category-order']}
        helperText={`Lower numbers appear first among categories sharing a parent: 1 to ${maxOrder}.`}
        onChange={(event) => set('order', event.target.value)}
        disabled={saving}
      />
      {errors.form && <p className="field__message field__message--error" role="alert">{errors.form}</p>}
    </form>
  )
}

/** A category's menu: Edit, Add subcategory and Archive while active; Edit, Reactivate and Delete once archived. */
function categoryActions(node, parent, { onEdit, onStatus, onDelete }) {
  const edit = { label: 'Edit', icon: 'edit', onSelect: () => onEdit({ node, parentId: parent?.id ?? null }) }
  return isActive(node)
    ? [
        edit,
        { label: 'Add subcategory', icon: 'plus', onSelect: () => onEdit({ node: null, parentId: node.id }) },
        { label: 'Archive', icon: 'archive', tone: 'warning', onSelect: () => onStatus(node, false) },
      ]
    : [
        edit,
        { label: 'Reactivate', icon: 'check', tone: 'success', onSelect: () => onStatus(node, true) },
        { label: 'Delete', icon: 'trash', tone: 'danger', onSelect: () => onDelete(node) },
      ]
}

/** Subcategories inside a card, any depth: each level nests (and indents) under its parent's row. */
function CategoryTree({ nodes, parent, id, view, ancestorArchived = false }) {
  const { expanded, toggle } = view
  return (
    <ul className="cat-tree" id={id}>
      {nodes.map((node) => {
        const children = node.children ?? []
        const hiddenByAncestor = ancestorArchived || !isActive(parent)
        const open = expanded.has(node.id)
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
                  onClick={() => toggle(node.id)}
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
                  {plural(node.productCount, 'product')}
                  {children.length > 0 && ` · ${subcategories(children.length)}`}
                  {!isActive(node) && (
                    <>
                      {' · '}
                      <span className="cat-tree__archived">Archived</span>
                    </>
                  )}
                  {isActive(node) && hiddenByAncestor && (
                    <>
                      {' · '}
                      <span className="cat-tree__hidden">Hidden with parent</span>
                    </>
                  )}
                </span>
              </span>
              <RowMenu label={`Actions for ${node.name}`} items={categoryActions(node, parent, view)} />
            </div>
            {open && children.length > 0 && (
              <CategoryTree
                nodes={children}
                parent={node}
                id={listId}
                view={view}
                ancestorArchived={hiddenByAncestor || !isActive(node)}
              />
            )}
          </li>
        )
      })}
    </ul>
  )
}

function CategoryCardImage({ image }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="cat-card__media">
      {image && !failed
        ? <img src={image.src} alt="" loading="lazy" onError={() => setFailed(true)} />
        : <span>No image</span>}
    </div>
  )
}

/** A top-level category's card (Cosmic Beauty): name, count and menu, its photo, its subcategories, Add subcategory. */
function CategoryCard({ node, view }) {
  const { expanded, toggle, onEdit } = view
  const children = node.children ?? []
  const open = expanded.has(node.id)
  const listId = `cat-${node.slug}-children`
  return (
    <li className="cat-card">
      <div className="cat-card__head">
        <div className="cat-card__titles">
          <h2 className="cat-card__name">{node.name}</h2>
          <p className="cat-card__meta">
            {plural(node.productCount, 'product')}
            <StatusBadge status={activeStatus(node)} />
          </p>
        </div>
        <RowMenu label={`Actions for ${node.name}`} items={categoryActions(node, null, view)} />
      </div>
      <CategoryCardImage key={node.image?.src ?? 'empty'} image={node.image} />
      {children.length > 0 ? (
        <button
          className="cat-card__toggle"
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => toggle(node.id)}
        >
          <Icon name="chevron" size={18} />
          {subcategories(children.length)}
          <span className="visually-hidden"> of {node.name}</span>
        </button>
      ) : (
        <p className="cat-card__none">No subcategories yet</p>
      )}
      {open && children.length > 0 && (
        <CategoryTree nodes={children} parent={node} id={listId} view={view} ancestorArchived={!isActive(node)} />
      )}
      {isActive(node) && (
        <div className="cat-card__foot">
          <Button className="button--compact" onClick={() => onEdit({ node: null, parentId: node.id })}>
            <Icon name="plus" size={16} />
            Add subcategory<span className="visually-hidden"> to {node.name}</span>
          </Button>
        </div>
      )}
    </li>
  )
}

/** Why a category cannot be deleted yet: its subcategories, then the products filed under it. */
function categoryBlockers(node) {
  const children = node.childCount
  const products = node.directProductCount
  return [
    ...(children ? [`It still has ${subcategories(children)}: delete or move ${children === 1 ? 'it' : 'them'} first.`] : []),
    ...(products
      ? [`${plural(products, 'product')} still ${products === 1 ? 'uses' : 'use'} it: move ${products === 1 ? 'it' : 'them'} to another category first.`]
      : []),
  ]
}

function CategoriesSkeleton() {
  return (
    <div className="cat-grid cat-grid--loading" aria-busy="true">
      <span className="visually-hidden" role="status">Loading categories</span>
      {[0, 1, 2].map((item) => (
        <Card className="cat-card cat-card--loading" key={item}>
          <Skeleton />
          <Skeleton variant="block" />
          <Skeleton />
        </Card>
      ))}
    </div>
  )
}

function ArchiveCategoryDialog({ category, busy, error, onConfirm, onClose }) {
  const descendants = category?.children?.length ?? 0
  return (
    <Modal
      className="admin-modal admin-form-dialog"
      open={Boolean(category)}
      onClose={busy ? () => {} : onClose}
      title={category ? `Archive ${category.name}?` : 'Archive category?'}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={onConfirm} loading={busy} loadingText="Archiving…">Archive category</Button>
        </>
      }
    >
      <p>
        This hides the category{descendants ? ' and its subcategories' : ''} from the storefront.
        {descendants ? ' Subcategory statuses will not change.' : ''}
      </p>
      {error && <p className="field__message field__message--error" role="alert">{error}</p>}
    </Modal>
  )
}

function hasArchivedAncestor(categories, id) {
  const parents = new Map(flattenTree(categories).map(({ node, parent }) => [node.id, parent]))
  for (let parent = parents.get(id); parent; parent = parents.get(parent.id)) {
    if (!isActive(parent)) return true
  }
  return false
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
  const { categories, categoryStatus } = catalog
  const [expanded, setExpanded] = useState(() => new Set())
  // { id (null while adding), parentId (for a new one) }.
  const [editing, setEditing] = useState(null)
  const [formPending, setFormPending] = useState('')
  const [archiving, setArchiving] = useState(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const [deleting, setDeleting] = useState(null)
  const [deleteError, setDeleteError] = useState('')
  const [deleteRetryable, setDeleteRetryable] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)

  useEffect(() => {
    loadAdminCategories({ force: true }).catch(() => {})
  }, [])

  function toggle(id) {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const onEdit = ({ node, parentId }) => {
    setFormPending('')
    setEditing({ id: node?.id ?? null, parentId })
  }
  const onStatus = async (node, active) => {
    if (!active) {
      setArchiveError('')
      setArchiving(node)
      return
    }
    try {
      await setAdminCategoryStatus(node.id, 'active')
      showToast(
        hasArchivedAncestor(categories, node.id)
          ? 'Category reactivated. It remains hidden while its parent is archived.'
          : 'Category reactivated.',
      )
    } catch {
      showToast('Category could not be reactivated. Try again.', 'error')
    }
  }
  const view = {
    expanded,
    toggle,
    onEdit,
    onStatus,
    onDelete: (node) => {
      setDeleteError('')
      setDeleteRetryable(false)
      setDeleting(node)
    },
  }
  const entry = editing?.id && flattenTree(categories).find(({ node }) => node.id === editing.id)
  const target = editing && (entry ? { node: entry.node, parentId: entry.parent?.id ?? null } : { node: null, parentId: editing.parentId })

  async function confirmArchive() {
    if (archiveBusy) return
    setArchiveBusy(true)
    setArchiveError('')
    try {
      await setAdminCategoryStatus(archiving.id, 'archived')
      setArchiving(null)
      showToast('Category archived.')
    } catch {
      setArchiveError('Category was not archived. Nothing changed; try again.')
    } finally {
      setArchiveBusy(false)
    }
  }

  async function remove() {
    if (deleteBusy) return
    setDeleteBusy(true)
    try {
      await deleteAdminCategory(deleting.id)
      setDeleting(null)
      setDeleteError('')
      showToast('Category deleted.')
    } catch (error) {
      const retryable = !(error instanceof ApiError) || error.status >= 500
      setDeleteRetryable(retryable)
      setDeleteError(
        !retryable
          ? error.message
          : 'Category was not deleted. Nothing changed; try again.',
      )
    } finally {
      setDeleteBusy(false)
    }
  }

  return (
    <div className="admin-page">
      <PageHeading icon="categories" title="Categories" description="Organise the storefront’s categories, nested as deep as they need to go.">
        <Button onClick={() => onEdit({ node: null, parentId: null })}>
          <Icon name="plus" size={18} />
          Add category
        </Button>
      </PageHeading>

      {(categoryStatus === 'loading' || categoryStatus === 'idle') && categories.length === 0 ? (
        <CategoriesSkeleton />
      ) : categoryStatus === 'error' ? (
        <Card className="cat-load-error">
          <p role="alert">Categories couldn’t be loaded. Check your connection, then try again.</p>
          <Button onClick={() => loadAdminCategories({ force: true }).catch(() => {})}>Try again</Button>
        </Card>
      ) : categories.length === 0 ? (
        <div className="pe-empty cat-empty">
          <p>No categories yet.</p>
          <Button className="button--compact" onClick={() => onEdit({ node: null, parentId: null })}>
            <Icon name="plus" size={16} />
            Add category
          </Button>
        </div>
      ) : (
        <ul className="cat-grid" aria-label="Top level categories">
          {categories.map((node) => (
            <CategoryCard key={node.slug} node={node} view={view} />
          ))}
        </ul>
      )}

      <FormDialog
        open={Boolean(editing)}
        onClose={() => {
          if (formPending === 'saving') return
          setFormPending('')
          setEditing(null)
        }}
        title={target?.node ? 'Edit category' : 'Add category'}
        formId="category-form"
        submitLabel="Save category"
        firstField="category-name"
        busy={Boolean(formPending)}
        busyLabel={formPending === 'uploading' ? 'Uploading…' : 'Saving…'}
        closeDisabled={formPending === 'saving'}
      >
        {target && (
          <CategoryForm
            categories={categories}
            editing={target}
            onPendingChange={setFormPending}
            onSaved={(parentId) => {
              setFormPending('')
              setEditing(null)
              // Open the cards and rows above it, so the saved category is in view.
              if (parentId) setExpanded((current) => new Set([...current, ...withAncestors(categories, parentId)]))
            }}
          />
        )}
      </FormDialog>

      <ArchiveCategoryDialog
        category={archiving}
        busy={archiveBusy}
        error={archiveError}
        onConfirm={confirmArchive}
        onClose={() => {
          setArchiving(null)
          setArchiveError('')
        }}
      />

      <DeleteDialog
        item={deleting}
        noun="category"
        blockers={deleting ? categoryBlockers(deleting) : []}
        failure={deleteError}
        retryable={deleteRetryable}
        busy={deleteBusy}
        permanent
        onConfirm={remove}
        onClose={() => {
          setDeleting(null)
          setDeleteError('')
          setDeleteRetryable(false)
          setDeleteBusy(false)
        }}
      />
    </div>
  )
}

// Brands ---------------------------------------------------------------------------------

const BRAND_SERVER_FIELDS = { name: 'brand-name', logoMediaId: 'brand-logo', position: 'brand-order' }

function BrandLogoUpload({ logo, status, error, disabled, onPick, onRetry, onRemove }) {
  const src = logo?.src
  const fileName = logo?.file?.name ?? logo?.fileName
  const [failedSrc, setFailedSrc] = useState(null)
  const failed = failedSrc === src

  return (
    <div className="admin-image-field">
      <p className="field__label">Logo <span className="field__optional">(optional)</span></p>
      <div className="admin-image-field__row">
        <span className="admin-logo-slot">
          {src && !failed ? <img src={src} alt="" onError={() => setFailedSrc(src)} /> : <span>{src ? 'Preview unavailable' : 'No logo'}</span>}
          {src && !failed && <span className="visually-hidden">Selected logo</span>}
        </span>
        <div className="admin-image-field__actions">
          <label className="button button--secondary button--compact admin-upload">
            <input
              id="brand-logo"
              className="visually-hidden"
              type="file"
              accept={IMAGE_TYPES.join(',')}
              disabled={disabled || status === 'uploading'}
              aria-describedby={error ? 'brand-logo-message' : 'brand-logo-hint'}
              onChange={onPick}
            />
            <Icon name="upload" size={16} />
            {status === 'uploading' ? 'Uploading…' : src ? 'Replace logo' : 'Upload logo'}
          </label>
          {status === 'error' && (
            <Button variant="secondary" className="button--compact" onClick={onRetry} disabled={disabled}>Retry upload</Button>
          )}
          {src && (
            <Button variant="secondary" className="button--compact" onClick={onRemove} disabled={disabled}>Remove logo</Button>
          )}
          {fileName && <span className="cat-image-filename" title={fileName}>{fileName}</span>}
        </div>
      </div>
      <p className="admin-hint" id="brand-logo-hint">
        Shown on its card and Home’s brand wall. JPEG, PNG or WebP from this device.
      </p>
      {error && <p className="field__message field__message--error" id="brand-logo-message" role="alert">{error}</p>}
      {status === 'uploading' && <p className="visually-hidden" role="status">Uploading brand logo.</p>}
    </div>
  )
}

/** Existing Brand editor, now backed by Brand and Media APIs. */
function BrandForm({ brands, brand, onSaved, onPendingChange }) {
  const [values, setValues] = useState(() => ({
    name: brand?.name ?? '',
    logo: brand?.logo ?? null,
    order: String(brand?.position ?? brands.length + 1),
  }))
  const [errors, setErrors] = useState({})
  const [saving, setSaving] = useState(false)
  const [upload, setUpload] = useState({ status: 'idle', file: null, error: '' })
  const uploadToken = useRef(0)
  const previewUrl = useRef(null)
  const maxOrder = Math.max(brand?.position ?? 0, brand ? brands.length : brands.length + 1)
  const set = (key, value) => setValues((current) => ({ ...current, [key]: value }))

  function releasePreview() {
    if (!previewUrl.current) return
    URL.revokeObjectURL(previewUrl.current)
    previewUrl.current = null
  }

  useEffect(() => () => {
    uploadToken.current += 1
    releasePreview()
  }, [])

  async function uploadFile(file) {
    const token = ++uploadToken.current
    setUpload({ status: 'uploading', file, error: '' })
    onPendingChange('uploading')
    try {
      const { media } = await uploadMedia(file)
      if (token !== uploadToken.current) return
      releasePreview()
      set('logo', { ...media, src: media.url, alt: values.name.trim() })
      setUpload({ status: 'ready', file: null, error: '' })
      onPendingChange('')
      setErrors((current) => {
        const next = { ...current }
        delete next['brand-logo']
        return next
      })
    } catch (error) {
      if (token !== uploadToken.current) return
      setUpload({ status: 'error', file, error: mediaUploadMessage(error) })
      onPendingChange('')
    }
  }

  function pickLogo(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    releasePreview()
    const src = URL.createObjectURL(file)
    previewUrl.current = src
    set('logo', { src, file })
    uploadFile(file)
  }

  function removeLogo() {
    uploadToken.current += 1
    releasePreview()
    set('logo', null)
    setUpload({ status: 'idle', file: null, error: '' })
    onPendingChange('')
    setErrors((current) => {
      const next = { ...current }
      delete next['brand-logo']
      return next
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (saving) return
    const found = {}
    const name = values.name.trim()
    if (!name) found['brand-name'] = 'Enter the brand name.'
    else if (brands.some((item) => item !== brand && item.name.toLowerCase() === name.toLowerCase())) {
      found['brand-name'] = 'A brand with this name already exists.'
    }
    if (!WHOLE.test(values.order.trim()) || Number(values.order) < 1 || Number(values.order) > maxOrder) {
      found['brand-order'] = `Enter a position from 1 to ${maxOrder}.`
    }
    if (upload.status === 'uploading') found['brand-logo'] = 'Wait for the logo upload to finish.'
    if (upload.status === 'error') found['brand-logo'] = upload.error
    setErrors(found)
    const first = Object.keys(found)[0]
    if (first) {
      document.getElementById(first)?.focus()
      return
    }
    const payload = { name, logoMediaId: values.logo?.id ?? null, position: Number(values.order) }
    setSaving(true)
    onPendingChange('saving')
    try {
      if (brand) await updateAdminBrand(brand.id, payload)
      else await createAdminBrand(payload)
      showToast(brand ? 'Brand updated.' : 'Brand created.')
      onSaved()
    } catch (error) {
      const serverFields = error instanceof ApiError && error.fields
        ? Object.fromEntries(Object.entries(error.fields).map(([key, message]) => [BRAND_SERVER_FIELDS[key] ?? key, message]))
        : {}
      if (error instanceof ApiError && error.code === 'brand_conflict') serverFields['brand-name'] = 'A brand with this name already exists.'
      const safeMessage = error instanceof ApiError && error.status < 500
        ? error.message
        : 'Brand could not be saved. Your changes are still here; try again.'
      setErrors({ ...serverFields, ...(!Object.keys(serverFields).length && { form: safeMessage }) })
      const firstField = Object.keys(serverFields)[0]
      if (firstField) document.getElementById(firstField)?.focus()
    } finally {
      setSaving(false)
      onPendingChange('')
    }
  }

  return (
    <form id="brand-form" className="admin-fields" onSubmit={submit} noValidate aria-busy={saving || undefined}>
      <Input
        id="brand-name"
        label="Brand name"
        placeholder="Brand name"
        value={values.name}
        maxLength={40}
        error={errors['brand-name']}
        helperText={`${values.name.length}/40`}
        onChange={(event) => set('name', event.target.value)}
        disabled={saving}
        required
      />
      <BrandLogoUpload
        logo={values.logo}
        status={upload.status}
        error={errors['brand-logo'] || upload.error}
        disabled={saving}
        onPick={pickLogo}
        onRetry={() => upload.file && uploadFile(upload.file)}
        onRemove={removeLogo}
      />
      <Input
        id="brand-order"
        label="Display order"
        value={values.order}
        inputMode="numeric"
        error={errors['brand-order']}
        helperText={`Lower numbers come first on Home’s brand wall and in the Shop filter: 1 to ${maxOrder}.`}
        onChange={(event) => set('order', event.target.value)}
        disabled={saving}
      />
      {errors.form && <p className="field__message field__message--error" role="alert">{errors.form}</p>}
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
function BrandsSkeleton() {
  return (
    <div className="brand-grid brand-grid--loading" aria-busy="true">
      <span className="visually-hidden" role="status">Loading brands</span>
      {[0, 1, 2].map((item) => (
        <Card className="brand-card brand-card--loading" key={item}>
          <Skeleton variant="block" />
          <Skeleton />
          <Skeleton />
        </Card>
      ))}
    </div>
  )
}

function BrandCardLogo({ brand }) {
  const [failed, setFailed] = useState(false)
  return (
    <div className="brand-card__logo">
      {brand.logo && !failed
        ? <img src={brand.logo.src} alt="" onError={() => setFailed(true)} />
        : <span className="brand-card__wordmark" aria-hidden="true">{brand.name}</span>}
    </div>
  )
}

function ArchiveBrandDialog({ brand, busy, error, onConfirm, onClose }) {
  return (
    <Modal
      className="admin-modal admin-form-dialog"
      open={Boolean(brand)}
      onClose={busy ? () => {} : onClose}
      title={brand ? `Archive ${brand.name}?` : 'Archive brand?'}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={onConfirm} loading={busy} loadingText="Archiving…">Archive brand</Button>
        </>
      }
    >
      <p>This hides the brand from the storefront. Products and the logo will not be changed.</p>
      {error && <p className="field__message field__message--error" role="alert">{error}</p>}
    </Modal>
  )
}

export function BrandsPage() {
  const { brands, brandCounts, brandStatus } = useCatalog()
  const [tab, setTab] = useState('all')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('order')
  const [editing, setEditing] = useState(null)
  const [formPending, setFormPending] = useState('')
  const [archiving, setArchiving] = useState(null)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveError, setArchiveError] = useState('')
  const [deleting, setDeleting] = useState(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [deleteRetryable, setDeleteRetryable] = useState(false)
  const text = query.trim().toLowerCase()
  const filter = BRAND_TABS.find((item) => item.value === tab)
  const results = brands.filter((brand) => filter.test(brand) && brand.name.toLowerCase().includes(text))
  if (sort === 'name') results.sort((a, b) => a.name.localeCompare(b.name))
  if (sort === 'name-desc') results.sort((a, b) => b.name.localeCompare(a.name))
  if (sort === 'products') results.sort((a, b) => b.productCount - a.productCount)

  useEffect(() => {
    loadAdminBrands({ force: true }).catch(() => {})
  }, [])

  const open = (id) => {
    setFormPending('')
    setEditing({ id })
  }
  const setStatus = async (brand, active) => {
    if (!active) {
      setArchiveError('')
      setArchiving(brand)
      return
    }
    try {
      await setAdminBrandStatus(brand.id, 'active')
      showToast('Brand reactivated.')
    } catch {
      showToast('Brand could not be reactivated. Try again.', 'error')
    }
  }

  async function confirmArchive() {
    if (archiveBusy) return
    setArchiveBusy(true)
    setArchiveError('')
    try {
      await setAdminBrandStatus(archiving.id, 'archived')
      setArchiving(null)
      showToast('Brand archived.')
    } catch {
      setArchiveError('Brand was not archived. Nothing changed; try again.')
    } finally {
      setArchiveBusy(false)
    }
  }

  function moveBrandTab(event, index) {
    const offsets = { ArrowRight: 1, ArrowLeft: -1 }
    let next = offsets[event.key] == null ? index : (index + offsets[event.key] + BRAND_TABS.length) % BRAND_TABS.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = BRAND_TABS.length - 1
    if (next === index && !['Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const value = BRAND_TABS[next].value
    setTab(value)
    document.getElementById(`brand-tab-${value}`)?.focus()
  }

  async function remove() {
    if (deleteBusy) return
    setDeleteBusy(true)
    try {
      await deleteAdminBrand(deleting.id)
      setDeleting(null)
      setDeleteError('')
      showToast('Brand deleted.')
    } catch (error) {
      const retryable = !(error instanceof ApiError) || error.status >= 500
      setDeleteRetryable(retryable)
      setDeleteError(!retryable ? error.message : 'Brand was not deleted. Nothing changed; try again.')
    } finally {
      setDeleteBusy(false)
    }
  }

  const editingBrand = editing?.id ? (brands.find((brand) => brand.id === editing.id) ?? null) : null
  const tabCounts = { all: brandCounts.all, active: brandCounts.active, archived: brandCounts.archived }

  return (
    <div className="admin-page">
      <PageHeading icon="brands" title="Brands" description="Manage the brands on the storefront. Add, edit and archive brands.">
        <Button onClick={() => open(null)}>
          <Icon name="plus" size={18} />
          Add brand
        </Button>
      </PageHeading>

      <div className="brand-bar">
        <div className="admin-tabs brand-bar__tabs" role="tablist" aria-label="Show brands">
          {BRAND_TABS.map((item, index) => (
            <button
              key={item.value}
              id={`brand-tab-${item.value}`}
              className="admin-tab"
              type="button"
              role="tab"
              aria-selected={tab === item.value}
              aria-controls="brand-results"
              tabIndex={tab === item.value ? 0 : -1}
              onClick={() => setTab(item.value)}
              onKeyDown={(event) => moveBrandTab(event, index)}
            >
              {item.label} ({tabCounts[item.value]})
            </button>
          ))}
        </div>
        <div className="brand-bar__tools">
          <SearchField label="Search brands" placeholder="Search brands…" value={query} onChange={setQuery} />
          <FilterSelect label="Sort brands" value={sort} onChange={setSort} options={BRAND_SORTS} />
        </div>
      </div>

      <div id="brand-results" role="tabpanel" aria-labelledby={`brand-tab-${tab}`} tabIndex={0}>
        <p className="visually-hidden" role="status">
          {results.length} {results.length === 1 ? 'brand' : 'brands'} shown
        </p>
        {(brandStatus === 'loading' || brandStatus === 'idle') && brands.length === 0 ? (
          <BrandsSkeleton />
        ) : brandStatus === 'error' ? (
          <Card className="cat-load-error">
            <p role="alert">Brands couldn’t be loaded. Check your connection, then try again.</p>
            <Button onClick={() => loadAdminBrands({ force: true }).catch(() => {})}>Try again</Button>
          </Card>
        ) : results.length === 0 ? (
          <div className="pe-empty cat-empty">
            <p>{text ? `No brands match “${query.trim()}”.` : tab === 'all' ? 'No brands yet.' : `No ${tab} brands.`}</p>
            {!text && tab === 'all' && (
              <Button className="button--compact" onClick={() => open(null)}>
                <Icon name="plus" size={16} />
                Add brand
              </Button>
            )}
          </div>
        ) : (
          <ul className="brand-grid" aria-label="Brands">
          {results.map((brand) => {
            return (
              <li className="brand-card" key={brand.slug}>
                <BrandCardLogo key={brand.logo?.src ?? 'empty'} brand={brand} />
                <div className="brand-card__row">
                  <div className="brand-card__text">
                    <h2 className="brand-card__name">{brand.name}</h2>
                    <p className="brand-card__count">{plural(brand.productCount, 'product')}</p>
                  </div>
                  <RowMenu
                    label={`Actions for ${brand.name}`}
                    items={[
                      { label: 'Edit', icon: 'edit', onSelect: () => open(brand.id) },
                      ...(isActive(brand)
                        ? [{ label: 'Archive', icon: 'archive', tone: 'warning', onSelect: () => setStatus(brand, false) }]
                        : [
                            { label: 'Reactivate', icon: 'check', tone: 'success', onSelect: () => setStatus(brand, true) },
                            { label: 'Delete', icon: 'trash', tone: 'danger', onSelect: () => {
                              setDeleteError('')
                              setDeleteRetryable(false)
                              setDeleting(brand)
                            } },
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
      </div>

      <FormDialog
        open={Boolean(editing)}
        onClose={() => {
          if (formPending === 'saving') return
          setFormPending('')
          setEditing(null)
        }}
        title={editingBrand ? 'Edit brand' : 'Add brand'}
        formId="brand-form"
        submitLabel="Save brand"
        firstField="brand-name"
        busy={Boolean(formPending)}
        busyLabel={formPending === 'uploading' ? 'Uploading…' : 'Saving…'}
        closeDisabled={formPending === 'saving'}
      >
        {editing && (
          <BrandForm
            brands={brands}
            brand={editingBrand}
            onPendingChange={setFormPending}
            onSaved={() => {
              setFormPending('')
              setEditing(null)
            }}
          />
        )}
      </FormDialog>

      <ArchiveBrandDialog
        brand={archiving}
        busy={archiveBusy}
        error={archiveError}
        onConfirm={confirmArchive}
        onClose={() => {
          setArchiving(null)
          setArchiveError('')
        }}
      />

      <DeleteDialog
        item={deleting}
        noun="brand"
        blockers={deleting?.productCount ? [brandBlocker(deleting.productCount)] : []}
        failure={deleteError}
        retryable={deleteRetryable}
        busy={deleteBusy}
        permanent
        onConfirm={remove}
        onClose={() => {
          setDeleting(null)
          setDeleteError('')
          setDeleteRetryable(false)
          setDeleteBusy(false)
        }}
      />
    </div>
  )
}

// Inventory ------------------------------------------------------------------------------

/** Adjust inventory's reasons, in its Reason list. */
const ADJUST_REASONS = [
  { value: 'received', label: 'New stock received' },
  { value: 'damaged', label: 'Damaged item' },
  { value: 'lost', label: 'Lost item' },
  { value: 'correction', label: 'Inventory correction' },
  { value: 'other', label: 'Other' },
]

/** What moved stock, as history names it: Adjust's reasons (the product editor's Stock field logs a correction), then older ones. */
const REASONS = {
  ...Object.fromEntries(ADJUST_REASONS.map(({ value, label }) => [value, label])),
  adjustment: 'Stock adjustment',
  manual: 'Manual correction',
  restock: 'Restock',
  'sale-correction': 'Sale correction',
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

/** "Luna Shoulder Bag / Rose", or the product's name when it has no options: what the Adjust title names. */
const variantName = (row) =>
  Object.keys(row.variant.options).length ? `${productName(row.product)} / ${row.options}` : productName(row.product)

/**
 * Adjust inventory (after Cosmic Beauty), in this one dialog: the variant's
 * On hand and Reserved, a signed quantity change, its reason (Admin's own
 * list, never the browser's) and an optional note. Apply adjustment changes
 * the one shared stock (never below zero: refused, not clamped), logs it in
 * the variant's history (the note only when written) and closes; the toast
 * confirms.
 */
function AdjustStockForm({ row, reserved, onDone }) {
  const [change, setChange] = useState('')
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState({})
  const parsed = /^[+-]?\d+$/.test(change.trim()) ? Number(change.trim()) : null
  const result = parsed === null ? null : row.stock + parsed
  useFocusOnOpen('adjust-change')

  function submit(event) {
    event.preventDefault()
    const found = {}
    if (parsed === null || parsed === 0) found.change = 'Enter a whole number other than zero, like +5 or -2.'
    else if (result < 0) found.change = `That would leave ${result}: stock cannot go below 0 (${row.stock} on hand).`
    if (!reason) found.reason = 'Choose a reason.'
    setErrors(found)
    const first = Object.keys(found)[0]
    if (first) {
      document.getElementById(`adjust-${first}`)?.focus()
      return
    }
    if (adjustStock(row.product.id, row.variant.id, parsed, reason, note.trim() || undefined)) onDone()
  }

  return (
    <form id="adjust-form" className="admin-fields" onSubmit={submit} noValidate>
      <dl className="admin-adjust__stock">
        <div>
          <dt>On hand</dt>
          <dd>{row.stock}</dd>
        </div>
        <div>
          <dt>Reserved</dt>
          <dd>{reserved}</dd>
        </div>
      </dl>
      <Input
        id="adjust-change"
        label="Signed quantity change"
        value={change}
        placeholder="e.g. +5 or -2"
        autoComplete="off"
        error={errors.change}
        helperText={
          result === null
            ? 'A positive number adds stock; a negative one deducts it.'
            : result < 0
              ? `Resulting stock: ${result}. Stock cannot go below 0.`
              : `Resulting stock: ${row.stock} → ${result}`
        }
        onChange={(event) => {
          setChange(event.target.value)
          setErrors({ ...errors, change: '' })
        }}
        required
      />
      <SelectMenu
        id="adjust-reason"
        label="Reason"
        value={reason}
        options={ADJUST_REASONS}
        placeholder="Choose a reason"
        error={errors.reason}
        onChange={(value) => {
          setReason(value)
          setErrors({ ...errors, reason: '' })
        }}
        required
      />
      <Textarea
        id="adjust-note"
        label={
          <>
            Note <span className="field__optional">(optional)</span>
          </>
        }
        value={note}
        maxLength={200}
        placeholder="e.g. Supplier delivery reference, or how it was damaged"
        helperText="Kept with this change in the variant’s stock history."
        onChange={(event) => setNote(event.target.value)}
      />
    </form>
  )
}

/**
 * "Low or out of stock" first: Overview's Inventory alerts open on it
 * (?status=alerts); its Restock needed opens Out of stock.
 */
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
  threshold: { title: () => 'Low-stock threshold', form: 'threshold-form', submit: 'Save threshold' },
  history: { title: () => 'Stock history' },
  adjust: { title: (row) => `Adjust inventory: ${variantName(row)}, SKU ${row.sku}`, form: 'adjust-form', submit: 'Apply adjustment' },
}

/**
 * One row per variant (SKU). Its three-dot menu holds Threshold, History and
 * Adjust, each in a focused modal. Search, category and status sit in the
 * address: Overview's alerts open ?status=alerts, an alert row ?q=<SKU>.
 */
export function InventoryPage() {
  const { products, categories, stockLog } = useCatalog()
  const orders = useOrders()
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
        className={`admin-modal${panel?.kind === 'adjust' ? ' admin-adjust-dialog' : ''}`}
        open={Boolean(panel)}
        onClose={close}
        title={row ? shown.title(row) : 'Inventory'}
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
        {row && panel.kind === 'adjust' && <AdjustStockForm key={row.id} row={row} reserved={reservedUnits(orders, row.id)} onDone={close} />}
      </Modal>
    </div>
  )
}
