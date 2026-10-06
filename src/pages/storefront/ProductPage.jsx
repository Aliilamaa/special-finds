import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { useVariantPurchase } from '../../cart/useVariantPurchase.js'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import BackButton from '../../components/storefront/BackButton.jsx'
import Price from '../../components/storefront/Price.jsx'
import QuantityStepper from '../../components/storefront/QuantityStepper.jsx'
import VariantOptions from '../../components/storefront/VariantOptions.jsx'
import { useStorefrontCatalog } from '../../data/mock-store.js'
import { variantImageIndex } from '../../utils/catalog.js'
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
          <img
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
            <li key={thumb.src}>
              <button
                type="button"
                aria-label={`Show image ${index + 1} of ${images.length}`}
                aria-pressed={index === active}
                onClick={() => setActive(index)}
              >
                <img src={thumb.src} alt="" loading="lazy" />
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
  const [quantity, setQuantity] = useState(1)
  // Quantity can never exceed what is left of the chosen variant (or, before
  // one is chosen, the largest stock any variant has).
  const shownQuantity = Math.min(quantity, Math.max(purchase.ceiling, 1))
  const trail = categoryIndex.get(product.category)?.trail ?? []

  function addToCart(event) {
    event.preventDefault()
    if (purchase.add(shownQuantity, event.currentTarget)) setQuantity(1)
  }

  return (
    <article className="pdp">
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
          images={product.images}
          show={purchase.variant ? variantImageIndex(product, purchase.variant) : null}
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
            <p className="pdp-brand">
              <Link to={`/shop?brand=${product.brandSlug}`}>{product.brand}</Link>
            </p>
            {product.description && (
              <p className="pdp-description">{product.description}</p>
            )}
          </div>

          <div className="pdp-price" aria-live="polite">
            {purchase.variant ? (
              <Price item={purchase.variant} />
            ) : (
              <Price item={product} from={product.hasPriceRange} />
            )}
          </div>

          {product.isLowStock && <p className="pdp-stock">Only a few left</p>}

          <form className="pdp-form" onSubmit={addToCart} noValidate>
            <VariantOptions product={product} purchase={purchase} />

            <div className="pdp-buy">
              <QuantityStepper
                value={shownQuantity}
                max={Math.max(purchase.ceiling, 1)}
                onChange={setQuantity}
              />
              {/* A combination that is out of stock cannot be added: the
                  disabled button says so; screen readers hear it below. */}
              <Button type="submit" className="pdp-add" disabled={purchase.unavailable}>
                Add to Cart
              </Button>
            </div>
            <p className="visually-hidden" role="status">
              {purchase.unavailable ? 'This combination is unavailable.' : ''}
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
  const { products, categoryIndex } = useStorefrontCatalog()
  const product = products.find((item) => item.slug === slug)

  if (!product) {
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

  // Keyed so choices and quantity reset when moving between products.
  return <ProductDetail key={product.id} product={product} categoryIndex={categoryIndex} />
}

export default ProductPage
