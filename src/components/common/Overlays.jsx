import { useEffect, useEffectEvent, useId, useRef } from 'react'
import Button from './Button.jsx'

function OverlayDialog({
  open,
  onClose,
  title,
  children,
  actions,
  closeLabel = 'Close',
  variant,
  className = '',
  closeOnBackdrop = false,
  onAfterClose,
}) {
  const dialogRef = useRef(null)
  const returnFocusRef = useRef(null)
  const titleId = useId()
  const afterClose = useEffectEvent(() => onAfterClose?.())

  useEffect(() => {
    const dialog = dialogRef.current

    if (open && !dialog.open) {
      returnFocusRef.current = document.activeElement
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
      // preventScroll: returning focus must not yank the page while the
      // dialog is still animating out.
      returnFocusRef.current?.focus({ preventScroll: true })
      // After the close transition (if the shell animates one) has finished;
      // with no transition this resolves on the next frame.
      requestAnimationFrame(() => {
        Promise.all(
          dialog.getAnimations().map((animation) => animation.finished.catch(() => {})),
        ).then(afterClose)
      })
    }
  }, [open])

  // React passes a nested dialog's cancel (Escape) up to this one too; only
  // the dialog Escape was pressed in closes.
  function handleCancel(event) {
    if (event.target !== event.currentTarget) return
    event.preventDefault()
    onClose()
  }

  return (
    <dialog
      ref={dialogRef}
      className={`dialog dialog--${variant}${className ? ` ${className}` : ''}`}
      aria-labelledby={titleId}
      onCancel={handleCancel}
      // The panel fills the dialog box, so a click that lands on the dialog
      // element itself is a click on the backdrop.
      onClick={
        closeOnBackdrop
          ? (event) => event.target === event.currentTarget && onClose()
          : undefined
      }
    >
      <div className="dialog__panel">
        <header className="dialog__header">
          <h2 id={titleId}>{title}</h2>
          <button
            className="dialog__close"
            type="button"
            aria-label={closeLabel}
            onClick={onClose}
            autoFocus
          >
            ×
          </button>
        </header>
        <div className="dialog__body">{children}</div>
        {actions && <footer className="dialog__actions">{actions}</footer>}
      </div>
    </dialog>
  )
}

export function Modal(props) {
  return <OverlayDialog {...props} variant="modal" />
}

/** `side` is presentation only; right stays the default. `className` lets a
    shell size its own drawers (the storefront's are narrower than Admin's). */
export function Drawer({ side = 'right', className = '', ...props }) {
  return (
    <OverlayDialog
      {...props}
      variant="drawer"
      className={[side === 'left' && 'dialog--left', className]
        .filter(Boolean)
        .join(' ')}
    />
  )
}

export function ConfirmDialog({
  open,
  onConfirm,
  onCancel,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
}) {
  const actions = (
    <>
      <Button variant="secondary" onClick={onCancel} disabled={busy}>
        {cancelLabel}
      </Button>
      <Button
        variant={danger ? 'danger' : 'primary'}
        onClick={onConfirm}
        loading={busy}
        loadingText="Confirming…"
      >
        {confirmLabel}
      </Button>
    </>
  )

  return (
    <Modal open={open} onClose={onCancel} title={title} actions={actions}>
      <p>{message}</p>
    </Modal>
  )
}
