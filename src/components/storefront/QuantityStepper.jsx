import './quantity-stepper.css'

/** The stepper's − / + glyph (also the cart recommendations' + button). */
export function StepIcon({ plus }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d={plus ? 'M3 8h10M8 3v10' : 'M3 8h10'}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  )
}

/**
 * `−  n  +` between `min` and `max`. At a limit the button is aria-disabled
 * rather than disabled, so keyboard focus stays on it instead of dropping to
 * <body>. `label` names the control ("Quantity" or "Quantity, Luna Shoulder
 * Bag, Rose") and both buttons inherit it.
 */
function QuantityStepper({ value, min = 1, max, onChange, label = 'Quantity', disabled = false }) {
  const atMin = disabled || value <= min
  const atMax = disabled || value >= max

  return (
    <div className="qty" role="group" aria-label={label}>
      <button
        className="qty__button"
        type="button"
        aria-label={`Decrease ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
        aria-disabled={atMin}
        onClick={() => !atMin && onChange(value - 1)}
      >
        <StepIcon />
      </button>
      <span className="qty__value" aria-live="polite" aria-atomic="true">
        {value}
      </span>
      <button
        className="qty__button"
        type="button"
        aria-label={`Increase ${label.charAt(0).toLowerCase()}${label.slice(1)}`}
        aria-disabled={atMax}
        onClick={() => !atMax && onChange(value + 1)}
      >
        <StepIcon plus />
      </button>
    </div>
  )
}

export default QuantityStepper
