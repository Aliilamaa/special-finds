import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useStorefrontProduct } from '../../api/products.js'
import { useVariantPurchase } from '../../cart/useVariantPurchase.js'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import { Skeleton } from '../../components/common/Feedback.jsx'
import BackButton from '../../components/storefront/BackButton.jsx'
import SafeImage from '../../components/storefront/SafeImage.jsx'
import Price from '../../components/storefront/Price.jsx'
import QuantityStepper from '../../components/storefront/QuantityStepper.jsx'
import VariantOptions from '../../components/storefront/VariantOptions.jsx'
import { useStorefrontCatalog } from '../../data/mock-store.js'
import { selectedOptionImageIndex, variantImageIndex } from '../../utils/catalog.js'
import { useScrollReveal } from '../../hooks/useScrollReveal.js'
import './product.css'

/* One image, shown whole; thumbnails only when there is more than one. When
   the shopper completes a choice of options, `show` turns to that variant's
   own gallery image (the main photo when it has none); they can still browse
   the others afterwards. */
function ProductGallery({ images = [], show = null }) {
  const [active, setActive] = useState(show ?? 0)
  const [shown, setShown] = useState(show)
  if (show !== shown) {
    setShown(show)
    if (show != null) setActive(show)
  }
  const image = images[active]

  return (
    <div className="pdp-gallery">
      <div className="pdp-gallery__main">
        {image && (
          <SafeImage
            src={image.src}
            alt={image.alt ?? ''}
            fetchPriority="high"
            decoding="async"
          />
        )}
      </div>
      {images.length > 1 && (
        <ul className="pdp-gallery__thumbs" aria-label="Product images">
          {images.map((thumb, index) => (
            <li key={thumb.id}>
              <button
                type="button"
                aria-label={`Show image ${index + 1} of ${images.length}`}
                aria-pressed={index === active}
                onClick={() => setActive(index)}
              >
                <SafeImage src={thumb.src} alt="" loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function ProductDetail({ product, categoryIndex }) {
  const purchase = useVariantPurchase(product)
  const revealRef = useScrollReveal()
  const [quantity, setQuantity] = useState(1)
  // Quantity can never exceed what is available of the chosen variant (or,
  // before one is chosen, the most any variant has).
  const shownQuantity = Math.min(quantity, Math.max(purchase.ceiling, 1))
  const trail = categoryIndex.get(product.category?.slug)?.trail ?? []
  // Photos without alt text are described by the product name.
  const images = product.media.map((image) => ({ id: image.id, src: image.url, alt: image.alt || product.name }))

  function addToCart(event) {
    event.preventDefault()
    if (purchase.add(shownQuantity)) setQuantity(1)
  }

  return (
    <article ref={revealRef} className="pdp sf-reveal">
      <div className="pdp-top">
        <BackButton />
        <nav className="pdp-crumbs" aria-label="Breadcrumb">
          <ol>
            <li>
              <Link to="/shop">Shop</Link>
            </li>
            {trail.map((step) => (
              <li key={step.slug}>
                <Link to={`/shop?category=${step.slug}`}>{step.name}</Link>
              </li>
            ))}
            <li aria-current="page">{product.name}</li>
          </ol>
        </nav>
      </div>

      <div className="pdp-layout">
        <ProductGallery
          images={images}
          show={selectedOptionImageIndex(product, purchase.selection) ?? (purchase.variant ? variantImageIndex(product, purchase.variant) : 0)}
        />

        <div className="pdp-info">
          {/* Name first in the DOM; the brand sits above it visually. The
              badge rides beside the name; the description (admin copy, only
              when there is some) sits right under it. */}
          <div className="pdp-heading">
            <div className="pdp-title">
              <h1 className="pdp-name">{product.name}</h1>
              {product.isBestSeller && <Badge tone="best-seller">Best Seller</Badge>}
            </div>
            {product.brand && (
              <p className="pdp-brand">
                <Link to={`/shop?brand=${product.brand.slug}`}>{product.brand.name}</Link>
              </p>
            )}
            {product.description && (
              <p className="pdp-description">{product.description}</p>
            )}
          </div>

          {/* The server's prices: the chosen variant's, else the product's summary. */}
          <div className="pdp-price" aria-live="polite">
            {purchase.variant ? (
              <Price price={purchase.variant.price} />
            ) : (
              <Price price={product.price} from={product.price.from} />
            )}
          </div>

          {/* The card's stock line: a sold-out product says so, not only through a disabled button. */}
          {product.stockState === 'out_of_stock' ? (
            <p className="pdp-stock">Sold out</p>
          ) : (
            product.stockState === 'low_stock' && <p className="pdp-stock">Only a few left</p>
          )}

          <form className="pdp-form" onSubmit={addToCart} noValidate>
            <VariantOptions product={product} purchase={purchase} />

            <div className="pdp-buy">
              <QuantityStepper
                value={shownQuantity}
                max={Math.max(purchase.ceiling, 1)}
                onChange={setQuantity}
              />
              {/* An incomplete choice, a combination without a variant or a
                  sold-out one cannot be added: the button is disabled and
                  screen readers hear why below. */}
              <Button type="submit" className="pdp-add" disabled={!purchase.canAdd}>
                Add to Cart
              </Button>
            </div>
            <p className="visually-hidden" role="status">
              {purchase.hint}
            </p>

            {purchase.message && (
              <p className="option-message" role="alert">
                {purchase.message}
              </p>
            )}
          </form>
        </div>
      </div>
    </article>
  )
}

function ProductPage() {
  const { slug } = useParams()
  const { categoryIndex } = useStorefrontCatalog()
  const request = useStorefrontProduct(slug)

  // The page's own structure, unfilled, so nothing jumps when the product
  // arrives and no earlier product shows meanwhile.
  if (request.status === 'loading') {
    return (
      <article className="pdp" aria-busy="true">
        <p className="visually-hidden" role="status">Loading product…</p>
        <div className="pdp-top">
          <BackButton />
        </div>
        <div className="pdp-layout" aria-hidden="true">
          <div className="pdp-gallery">
            <div className="pdp-gallery__main">
              <Skeleton variant="block" className="skeleton--fill" />
            </div>
          </div>
          <div className="pdp-info">
            <div className="pdp-heading">
              <Skeleton className="pdp-skeleton-short" />
              <Skeleton className="pdp-skeleton-name" />
            </div>
            <Skeleton className="pdp-skeleton-price" />
            <Skeleton className="pdp-skeleton-buy" />
          </div>
        </div>
      </article>
    )
  }

  // Unknown, Draft and Archived products all answer 404 (a malformed slug
  // 422): the same "not found" for each, so nothing private shows.
  if (request.status === 'error' && [404, 422].includes(request.error?.status)) {
    return (
      <section className="pdp-missing" aria-labelledby="pdp-missing-title">
        <h1 id="pdp-missing-title">Product not found</h1>
        <p className="text-muted">This product isn’t in the shop.</p>
        <Link className="button button--secondary" to="/shop">
          Back to Shop
        </Link>
      </section>
    )
  }

  if (request.status === 'error') {
    return (
      <section className="pdp-missing" aria-labelledby="pdp-missing-title">
        <h1 id="pdp-missing-title">This product couldn’t be loaded</h1>
        <p className="text-muted" role="alert">Check your connection and try again.</p>
        <Button variant="secondary" onClick={request.retry}>
          Try again
        </Button>
      </section>
    )
  }

  // Keyed so choices and quantity reset when moving between products.
  return <ProductDetail key={request.data.id} product={request.data} categoryIndex={categoryIndex} />
}

export default ProductPage
