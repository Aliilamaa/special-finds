function Toast({ tone = 'neutral', title, children, onDismiss }) {
  const role = tone === 'error' || tone === 'warning' ? 'alert' : 'status'

  return (
    <div className={`toast toast--${tone}`} role={role}>
      <div className="stack">
        {title && <strong>{title}</strong>}
        <p>{children}</p>
      </div>
      {onDismiss && (
        <button
          className="toast__close"
          type="button"
          aria-label="Dismiss notification"
          onClick={onDismiss}
        >
          ×
        </button>
      )}
    </div>
  )
}

function EmptyState({ title, description, action }) {
  return (
    <section className="empty-state">
      <h2>{title}</h2>
      <p>{description}</p>
      {action && <div>{action}</div>}
    </section>
  )
}

function LoadingIndicator({ label = 'Loading' }) {
  return (
    <div className="loading-indicator" role="status" aria-live="polite">
      <span className="loading-indicator__mark" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}

function Skeleton({ variant = 'text', className = '' }) {
  return (
    <span
      className={`skeleton skeleton--${variant} ${className}`.trim()}
      aria-hidden="true"
    />
  )
}

export { EmptyState, LoadingIndicator, Skeleton, Toast }
