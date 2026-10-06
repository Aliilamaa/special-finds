import { useId, useLayoutEffect, useRef } from 'react'

/* The helper/error text is deliberately rendered OUTSIDE the associated
   <label>. A label's whole subtree contributes to the control's accessible
   name, so keeping the message inside it would name the input
   "Email address Used for order updates." and then announce the same text
   again via aria-describedby. Association is by htmlFor/id only. */
export function FieldMessage({ id, error, helperText }) {
  const message = error || helperText

  return message ? (
    <span
      id={id}
      className={`field__message ${error ? 'field__message--error' : ''}`.trim()}
    >
      {message}
    </span>
  ) : null
}

export function Input({
  id: providedId,
  label,
  helperText,
  error,
  className = '',
  required,
  ...props
}) {
  const generatedId = useId()
  const id = providedId || generatedId
  const messageId = error || helperText ? `${id}-message` : undefined

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>
      <input
        {...props}
        id={id}
        className={`field__control ${className}`.trim()}
        required={required}
        aria-describedby={messageId}
        aria-invalid={error ? true : undefined}
      />
      <FieldMessage id={messageId} error={error} helperText={helperText} />
    </div>
  )
}

/** Same field as Input (label, message, aria wiring) for multi-line text,
    growing with its content instead of a drag handle. */
export function Textarea({
  id: providedId,
  label,
  helperText,
  error,
  className = '',
  required,
  ...props
}) {
  const generatedId = useId()
  const id = providedId || generatedId
  const messageId = error || helperText ? `${id}-message` : undefined
  const ref = useRef(null)

  // Autosize on every value change: reset to auto so it can also shrink back
  // to the CSS min-height, then fit the content plus borders (border-box).
  // ponytail: sized on value changes only; a viewport resize re-fits on the next keystroke.
  useLayoutEffect(() => {
    const node = ref.current
    node.style.height = 'auto'
    node.style.height = `${node.scrollHeight + node.offsetHeight - node.clientHeight}px`
  }, [props.value])

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>
      <textarea
        {...props}
        ref={ref}
        id={id}
        className={`field__control field__textarea ${className}`.trim()}
        required={required}
        aria-describedby={messageId}
        aria-invalid={error ? true : undefined}
      />
      <FieldMessage id={messageId} error={error} helperText={helperText} />
    </div>
  )
}

export function Select({
  id: providedId,
  label,
  helperText,
  error,
  className = '',
  required,
  children,
  ...props
}) {
  const generatedId = useId()
  const id = providedId || generatedId
  const messageId = error || helperText ? `${id}-message` : undefined

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>
      <select
        {...props}
        id={id}
        className={`field__control field__select ${className}`.trim()}
        required={required}
        aria-describedby={messageId}
        aria-invalid={error ? true : undefined}
      >
        {children}
      </select>
      <FieldMessage id={messageId} error={error} helperText={helperText} />
    </div>
  )
}

export function Checkbox({
  id: providedId,
  label,
  description,
  className = '',
  ...props
}) {
  const generatedId = useId()
  const id = providedId || generatedId
  const descriptionId = description ? `${id}-description` : undefined

  return (
    <div className={`check-control ${className}`.trim()}>
      <input {...props} id={id} type="checkbox" aria-describedby={descriptionId} />
      <span>
        <label className="check-control__label" htmlFor={id}>
          {label}
        </label>
        {description && (
          <span id={descriptionId} className="check-control__description">
            {description}
          </span>
        )}
      </span>
    </div>
  )
}

export function Toggle({
  id: providedId,
  label,
  description,
  className = '',
  ...props
}) {
  const generatedId = useId()
  const id = providedId || generatedId
  const descriptionId = description ? `${id}-description` : undefined

  return (
    <div className={`toggle ${className}`.trim()}>
      <input
        {...props}
        id={id}
        className="toggle__input"
        type="checkbox"
        role="switch"
        aria-describedby={descriptionId}
      />
      {/* The input is visually hidden, so the track is the visible control and
          has to be a label to stay clickable. It holds no text, so it adds
          nothing to the accessible name. */}
      <label className="toggle__track" htmlFor={id}>
        <span className="toggle__thumb" />
      </label>
      <span>
        <label className="toggle__label" htmlFor={id}>
          {label}
        </label>
        {description && (
          <span id={descriptionId} className="toggle__description">
            {description}
          </span>
        )}
      </span>
    </div>
  )
}
