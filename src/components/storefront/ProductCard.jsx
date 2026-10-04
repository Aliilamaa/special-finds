import { Link } from 'react-router-dom'
import Badge from '../common/Badge.jsx'
import { formatPrice } from '../../utils/money.js'
import { effectivePriceCents } from '../../utils/catalog.js'
import './product-card.css'

// The product name is the card's one link; its ::after stretches over the
// whole card, so the photo and price are clickable too without nesting
// interactive elements. Add to Cart is a second, explicit way into the
// product page (options are chosen there), raised above the stretched link.
// Hover and focus style the card as one object.
function ProductCard({ product }) {
  const {
    slug,
    name,
    brand,
    images,
    priceCents,
    salePriceCents,
    hasPriceRange,
    isNewArrival,
    isLowStock,
  } = product
  const image = images?.[0]
  const onSale = effectivePriceCents(product) < priceCents
  const from = hasPriceRange ? 'From ' : ''

  return (
    <article className="product-card tile-surface">
      <div className="product-card__media">
        {image && (
          // Photos are 4:5 like the slot; object-fit: cover guards any other
          // ratio. The slot's aspect-ratio reserves the space, so no shift.
          <img
            src={image.src}
            alt={image.alt ?? ''}
            loading="lazy"
            decoding="async"
          />
        )}
      </div>

      {/* Name first in the DOM so heading navigation lands on the product and
          then reads its brand; the brand still sits above it visually. */}
      <div className="product-card__body">
        <h3 className="product-card__name">
          <Link className="product-card__link" to={`/product/${slug}`}>
            {name}
          </Link>
        </h3>
        <p className="product-card__brand">{brand}</p>
        <p className="product-card__price">
          {onSale ? (
            <>
              <span className="product-card__current">
                <span className="visually-hidden">Sale price: </span>
                {from}
                {formatPrice(salePriceCents)}
              </span>
              <s className="product-card__original">
                <span className="visually-hidden">Original price: </span>
                {formatPrice(priceCents)}
              </s>
            </>
          ) : (
            <span className="product-card__current">
              {from}
              {formatPrice(priceCents)}
            </span>
          )}
        </p>
        {isLowStock && <p className="product-card__stock">Only a few left</p>}
      </div>

      <Link
        className="button button--primary button--compact product-card__add"
        to={`/product/${slug}`}
      >
        Add to Cart<span className="visually-hidden">, {name}</span>
      </Link>

      {isNewArrival && (
        <Badge className="product-card__badge" tone="new-arrival">
          New arrival
        </Badge>
      )}
    </article>
  )
}

export default ProductCard
