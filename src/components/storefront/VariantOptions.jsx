import { optionValueState } from '../../utils/catalog.js'
import './variant-options.css'

/*
 * One option as a labelled radio group (native radios, visually hidden, so
 * arrow keys and screen readers work as usual). Values are chosen by id.
 * Sold-out values are disabled; values only unavailable with the other
 * current choices stay selectable, so the shopper can switch, and are marked
 * as such.
 */
function OptionGroup({ product, option, selection, name, onSelect }) {
  const chosen = option.values.find((value) => value.id === selection[option.id])

  return (
    <fieldset className="option-group">
      <legend className="option-group__legend">
        {option.name}
        {chosen && <span className="option-group__chosen">: {chosen.label}</span>}
      </legend>
      <div className="option-group__values">
        {option.values.map((value) => {
          const state = optionValueState(product, option.id, value.id, selection)
          return (
            <label className={`option-chip is-${state}`} key={value.id}>
              <input
                type="radio"
                name={name}
                value={value.id}
                checked={chosen?.id === value.id}
                disabled={state === 'soldout'}
                onChange={() => onSelect(option.id, value.id)}
              />
              <span className="option-chip__text">{value.label}</span>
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

/** Every option of `product` (a product page DTO), driven by useVariantPurchase. */
function VariantOptions({ product, purchase }) {
  return product.options.map((option) => (
    <OptionGroup
      key={option.id}
      product={product}
      option={option}
      selection={purchase.selection}
      name={`${purchase.name}-${option.id}`}
      onSelect={purchase.select}
    />
  ))
}

export default VariantOptions
