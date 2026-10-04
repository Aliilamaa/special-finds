import { optionValueState } from '../../utils/catalog.js'
import './variant-options.css'

/*
 * One option group as a labelled radio group (native radios, visually
 * hidden, so arrow keys and screen readers work as usual). Sold-out values
 * are disabled; values only unavailable with the other current choices stay
 * selectable, so the shopper can switch, and are marked as such.
 */
function OptionGroup({ product, group, selection, name, missing, onSelect }) {
  const chosen = selection[group.id]

  return (
    <fieldset className={`option-group${missing ? ' is-missing' : ''}`}>
      <legend className="option-group__legend">
        {group.name}
        {chosen ? (
          <span className="option-group__chosen">: {chosen}</span>
        ) : (
          missing && <span className="option-group__hint"> (required)</span>
        )}
      </legend>
      <div className="option-group__values">
        {group.values.map((value) => {
          const state = optionValueState(product, group.id, value, selection)
          return (
            <label className={`option-chip is-${state}`} key={value}>
              <input
                type="radio"
                name={name}
                value={value}
                checked={chosen === value}
                disabled={state === 'soldout'}
                onChange={() => onSelect(group.id, value)}
              />
              <span className="option-chip__text">{value}</span>
              {state !== 'available' && (
                <span className="visually-hidden">
                  {state === 'soldout' ? ', sold out' : ', unavailable with your other choices'}
                </span>
              )}
            </label>
          )
        })}
      </div>
    </fieldset>
  )
}

/** Every option group of `product`, driven by useVariantPurchase. */
function VariantOptions({ product, purchase }) {
  return product.optionGroups.map((group) => (
    <OptionGroup
      key={group.id}
      product={product}
      group={group}
      selection={purchase.selection}
      name={`${purchase.name}-${group.id}`}
      missing={purchase.attempted && !purchase.selection[group.id]}
      onSelect={purchase.select}
    />
  ))
}

export default VariantOptions
