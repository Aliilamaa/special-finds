import { formatPrice } from '../../utils/money.js'
import './price.css'

/**
 * A price as the server gives it, { regularCents, currentCents }: a product
 * summary or a single variant. On sale (current below regular) it shows the
 * sale price and the struck original, each named for screen readers; `from`
 * prefixes "From".
 */
function Price({ price, from = false, className = '' }) {
  const onSale = price.currentCents < price.regularCents

  return (
    <p className={`price ${className}`.trim()}>
      <span className="price__current">
        {onSale && <span className="visually-hidden">Sale price: </span>}
        {from && 'From '}
        {formatPrice(price.currentCents)}
      </span>
      {onSale && (
        <s className="price__original">
          <span className="visually-hidden">Original price: </span>
          {formatPrice(price.regularCents)}
        </s>
      )}
    </p>
  )
}

export default Price
