import { formatPrice } from '../../utils/money.js'
import { effectivePriceCents } from '../../utils/catalog.js'
import './price.css'

/**
 * Price for anything with { priceCents, salePriceCents? }: a product summary
 * or a single variant. On sale it shows the sale price and the struck
 * original, each named for screen readers; `from` prefixes "From".
 */
function Price({ item, from = false, className = '' }) {
  const current = effectivePriceCents(item)
  const onSale = current < item.priceCents

  return (
    <p className={`price ${className}`.trim()}>
      <span className="price__current">
        {onSale && <span className="visually-hidden">Sale price: </span>}
        {from && 'From '}
        {formatPrice(current)}
      </span>
      {onSale && (
        <s className="price__original">
          <span className="visually-hidden">Original price: </span>
          {formatPrice(item.priceCents)}
        </s>
      )}
    </p>
  )
}

export default Price
