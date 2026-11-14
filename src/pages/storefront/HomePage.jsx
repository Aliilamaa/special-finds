import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { loadPublicProducts, usePublicProducts } from '../../api/products.js'
import { usePublicStorefront } from '../../api/store-content.js'
import { RetryNotice, Skeleton } from '../../components/common/Feedback.jsx'
import ProductCard, { ProductCardSkeleton } from '../../components/storefront/ProductCard.jsx'
import SignatureHeading from '../../components/storefront/SignatureHeading.jsx'
import { STOREFRONT_COPY, useStorefrontCatalog } from '../../data/mock-store.js'
import { kdRecommendations } from '../../utils/catalog.js'
import './home.css'

function ArrowIcon({ flip }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={flip ? { transform: 'scaleX(-1)' } : undefined}
    >
      <path
        d="M9 5l7 7-7 7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/* One horizontal rail (native scrolling, so touch swipe and momentum are the
   browser's own): tracks whether either end is reached and pages by exactly
   one visible width, so four cards move as four cards. */
function useRail(trackRef, items) {
  const [edges, setEdges] = useState({ start: true, end: true })

  useEffect(() => {
    const track = trackRef.current

    function measure() {
      const max = track.scrollWidth - track.clientWidth
      setEdges({ start: track.scrollLeft <= 1, end: track.scrollLeft >= max - 1 })
    }

    // Observe the track and its items, so a resize or a changed item set
    // (admin data later) re-measures without waiting for a scroll.
    const observer = new ResizeObserver(measure)
    observer.observe(track)
    for (const item of track.children) observer.observe(item)
    track.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      track.removeEventListener('scroll', measure)
    }
  }, [trackRef, items])

  function page(direction) {
    const track = trackRef.current
    const style = getComputedStyle(track)
    const gap = parseFloat(style.columnGap) || 0
    // A padded track (room for the card hover surface) shows one view of
    // its content box, not of its whole clientWidth.
    const view =
      track.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    track.scrollBy({
      left: direction * (view + gap),
      behavior: reduce ? 'auto' : 'smooth',
    })
  }

  return { edges, page, scrollable: !(edges.start && edges.end) }
}

/* Rendered only when the rail can scroll. aria-disabled, not disabled: a
   button that disables itself under the keyboard would drop focus to <body>
   at the end of the track. */
function RailArrows({ rail, label, className }) {
  if (!rail.scrollable) return null

  return (
    <div className={`home-rail__arrows ${className}`}>
      <button
        className="home-rail__arrow"
        type="button"
        aria-label={`Previous ${label}`}
        aria-disabled={rail.edges.start}
        onClick={() => !rail.edges.start && rail.page(-1)}
      >
        <ArrowIcon flip />
      </button>
      <button
        className="home-rail__arrow"
        type="button"
        aria-label={`Next ${label}`}
        aria-disabled={rail.edges.end}
        onClick={() => !rail.edges.end && rail.page(1)}
      >
        <ArrowIcon />
      </button>
    </div>
  )
}

/* A product carousel (Best Sellers, KD Recommendation): 4 visible on
   desktop, 3 on tablet, about 1.4 on phones so the next card peeks in. The
   track is focusable, so keyboard users can scroll it with the arrow keys as
   well as the buttons. `label` names the arrows ("Next best sellers");
   `heading` replaces the default title (it must carry `titleId`). */
function ProductRail({
  titleId,
  title,
  label,
  products,
  action,
  heading = <SignatureHeading id={titleId}>{title}</SignatureHeading>,
}) {
  const trackRef = useRef(null)
  const revealRef = useHomeReveal()
  const rail = useRail(trackRef, products)

  return (
    <section ref={revealRef} className="home-reveal" aria-labelledby={titleId}>
      <div className="home-section__header">
        {heading}
        <div className="home-section__actions">
          {action}
          <RailArrows rail={rail} label={label} className="home-rail__arrows--tablet" />
        </div>
      </div>
      <ul
        className="home-products"
        ref={trackRef}
        tabIndex={rail.scrollable ? 0 : undefined}
        aria-label={`${title}, scrollable`}
      >
        {products.map((product) => (
          <li key={product.id}>
            <ProductCard product={product} />
          </li>
        ))}
      </ul>
    </section>
  )
}

/* Top-level categories as compact image cards in one horizontal track:
   swipe on touch, arrows on desktop once there is somewhere to scroll. */
function CategoryCards({ categories, title }) {
  const trackRef = useRef(null)
  const rail = useRail(trackRef, categories)

  return (
    <>
      <div className="home-section__header">
        <SignatureHeading id="home-categories-title">{title}</SignatureHeading>
        <RailArrows rail={rail} label="categories" />
      </div>
      <ul className="home-cats" ref={trackRef}>
        {categories.map((category) => (
          <li key={category.slug}>
            <Link className="home-cat tile-surface" to={`/shop?category=${category.slug}`}>
              <span className="home-cat__media">
                {category.image && (
                  // The name below is the link text; the photo is decorative.
                  <img
                    key={category.image.src}
                    src={category.image.src}
                    alt=""
                    loading="lazy"
                    onError={(event) => { event.currentTarget.hidden = true }}
                  />
                )}
              </span>
              <span className="home-cat__name">{category.name}</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  )
}

function useHomeReveal(enabled = true) {
  const ref = useRef(null)
  useEffect(() => {
    const element = ref.current
    if (!enabled || !element || window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return undefined
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        element.classList.remove('is-pending')
        element.classList.add('is-revealed')
        observer.unobserve(element)
      } else element.classList.add('is-pending')
    }, { threshold: 0.08, rootMargin: '0px 0px -48px 0px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [enabled])
  return ref
}

function StorefrontBrandLogo({ brand }) {
  const [failed, setFailed] = useState(false)
  return brand.logo && !failed ? (
    <img src={brand.logo.src} alt={brand.logo.alt ?? brand.name} onError={() => setFailed(true)} />
  ) : (
    <span className="home-brand__placeholder">{brand.name}</span>
  )
}

function HeroCarousel({ pictures }) {
  const [active, setActive] = useState(0)
  const [paused, setPaused] = useState(false)
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => setReduced(query.matches)
    query.addEventListener('change', change)
    return () => query.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    if (pictures.length < 2 || paused || reduced) return undefined
    const timer = window.setInterval(() => setActive((index) => (index + 1) % pictures.length), 5000)
    return () => window.clearInterval(timer)
  }, [pictures.length, paused, reduced])
  if (!pictures.length) return null
  const picture = pictures[active % pictures.length]
  return <section className="home-hero" aria-label="Homepage pictures" aria-roledescription="carousel" onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPaused(false) }}>
    <div className="home-hero__slides" aria-live="off">
      <div className="home-hero__slide" key={picture.url}>
        <img className="home-hero__product" src={picture.url} alt={picture.alt} fetchPriority={active === 0 ? 'high' : undefined} loading={active === 0 ? 'eager' : 'lazy'} />
      </div>
    </div>
    {pictures.length > 1 && <>
      <div className="home-hero__indicators" role="group" aria-label="Choose homepage picture">
        {pictures.map((picture, index) => <button type="button" key={picture.url} className={index === active ? 'is-active' : ''} aria-label={`Show picture ${index + 1} of ${pictures.length}`} aria-current={index === active ? 'true' : undefined} onClick={() => setActive(index)} />)}
      </div>
    </>}
  </section>
}

function HomePage() {
  const { categories, brands } = useStorefrontCatalog()
  const productList = usePublicProducts()
  const storefront = usePublicStorefront()
  // The public list only (an empty catalogue shows no rails, never stand-ins).
  const products = productList.data?.products ?? []
  const copy = STOREFRONT_COPY
  // Every public best seller, sold out ones too, in catalogue order; the carousel shows four at a time.
  const bestSellers = products.filter((product) => product.isBestSeller)
  const kdPicks = kdRecommendations(products)
  // The brands Shop can filter by: those its products carry (Shop drops any other ?brand=). Until the
  // list arrives none show; if it fails, every brand does, so the links still lead somewhere.
  const shownBrands = productList.data
    ? brands.filter((brand) => products.some((product) => product.brand?.slug === brand.slug))
    : productList.status === 'error' ? brands : []
  const categoriesRef = useHomeReveal()
  const brandsRef = useHomeReveal(shownBrands.length > 0)

  return (
    <div className="home">
      {/* No hero: the page opens on the catalogue. The h1 names the page for
          assistive tech without adding visible copy. */}
      <h1 className="visually-hidden">Special Finds</h1>
      <HeroCarousel pictures={storefront.data?.content.homepagePictures ?? []} />

      <div className="home__content">
      {/* Until the first list arrives: one rail-shaped placeholder where the
          rails go, so they do not push the page down when they appear.
          Categories and brands below stay usable meanwhile. */}
      {!productList.data && productList.status !== 'error' && (
        <section aria-busy="true">
          <p className="visually-hidden" role="status">Loading products…</p>
          <div className="home-section__header" aria-hidden="true">
            <Skeleton className="home-skeleton-title" />
          </div>
          <ul className="home-products" aria-hidden="true">
            {[1, 2, 3, 4].map((key) => (
              <li key={key}>
                <ProductCardSkeleton />
              </li>
            ))}
          </ul>
        </section>
      )}

      {productList.status === 'error' && !productList.data && (
        <RetryNotice
          title="Product catalogue couldn’t be loaded"
          onRetry={() => loadPublicProducts({ force: true }).catch(() => {})}
        />
      )}

      {bestSellers.length > 0 && (
        <ProductRail
          titleId="home-best-title"
          title={copy.bestSellersTitle}
          label="best sellers"
          products={bestSellers}
          action={
            <Link className="button button--secondary home-view-all" to="/shop">
              {copy.viewAllLabel}
            </Link>
          }
        />
      )}

      {/* Every in-stock product with KD Recommendation on (Admin product details), in kd's order. */}
      {kdPicks.length > 0 && (
        <ProductRail
          titleId="home-kd-title"
          title={`KD ${copy.kdTitle}`}
          label="KD recommendations"
          products={kdPicks}
          heading={
            <SignatureHeading kd id="home-kd-title">
              {copy.kdTitle}
            </SignatureHeading>
          }
        />
      )}

      <section ref={categoriesRef} className="home-reveal" aria-labelledby="home-categories-title">
        <CategoryCards categories={categories} title={copy.categoriesTitle} />
      </section>

      {/* Cosmic Beauty's Brands row: a centred serif label over an open, logo-only grid. */}
      {shownBrands.length > 0 && (
        <section ref={brandsRef} className="home-brands-section home-reveal" aria-labelledby="home-brands-title">
          <h2 className="home-brands__title" id="home-brands-title">
            {copy.brandsTitle}
          </h2>
          {/* One to four logos: a centred row, so empty grid cells never read as missing content. */}
          <ul className={`home-brands${shownBrands.length <= 4 ? ' is-compact-row' : ''}`}>
            {shownBrands.map((brand) => (
              <li key={brand.slug}>
                <Link className="home-brand" to={`/shop?brand=${brand.slug}`}>
                  <StorefrontBrandLogo key={brand.logo?.src ?? 'empty'} brand={brand} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      </div>
    </div>
  )
}

export default HomePage
