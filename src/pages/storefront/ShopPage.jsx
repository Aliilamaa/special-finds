import { useEffect, useId, useRef, useState } from 'react'
import { useNavigationType, useSearchParams } from 'react-router-dom'
import { useStorefrontProducts } from '../../api/products.js'
import Button from '../../components/common/Button.jsx'
import { EmptyState, RetryNotice } from '../../components/common/Feedback.jsx'
import { Drawer } from '../../components/common/Overlays.jsx'
import ProductCard, { ProductCardSkeleton } from '../../components/storefront/ProductCard.jsx'
import kdSignatureUrl from '../../assets/kd-signature.png'
import { STOREFRONT_COPY, useStorefrontCatalog } from '../../data/mock-store.js'
import { PRICE_SORTS } from '../../utils/catalog.js'
import { useScrollReveal } from '../../hooks/useScrollReveal.js'
import './shop.css'

// The products API takes searches of up to 100 characters.
const SEARCH_LIMIT = 100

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
function FilterPanel({ categories, category, brand, brands, brandsLoading, onCategory, onBrand }) {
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

      {/* While a new category's brands load, the last list stays in place
          (no flicker) but disabled, so a brand it may not carry cannot be picked. */}
      <fieldset className="shop-filter" disabled={brandsLoading} aria-busy={brandsLoading || undefined}>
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
  const resultsTitleRef = useRef(null)
  const pendingRevealRef = useRef(false)
  // Large catalogues can exceed the viewport, so any intersection should reveal them.
  const revealRef = useScrollReveal(true, { threshold: 0 })

  // The URL is the only source of truth; unknown values are ignored. A search
  // longer than the API takes is cut to that length, and shown as cut.
  const query = (params.get('q') ?? '').slice(0, SEARCH_LIMIT).trim()
  const category = CATEGORY_INDEX.has(params.get('category'))
    ? params.get('category')
    : ''
  const sort = PRICE_SORTS.some((option) => option.value === params.get('sort'))
    ? params.get('sort')
    : ''
  const requestedBrand = params.get('brand') ?? ''

  // Products come from the API, which filters (a category includes its
  // subcategories), searches and sorts them. The category's own products
  // (its scope) give the Brand options, so no impossible category + brand
  // pair can be picked; a brand outside them is ignored. With no brand,
  // search or sort, the scope is the result. Each request cancels the one
  // before it, so a slow older response never replaces a newer one.
  const scope = useStorefrontProducts(catalog.ready ? { category } : null)
  const brandsIn = (list) =>
    catalog.brands.filter((option) => list?.products.some((product) => product.brand?.slug === option.slug))
  const brands = brandsIn(scope.status === 'ready' ? scope.data : null)
  // While the next scope loads, the previous list holds the layout (disabled).
  const brandsLoading = scope.status !== 'ready'
  const shownBrands = brandsLoading ? brandsIn(scope.previous) : brands
  const waitingOnScope = Boolean(requestedBrand) && scope.status !== 'ready'
  const brand = waitingOnScope || brands.some((option) => option.slug === requestedBrand) ? requestedBrand : ''
  const narrowed = Boolean(brand || query || sort)
  const filtered = useStorefrontProducts(
    catalog.ready && narrowed && !waitingOnScope
      ? { category, brand, sort, search: query }
      : null,
  )
  const results = narrowed && !waitingOnScope ? filtered : scope
  const products = results.status === 'ready' ? results.data.products : []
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
  const countLabel = `${products.length} ${products.length === 1 ? 'product' : 'products'}`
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

  // A brand the new category does not carry leaves the URL once its products are known.
  useEffect(() => {
    if (requestedBrand && !brand) update({ brand: '' })
  }, [requestedBrand, brand]) // eslint-disable-line react-hooks/exhaustive-deps

  function selectCategory(slug) {
    update({ category: slug })
  }

  function clearFilters() {
    update({ q: '', category: '', brand: '' })
  }

  const filterPanel = (
    <FilterPanel
      categories={catalog.categories}
      category={category}
      brand={brand}
      brands={shownBrands}
      brandsLoading={brandsLoading}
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
          className="shop-results sf-reveal"
          aria-labelledby="shop-results-title"
          ref={(node) => { resultsSectionRef.current = node; revealRef.current = node }}
        >
          {/* Focus lands here after Try again, so it never drops to the page. */}
          <h2 className="visually-hidden" id="shop-results-title" tabIndex={-1} ref={resultsTitleRef}>
            Products
          </h2>

          <div className="shop-toolbar" id="shop-results" ref={resultsRef}>
            <p className="shop-count" aria-live="polite">
              {results.status === 'loading' && 'Loading products…'}
              {results.status === 'ready' && (
                <>
                  {countLabel}
                  {scopeLabel}
                  {query && (
                    <>
                      {' '}for “<span className="shop-count__query">{query}</span>”
                    </>
                  )}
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

          {/* Loading, a failed request and no results each look different:
              card-shaped placeholders (never the previous results), a compact
              retry notice, and the dashed "No products found". Never
              stand-in products. */}
          {results.status === 'loading' ? (
            <ul className="shop-grid" aria-hidden="true">
              {[1, 2, 3, 4, 5, 6].map((key) => (
                <li key={key}>
                  <ProductCardSkeleton />
                </li>
              ))}
            </ul>
          ) : results.status === 'error' ? (
            <RetryNotice
              title="Product catalogue couldn’t be loaded"
              onRetry={() => {
                results.retry()
                resultsTitleRef.current?.focus()
              }}
            />
          ) : products.length > 0 ? (
            <ul className="shop-grid">
              {products.map((product) => (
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
          {results.status === 'ready' && `${countLabel}${scopeLabel}`}
        </p>
        {filterPanel}
      </Drawer>
    </div>
  )
}

export default ShopPage
