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

/* A failed load with its one recovery: compact, in the error toast's style, so
   it never reads like an empty result. Announced when it appears. */
function RetryNotice({ title, onRetry, retryRef }) {
  return (
    <div className="toast toast--error retry-notice" role="alert">
      <div className="stack">
        <strong>{title}</strong>
        <p>Check your connection and try again.</p>
      </div>
      <button className="button button--secondary button--compact" type="button" ref={retryRef} onClick={onRetry}>
        Try again
      </button>
    </div>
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

export { EmptyState, LoadingIndicator, RetryNotice, Skeleton, Toast }
