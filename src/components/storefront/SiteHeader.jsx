import { useEffect, useId, useRef, useState } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { Drawer } from '../common/Overlays.jsx'
import CategoryTree, { ChevronIcon } from './CategoryTree.jsx'
import { CartContents, CartFooter, CartTitle } from './CartPanel.jsx'
import { useCart } from '../../cart/cart.js'
import { usePublicStorefront } from '../../api/store-content.js'
import { STOREFRONT_COPY, useStorefrontCatalog } from '../../data/mock-store.js'
import { INSTAGRAM_URL, PRIMARY_LINKS } from '../../data/navigation.js'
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
  const applied =
    location.pathname === '/shop'
      ? (new URLSearchParams(location.search).get('q') ?? '')
      : ''

  function handleSubmit(event) {
    event.preventDefault()
    const query = new FormData(event.currentTarget).get('q').trim()
    navigate(query ? `/shop?${new URLSearchParams({ q: query })}` : '/shop')
  }

  return (
    <form
      className="sf-search"
      role="search"
      key={applied}
      onSubmit={handleSubmit}
    >
      <label className="visually-hidden" htmlFor={inputId}>
        Search products
      </label>
      <input
        id={inputId}
        type="search"
        name="q"
        defaultValue={applied}
        placeholder="Search products"
        maxLength={100}
        enterKeyHint="search"
        autoComplete="off"
      />
      <button className="sf-search__button" type="submit" aria-label="Search">
        <SearchIcon />
      </button>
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

          <button
            className="sf-icon-button sf-menu-button"
            type="button"
            aria-label="Open menu"
            onClick={() => setMenuOpen(true)}
          >
            <MenuIcon />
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
