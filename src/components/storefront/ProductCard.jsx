import { Link } from 'react-router-dom'
import Badge from '../common/Badge.jsx'
import { Skeleton } from '../common/Feedback.jsx'
import { formatPrice } from '../../utils/money.js'
import SafeImage from './SafeImage.jsx'
import './product-card.css'

const STOCK_LINE = { out_of_stock: 'Sold out', low_stock: 'Only a few left' }

// The product name is the card's one link; its ::after stretches over the
// whole card, so the photo and price are clickable too without nesting
// interactive elements. Add to Cart is a second, explicit way into the
// product page (options are chosen there), raised above the stretched link.
// Hover and focus style the card as one object. `product` is a card from
// GET /storefront/products: its price summary and stock state are the server's.
function ProductCard({ product }) {
  const { slug, name, brand, primaryImage, price, isBestSeller, stockState } = product
  const onSale = price.currentCents < price.regularCents
  const from = price.from ? 'From ' : ''

  return (
    <article className="product-card tile-surface">
      <div className="product-card__media">
        {primaryImage && (
          // Photos are 4:5 like the slot; object-fit: cover guards any other
          // ratio. The slot's aspect-ratio reserves the space, so no shift.
          // No alt text saved: the product name stands in.
          <SafeImage
            src={primaryImage.url}
            alt={primaryImage.alt || name}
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
        {brand && <p className="product-card__brand">{brand.name}</p>}
        <p className="product-card__price">
          {onSale ? (
            <>
              <span className="product-card__current">
                <span className="visually-hidden">Sale price: </span>
                {from}
                {formatPrice(price.currentCents)}
              </span>
              <s className="product-card__original">
                <span className="visually-hidden">Original price: </span>
                {formatPrice(price.regularCents)}
              </s>
            </>
          ) : (
            <span className="product-card__current">
              {from}
              {formatPrice(price.currentCents)}
            </span>
          )}
        </p>
        {STOCK_LINE[stockState] && <p className="product-card__stock">{STOCK_LINE[stockState]}</p>}
      </div>

      <Link
        className="button button--primary button--compact product-card__add"
        to={`/product/${slug}`}
      >
        Add to Cart<span className="visually-hidden">, {name}</span>
      </Link>

      {isBestSeller && (
        <Badge className="product-card__badge" tone="best-seller">
          Best Seller
        </Badge>
      )}
    </article>
  )
}

/** A card-shaped placeholder while products load: same grid, photo slot and rows, no content. */
export function ProductCardSkeleton() {
  return (
    <div className="product-card" aria-hidden="true">
      <div className="product-card__media">
        <Skeleton variant="block" className="skeleton--fill" />
      </div>
      <div className="product-card__body">
        <Skeleton />
        <Skeleton className="product-card__skeleton-price" />
      </div>
      <Skeleton className="product-card__skeleton-add" />
    </div>
  )
}

export default ProductCard
