import { useEffect, useId, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { Drawer } from '../common/Overlays.jsx'
import CategoryTree, { ChevronIcon } from './CategoryTree.jsx'
import { CartContents, CartFooter, CartTitle } from './CartPanel.jsx'
import { useCart } from '../../cart/cart.js'
import { usePublicStorefront } from '../../api/store-content.js'
import { STOREFRONT_COPY, useStorefrontCatalog } from '../../data/mock-store.js'
import { INSTAGRAM_URL, PRIMARY_LINKS } from '../../data/navigation.js'
import { getStorefrontProducts } from '../../api/products.js'
import { formatPrice } from '../../utils/money.js'
import SafeImage from './SafeImage.jsx'
import logoUrl from '../../assets/special-finds-logo.png'
import './storefront-shell.css'

function CartIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 5h2l2 11h10l2-8H7M10 20a1 1 0 100-2 1 1 0 000 2zm8 0a1 1 0 100-2 1 1 0 000 2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path
        d="M16 16l4.5 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

/* Explicit, global search from every storefront page: always a fresh catalogue
   search (/shop?q=…, or /shop when empty), never combined with the current
   category, brand or sort. Keyed on the applied query so the box shows the
   q that is loaded. */
function HeaderSearch() {
  const navigate = useNavigate()
  const location = useLocation()
  const inputId = useId()
  const resultsId = useId()
  const applied = location.pathname === '/shop' ? (new URLSearchParams(location.search).get('q') ?? '') : ''
  const formRef = useRef(null)
  const inputRef = useRef(null)
  const [query, setQuery] = useState(applied)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState({ query: '', status: 'idle', products: [] })
  const [active, setActive] = useState(-1)
  const visibleState = state.query === query.trim() ? state : { status: query.trim().length >= 2 ? 'loading' : 'idle', products: [] }
  useEffect(() => {
    const search = query.trim()
    if (!open || search.length < 2) return undefined
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setState({ query: search, status: 'loading', products: [] })
      getStorefrontProducts({ search, limit: 6 }, { signal: controller.signal }).then(
        ({ products }) => setState({ query: search, status: 'ready', products }),
        (error) => { if (!controller.signal.aborted) setState({ query: search, status: 'error', products: [], error }) },
      )
    }, 220)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [open, query])

  useEffect(() => {
    function closeOutside(event) {
      if (!formRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    return () => document.removeEventListener('pointerdown', closeOutside)
  }, [])

  function goToProduct(product) {
    setOpen(false)
    navigate(`/product/${product.slug}`)
  }

  function handleSubmit(event) {
    event.preventDefault()
    const product = visibleState.products[active]
    if (product) return goToProduct(product)
    const search = query.trim()
    setOpen(false)
    navigate(search ? `/shop?${new URLSearchParams({ q: search })}` : '/shop')
  }

  return (
    <form
      className="sf-search"
      ref={formRef}
      role="search"
      key={applied}
      onSubmit={handleSubmit}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false) }
      }}
    >
      <label className="visually-hidden" htmlFor={inputId}>
        Search products
      </label>
      <input
        id={inputId}
        ref={inputRef}
        type="search"
        name="q"
        value={query}
        placeholder="Search products"
        maxLength={100}
        enterKeyHint="search"
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={resultsId}
        aria-activedescendant={active >= 0 ? `${resultsId}-option-${active}` : undefined}
        onFocus={() => { if (query.trim().length >= 2) setOpen(true) }}
        onChange={(event) => { setQuery(event.target.value); setActive(-1); setOpen(true) }}
        onKeyDown={(event) => {
          if (!open || !visibleState.products.length) return
          if (event.key === 'ArrowDown') { event.preventDefault(); setActive((index) => (index + 1) % visibleState.products.length) }
          if (event.key === 'ArrowUp') { event.preventDefault(); setActive((index) => (index <= 0 ? visibleState.products.length - 1 : index - 1)) }
        }}
      />
      <button className="sf-search__button" type="button" aria-label="Open product search" aria-expanded={open} aria-controls={resultsId} onClick={() => { setOpen(true); inputRef.current?.focus() }}>
        <SearchIcon />
      </button>
      <div className="sf-search__results" id={resultsId} hidden={!open}>
        {query.trim().length < 2 ? <p className="sf-search__message">Type at least two characters to search.</p> : null}
        {visibleState.status === 'loading' && <p className="sf-search__message" role="status">Searching products…</p>}
        {visibleState.status === 'error' && <p className="sf-search__message" role="status">Search is unavailable. Try again or view all results.</p>}
        {visibleState.status === 'ready' && visibleState.products.length === 0 && <p className="sf-search__message" role="status">No matching products.</p>}
        {visibleState.products.length > 0 && <ul className="sf-search__list" role="listbox" aria-label="Matching products">
          {visibleState.products.map((product, index) => <li key={product.id}>
            <Link id={`${resultsId}-option-${index}`} className="sf-search__result" role="option" aria-selected={index === active} tabIndex={-1} to={`/product/${product.slug}`} onMouseEnter={() => setActive(index)} onClick={(event) => { event.preventDefault(); goToProduct(product) }}>
              <span className="sf-search__thumb">{product.primaryImage && <SafeImage src={product.primaryImage.url} alt="" loading="lazy" />}</span>
              <span className="sf-search__name">{product.name}</span>
              <span className="sf-search__price">{product.price.from ? 'From ' : ''}{formatPrice(product.price.currentCents)}</span>
            </Link>
          </li>)}
        </ul>}
        {query.trim().length >= 2 && <button className="sf-search__all" type="button" onClick={() => { const search = query.trim(); setOpen(false); navigate(search ? `/shop?${new URLSearchParams({ q: search })}` : '/shop') }}>View all results</button>}
      </div>
    </form>
  )
}

function MenuIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M4 7h16M4 12h16M4 17h16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

function navLinkClass(base) {
  return ({ isActive }) => (isActive ? `${base} is-active` : base)
}

function InstagramIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <rect
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <circle cx="12" cy="12" r="3.75" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="17" cy="7" r="1" fill="currentColor" />
    </svg>
  )
}

/* Visible label first so the accessible name starts with what sighted users
   read ("DM Us Now on Instagram, opens in a new tab"). */
function InstagramLink({ className }) {
  const { instagramUrl } = usePublicStorefront().data?.settings ?? {}
  const { dmLabel } = STOREFRONT_COPY
  return (
    <a
      className={className}
      href={instagramUrl || INSTAGRAM_URL}
      target="_blank"
      rel="noopener noreferrer"
    >
      <span className="sf-dm">
        <InstagramIcon />
        {dmLabel}
      </span>
      <span className="visually-hidden"> on Instagram (opens in a new tab)</span>
    </a>
  )
}

function MobileNav() {
  const { categories } = useStorefrontCatalog()
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const panelId = useId()

  return (
    <nav aria-label="Mobile">
      <ul className="sf-mobile-nav__list">
        {PRIMARY_LINKS.map((link) =>
          link.categories ? (
            <li key={link.label}>
              <button
                className="sf-mobile-nav__trigger"
                type="button"
                aria-expanded={categoriesOpen}
                aria-controls={panelId}
                onClick={() => setCategoriesOpen((value) => !value)}
              >
                {link.label}
                <ChevronIcon />
              </button>
              <div
                className="sf-mobile-nav__panel"
                id={panelId}
                hidden={!categoriesOpen}
              >
                <CategoryTree categories={categories} />
              </div>
            </li>
          ) : (
            <li key={link.label}>
              <NavLink
                className={navLinkClass('sf-mobile-nav__link')}
                to={link.to}
                end={link.end}
              >
                {link.label}
              </NavLink>
            </li>
          ),
        )}
        <li>
          <InstagramLink className="sf-mobile-nav__link" />
        </li>
      </ul>
    </nav>
  )
}

function SiteHeader() {
  const { categories } = useStorefrontCatalog()
  const cart = useCart()
  const [menuOpen, setMenuOpen] = useState(false)
  const [categoriesOpen, setCategoriesOpen] = useState(false)
  const categoriesRef = useRef(null)
  const categoriesTriggerRef = useRef(null)
  const categoriesId = useId()
  const location = useLocation()

  // Navigating away should never leave an overlay or dropdown open behind it.
  // Adjusted during render (React's documented pattern) rather than in an
  // effect, so no extra painted frame shows the stale open state.
  const [lastLocationKey, setLastLocationKey] = useState(location.key)

  if (location.key !== lastLocationKey) {
    setLastLocationKey(location.key)
    setMenuOpen(false)
    setCategoriesOpen(false)
  }

  useEffect(() => {
    if (!categoriesOpen) return undefined

    function handlePointerDown(event) {
      if (!categoriesRef.current?.contains(event.target)) {
        setCategoriesOpen(false)
      }
    }

    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [categoriesOpen])

  function closeCategories() {
    setCategoriesOpen(false)
    categoriesTriggerRef.current?.focus()
  }

  return (
    <header className="sf-header">
      <div className="container sf-header__bar">
        <button
          className="sf-icon-button sf-menu-button"
          type="button"
          aria-label="Open menu"
          onClick={() => setMenuOpen(true)}
        >
          <MenuIcon />
        </button>

        {/* The alt text is the link's accessible name; no aria-label here, or
            it would be announced twice. */}
        <Link className="sf-brand" to="/">
          <img
            className="sf-brand__logo"
            src={logoUrl}
            alt="Special Finds home"
            width="1200"
            height="286"
          />
        </Link>

        {/* Search row: search takes the free space; Shop Now (phones only)
            sits to its right. */}
        <div className="sf-search-row">
          <HeaderSearch />
          <Link className="button button--primary sf-shop-now" to="/shop">
            Shop Now
          </Link>
        </div>

        <div className="sf-actions">
          <button
            className="sf-icon-button"
            type="button"
            aria-label={`Cart, ${cart.count === 1 ? '1 item' : `${cart.count} items`}`}
            onClick={cart.open}
          >
            <CartIcon />
            {cart.count > 0 && (
              <span className="sf-cart__count" aria-hidden="true">
                {cart.count}
              </span>
            )}
          </button>

        </div>
      </div>

      {/* Second row on wider screens; below 48rem the menu drawer holds it. */}
      <div className="sf-header__nav">
        <div className="container">
            <nav className="sf-nav" aria-label="Primary">
              <ul className="sf-nav__list">
                {PRIMARY_LINKS.map((link) =>
                  link.categories ? (
                    <li
                      className="sf-nav__item"
                      key={link.label}
                      ref={categoriesRef}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape' && categoriesOpen) {
                          closeCategories()
                        }
                      }}
                    >
                      <button
                        className="sf-nav__trigger"
                        type="button"
                        ref={categoriesTriggerRef}
                        aria-expanded={categoriesOpen}
                        aria-controls={categoriesId}
                        onClick={() => setCategoriesOpen((value) => !value)}
                      >
                        {link.label}
                        <ChevronIcon />
                      </button>
                      <div
                        className="sf-nav__panel"
                        id={categoriesId}
                        hidden={!categoriesOpen}
                      >
                        <CategoryTree categories={categories} />
                      </div>
                    </li>
                  ) : (
                    <li className="sf-nav__item" key={link.label}>
                      <NavLink
                        className={navLinkClass('sf-nav__link')}
                        to={link.to}
                        end={link.end}
                      >
                        {link.label}
                      </NavLink>
                    </li>
                  ),
                )}
                <li className="sf-nav__item">
                  <InstagramLink className="sf-nav__link" />
                </li>
              </ul>
            </nav>
        </div>
      </div>

      <Drawer
        className="sf-drawer"
        side="left"
        closeOnBackdrop
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        title="Menu"
      >
        <MobileNav />
      </Drawer>

      {/* Open state lives in the cart, so Add to Cart on any page opens it
          and navigating (e.g. to a line's product) closes it. */}
      <Drawer
        className="sf-drawer sf-drawer--cart"
        closeOnBackdrop
        open={cart.isOpen}
        onClose={cart.close}
        title={<CartTitle />}
        actions={cart.items.length > 0 ? <CartFooter /> : null}
      >
        <CartContents />
      </Drawer>
    </header>
  )
}

export default SiteHeader
