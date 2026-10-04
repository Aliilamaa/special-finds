function Button({
  children,
  className = '',
  variant = 'primary',
  loading = false,
  loadingText = 'Loading…',
  disabled = false,
  type = 'button',
  ...props
}) {
  return (
    <button
      {...props}
      type={type}
      className={`button button--${variant} ${className}`.trim()}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
    >
      {loading ? loadingText : children}
    </button>
  )
}

export default Button
