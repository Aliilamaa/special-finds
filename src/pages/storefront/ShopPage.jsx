import { useEffect, useId, useRef, useState } from 'react'
import { useNavigationType, useSearchParams } from 'react-router-dom'
import Button from '../../components/common/Button.jsx'
import { EmptyState } from '../../components/common/Feedback.jsx'
import { Drawer } from '../../components/common/Overlays.jsx'
import ProductCard from '../../components/storefront/ProductCard.jsx'
import kdSignatureUrl from '../../assets/kd-signature.png'
import { STOREFRONT_COPY, useStorefrontCatalog } from '../../data/mock-store.js'
import {
  PRICE_SORTS,
  matchesSearch,
  productsInCategory,
  sortByPrice,
} from '../../utils/catalog.js'
import './shop.css'

/** Brands that actually have products in this set, in catalogue order. */
function brandsIn(products, allBrands) {
  return allBrands.filter((brand) =>
    products.some((product) => product.brandSlug === brand.slug),
  )
}

/* A native radio (visually hidden, still focusable and arrow-key navigable)
   inside a text row: the rail reads as navigation, not as a form. */
function Option({ name, checked, onChange, children }) {
  return (
    <label className="shop-option">
      <input type="radio" name={name} checked={checked} onChange={onChange} />
      <span>{children}</span>
    </label>
  )
}

function CategoryOptions({ nodes, name, value, onChange }) {
  return (
    <ul className="shop-options">
      {nodes.map((node) => (
        <li key={node.slug}>
          <Option
            name={name}
            checked={value === node.slug}
            onChange={() => onChange(node.slug)}
          >
            {node.name}
          </Option>
          {node.children?.length > 0 && (
            <CategoryOptions
              nodes={node.children}
              name={name}
              value={value}
              onChange={onChange}
            />
          )}
        </li>
      ))}
    </ul>
  )
}

/* Rendered in the desktop sidebar and in the mobile drawer. Both read and
   write the same URL state, so the two can never disagree; useId keeps each
   instance's radio groups separate. */
function FilterPanel({ categories, category, brand, brands, onCategory, onBrand }) {
  const id = useId()

  return (
    <div className="shop-filters">
      <fieldset className="shop-filter">
        <legend>Category</legend>
        <ul className="shop-options">
          <li>
            <Option
              name={`${id}-category`}
              checked={!category}
              onChange={() => onCategory('')}
            >
              All categories
            </Option>
          </li>
        </ul>
        <CategoryOptions
          nodes={categories}
          name={`${id}-category`}
          value={category}
          onChange={onCategory}
        />
      </fieldset>

      <fieldset className="shop-filter">
        <legend>Brand</legend>
        <ul className="shop-options">
          <li>
            <Option
              name={`${id}-brand`}
              checked={!brand}
              onChange={() => onBrand('')}
            >
              All brands
            </Option>
          </li>
          {brands.map((option) => (
            <li key={option.slug}>
              <Option
                name={`${id}-brand`}
                checked={brand === option.slug}
                onChange={() => onBrand(option.slug)}
              >
                {option.name}
              </Option>
            </li>
          ))}
        </ul>
      </fieldset>
    </div>
  )
}

function ShopPage() {
  const catalog = useStorefrontCatalog()
  const CATEGORY_INDEX = catalog.categoryIndex
  const { shopHeading } = STOREFRONT_COPY
  const [params, setParams] = useSearchParams()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const sidebarTitleId = useId()
  const navigationType = useNavigationType()
  const resultsRef = useRef(null)
  const resultsSectionRef = useRef(null)
  const pendingRevealRef = useRef(false)

  // The URL is the only source of truth; unknown values are ignored.
  const query = (params.get('q') ?? '').trim()
  const category = CATEGORY_INDEX.has(params.get('category'))
    ? params.get('category')
    : ''
  const sort = PRICE_SORTS.some((option) => option.value === params.get('sort'))
    ? params.get('sort')
    : ''

  // Brand options come from the selected category only, so no impossible
  // category + brand pair can be picked; a brand outside it is ignored.
  const inCategory = productsInCategory(catalog.products, CATEGORY_INDEX, category)
  const brands = brandsIn(inCategory, catalog.brands)
  const brand = brands.some((option) => option.slug === params.get('brand'))
    ? params.get('brand')
    : ''

  const results = sortByPrice(
    inCategory.filter(
      (product) =>
        (!brand || product.brandSlug === brand) &&
        matchesSearch(product, CATEGORY_INDEX, query),
    ),
    sort,
  )
  const filterCount = [category, brand].filter(Boolean).length

  // When the product set changes (category, brand, search, Clear filters),
  // bring the results toolbar into view if it has scrolled out of sight above
  // the sticky header; otherwise stay put. Sort is not part of the key, so it
  // never moves the page. Back/Forward (POP) keeps the browser's restoration.
  // While the Filters drawer is open the reveal waits for it to finish
  // closing, so nothing scrolls behind or during the close animation.
  /** Scrolls to the results toolbar if it is hidden above; true if it moved. */
  function revealResults() {
    const anchor = resultsRef.current
    if (!anchor) return false
    // scroll-margin-top (shop.css) is the sticky header's height plus a gap.
    const margin = parseFloat(getComputedStyle(anchor).scrollMarginTop) || 0
    if (anchor.getBoundingClientRect().top >= margin - 1) return false
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    anchor.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' })
    return true
  }

  // A smaller result set shortens the page, and the browser would clamp the
  // scroll position behind the open drawer (a visible jump under the
  // backdrop). The results keep their height while the drawer is open and
  // release it only after the reveal scroll has arrived.
  function openFilters() {
    const section = resultsSectionRef.current
    if (section) section.style.minHeight = `${section.offsetHeight}px`
    setFiltersOpen(true)
  }

  const productSetKey = `${category}|${brand}|${query}`
  const lastProductSetKeyRef = useRef(productSetKey)

  useEffect(() => {
    if (lastProductSetKeyRef.current === productSetKey) return
    lastProductSetKeyRef.current = productSetKey
    if (navigationType === 'POP') return
    if (filtersOpen) pendingRevealRef.current = true
    else revealResults()
  }, [productSetKey]) // eslint-disable-line react-hooks/exhaustive-deps

  function handleFiltersClosed() {
    const release = () => {
      if (resultsSectionRef.current) resultsSectionRef.current.style.minHeight = ''
    }
    const pending = pendingRevealRef.current
    pendingRevealRef.current = false
    if (pending && revealResults() && 'onscrollend' in window) {
      window.addEventListener('scrollend', release, { once: true })
    } else {
      release()
    }
  }
  const hasFilters = filterCount > 0 || Boolean(query)
  const countLabel = `${results.length} ${results.length === 1 ? 'product' : 'products'}`
  // Names the applied selection where the results are, so a shopper arriving
  // from a Home category or brand link sees what they are looking at.
  const categoryName = CATEGORY_INDEX.get(category)?.name
  const brandName = brands.find((option) => option.slug === brand)?.name
  const scopeLabel = `${categoryName ? ` in ${categoryName}` : ''}${brandName ? ` from ${brandName}` : ''}`

  // replace: filter tweaks are refinements, not pages; Back leaves the shop.
  function update(changes) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        for (const [key, value] of Object.entries(changes)) {
          if (value) next.set(key, value)
          else next.delete(key)
        }
        return next
      },
      { replace: true },
    )
  }

  function selectCategory(slug) {
    const stillAvailable = brandsIn(
      productsInCategory(catalog.products, CATEGORY_INDEX, slug),
      catalog.brands,
    ).some((option) => option.slug === brand)
    update({ category: slug, brand: stillAvailable ? brand : '' })
  }

  function clearFilters() {
    update({ q: '', category: '', brand: '' })
  }

  const filterPanel = (
    <FilterPanel
      categories={catalog.categories}
      category={category}
      brand={brand}
      brands={brands}
      onCategory={selectCategory}
      onBrand={(slug) => update({ brand: slug })}
    />
  )

  return (
    <div className="shop">
      {/* Signature line: script text plus KD's own signature, extracted from
          the dark logo artwork (kd-signature.png), centred on the page with no
          container. The alt makes it read "All handpicked by KD". The h1 stays
          for structure; search lives in the site header and drives ?q= here. */}
      <header className="shop-masthead">
        <h1 className="visually-hidden">Shop</h1>
        <p className="shop-signature">
          {shopHeading}{' '}
          <img
            className="shop-signature__kd"
            src={kdSignatureUrl}
            alt="KD"
            width="155"
            height="119"
          />
        </p>
      </header>

      <div className="shop-layout">
        <aside className="shop-sidebar" aria-labelledby={sidebarTitleId}>
          <div className="shop-sidebar__head">
            <h2 id={sidebarTitleId}>Filters</h2>
            {hasFilters && (
              <Button variant="secondary" className="shop-clear" onClick={clearFilters}>
                Clear filters
              </Button>
            )}
          </div>
          {filterPanel}
        </aside>

        <section
          className="shop-results"
          aria-labelledby="shop-results-title"
          ref={resultsSectionRef}
        >
          <h2 className="visually-hidden" id="shop-results-title">
            Products
          </h2>

          <div className="shop-toolbar" id="shop-results" ref={resultsRef}>
            <p className="shop-count" aria-live="polite">
              {countLabel}
              {scopeLabel}
              {query && (
                <>
                  {' '}for “<span className="shop-count__query">{query}</span>”
                </>
              )}
            </p>
            <div className="shop-toolbar__controls">
              <Button
                variant="secondary"
                className="shop-filters-button"
                onClick={openFilters}
              >
                Filters{filterCount > 0 && ` (${filterCount})`}
              </Button>
              <label className="shop-sort">
                <span>Sort</span>
                <select
                  className="field__control field__select"
                  value={sort}
                  onChange={(event) => update({ sort: event.target.value })}
                >
                  <option value="">Default</option>
                  {PRICE_SORTS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {results.length > 0 ? (
            <ul className="shop-grid">
              {results.map((product) => (
                <li key={product.id}>
                  <ProductCard product={product} />
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState
              title="No products found"
              description={
                query
                  ? `Nothing matches “${query}” with the current filters.`
                  : 'Nothing matches the current filters.'
              }
              action={
                <Button variant="secondary" onClick={clearFilters}>
                  Clear filters
                </Button>
              }
            />
          )}
        </section>
      </div>

      {/* Choices apply at once and the drawer stays open for more; closing it
          (X, Escape, backdrop) brings the results into view if they changed. */}
      <Drawer
        className="sf-drawer"
        side="left"
        closeOnBackdrop
        onAfterClose={handleFiltersClosed}
        open={filtersOpen}
        onClose={() => setFiltersOpen(false)}
        title="Filters"
        actions={
          <Button
            variant="secondary"
            onClick={clearFilters}
            disabled={!hasFilters}
          >
            Clear filters
          </Button>
        }
      >
        {/* The modal drawer makes the page's live count inert, so the drawer
            carries its own announcement of the result count. */}
        <p className="visually-hidden" aria-live="polite">
          {countLabel}
          {scopeLabel}
        </p>
        {filterPanel}
      </Drawer>
    </div>
  )
}

export default ShopPage
