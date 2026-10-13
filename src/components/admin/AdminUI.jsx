import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Badge from '../common/Badge.jsx'
import Button from '../common/Button.jsx'
import { FieldMessage } from '../common/FormControls.jsx'
import { Modal } from '../common/Overlays.jsx'
import Pagination from '../common/Pagination.jsx'
import { formatPrice } from '../../utils/money.js'
import { STATUS, formatDay } from './admin-helpers.js'
import { Icon } from './AdminIcons.jsx'
import './admin.css'

// Admin building blocks (Phase 3): one vocabulary for every Admin screen.
// Pages compose these with their own table markup; nothing here knows about
// orders or products.

/**
 * The page's one h1, a short line under it, and the page's actions. With an
 * icon it is a heading card (Categories, Brands, after Cosmic Beauty).
 */
export function PageHeading({ title, description, icon, children }) {
  return (
    <div className={`admin-page-head${icon ? ' admin-page-head--card' : ''}`}>
      {icon && (
        <span className="admin-page-head__icon">
          <Icon name={icon} size={24} />
        </span>
      )}
      <div className="admin-page-head__text">
        <h1 className="admin-title">{title}</h1>
        {description && <p className="text-muted">{description}</p>}
      </div>
      {children && <div className="admin-page-head__actions">{children}</div>}
    </div>
  )
}

/**
 * A Petal panel; with a title, an Inter heading and an action at its right.
 * An icon and a one-line description make it a module (the product editor).
 */
export function Card({ title, description, icon, action, className = '', children }) {
  const titleId = useId()
  const heading = (
    <h2 className="type-title" id={titleId}>
      {title}
    </h2>
  )
  return (
    <section className={`admin-card ${className}`.trim()} aria-labelledby={title ? titleId : undefined}>
      {title && (
        <div className="admin-card__head">
          {icon || description ? (
            <div className="admin-card__heading">
              {icon && (
                <span className="admin-card__icon">
                  <Icon name={icon} size={18} />
                </span>
              )}
              <div className="admin-card__titles">
                {heading}
                {description && <p className="admin-card__description">{description}</p>}
              </div>
            </div>
          ) : (
            heading
          )}
          {action}
        </div>
      )}
      {children}
    </section>
  )
}

export function Toolbar({ children }) {
  return <div className="admin-toolbar">{children}</div>
}

/** A search box; its label is read by screen readers (or shown above it), the icon and placeholder show it. */
export function SearchField({ label, placeholder = label, value, onChange, showLabel = false }) {
  const id = useId()
  return (
    <div className={`admin-search${showLabel ? ' has-label' : ''}`}>
      <label className={showLabel ? 'admin-filter__label' : 'visually-hidden'} htmlFor={id}>
        {label}
      </label>
      <Icon name="search" size={18} />
      <input
        id={id}
        className="field__control"
        type="search"
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  )
}

/** A toolbar select; the chosen option shows what it filters ("All categories"), or the label sits above it. */
export function FilterSelect({ label, value, onChange, options, showLabel = false }) {
  const id = useId()
  return (
    <div className="admin-filter">
      <label className={showLabel ? 'admin-filter__label' : 'visually-hidden'} htmlFor={id}>
        {label}
      </label>
      <select
        id={id}
        className="field__control field__select"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  )
}

/** A status (a key of STATUS) in words on its tone's pill: never colour alone. */
export const StatusBadge = ({ status }) => <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>

/**
 * An amount in its money state: paid reads as earned, reversed is struck
 * through. The row's status pill says the same in words.
 */
export const Money = ({ cents, state }) => <span className={`admin-money is-${state}`}>{formatPrice(cents)}</span>

/** A product's first photo, decorative beside its name. */
export function Thumb({ image }) {
  return <span className="admin-thumb">{image && <img src={image.src} alt="" loading="lazy" />}</span>
}

/** A horizontally scrollable table region (only the table scrolls, never the page). */
export function TableScroll({ label, children }) {
  return (
    <div className="admin-table-scroll" role="region" aria-label={label} tabIndex={0}>
      {children}
    </div>
  )
}

export function EmptyRow({ colSpan, children }) {
  return (
    <tr>
      <td className="admin-table__empty" colSpan={colSpan}>
        {children}
      </td>
    </tr>
  )
}

export function TableFooter({ paged, noun }) {
  if (paged.total === 0) return null
  return (
    <div className="admin-table-foot">
      <p className="text-muted">
        Showing {paged.from}–{paged.to} of {paged.total} {noun}
      </p>
      {paged.pages > 1 && (
        <Pagination page={paged.page} totalPages={paged.pages} onPageChange={paged.setPage} />
      )}
    </div>
  )
}

/** "+28% vs previous 30 days": the sign and arrow carry the direction, colour repeats it. */
export function Trend({ current, previous, period = 'previous 30 days' }) {
  if (!previous) return <span className="admin-trend">Nothing to compare yet</span>
  const change = Math.round(((current - previous) / previous) * 100)
  const up = change >= 0
  return (
    <span className={`admin-trend ${up ? 'is-up' : 'is-down'}`}>
      <Icon name={up ? 'up' : 'down'} size={14} />
      <strong>
        {up ? '+' : '−'}
        {Math.abs(change)}%
      </strong>{' '}
      vs {period}
    </span>
  )
}

/** The daily series as a soft line (three-day average), decorative: the trend says it in words. */
function Sparkline({ values }) {
  const smooth = values.map((_, i) => {
    const near = values.slice(Math.max(0, i - 1), i + 2)
    return near.reduce((sum, value) => sum + value, 0) / near.length
  })
  const max = Math.max(...smooth, 1)
  const points = smooth
    .map((value, i) => `${(i / Math.max(smooth.length - 1, 1)) * 100},${30 - (value / max) * 26}`)
    .join(' ')
  return (
    <svg className="admin-spark" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/**
 * One headline figure: icon, value, label, a supporting line, and its daily
 * series when it has one. With `to`, the whole card is one button that opens
 * that view in the app (no address preview on hover; the sparkline is part
 * of it, never a target of its own).
 */
export function StatCard({ icon, label, value, children, series, to }) {
  const navigate = useNavigate()
  const className = `admin-stat${series ? ' has-spark' : ''}${to ? ' is-link' : ''}`
  const body = (
    <>
      <span className="admin-stat__icon">
        <Icon name={icon} size={22} />
      </span>
      <span className="admin-stat__body">
        <span className="admin-stat__value">{value}</span>
        <span className="admin-stat__label">{label}</span>
        {children && <span className="admin-stat__detail">{children}</span>}
      </span>
      {series && <Sparkline values={series} />}
    </>
  )
  return (
    <li>
      {to ? (
        <button className={className} type="button" onClick={() => navigate(to)}>
          {body}
        </button>
      ) : (
        <div className={className}>{body}</div>
      )}
    </li>
  )
}

/** "Edit", named for what it edits ("Edit Luna Shoulder Bag"): the one row action on Products, a quiet text button. */
export function EditButton({ name, onClick }) {
  return (
    <button className="admin-edit" type="button" onClick={onClick}>
      <Icon name="edit" size={16} />
      Edit<span className="visually-hidden"> {name}</span>
    </button>
  )
}

/**
 * Places a popup fixed to the viewport (so a scrolling table or a dialog's
 * body never clips it) by its trigger, from its real size, before it paints:
 * below the trigger, above only when it does not fit below and above has
 * more room; with room on neither side it scrolls. `stretch` makes it the
 * trigger's width from its left edge (a select's list); otherwise it ends at
 * the trigger's right edge (a menu).
 */
function placePopup(trigger, popup, stretch = false) {
  const edge = 8
  const gap = 4
  const bounds = trigger.getBoundingClientRect()
  if (stretch) popup.style.width = `${bounds.width}px`
  const below = window.innerHeight - bounds.bottom - gap - edge
  const above = bounds.top - gap - edge
  const up = popup.offsetHeight > below && above > below
  const height = Math.min(popup.offsetHeight, up ? above : below)
  // Inside a sliding drawer (transformed), the drawer, not the viewport, places a fixed popup.
  const host = trigger.closest('dialog')
  const origin = host && getComputedStyle(host).transform !== 'none' ? host.getBoundingClientRect() : { left: 0, top: 0 }
  const start = stretch ? bounds.left : bounds.right - popup.offsetWidth
  const left = Math.max(edge, Math.min(start, window.innerWidth - popup.offsetWidth - edge))
  popup.style.maxHeight = `${height}px`
  popup.style.left = `${left - origin.left}px`
  popup.style.top = `${(up ? bounds.top - gap - height : bounds.bottom + gap) - origin.top}px`
}

/** Closes an open popup on a press outside it and its trigger, on resizing, and on any scroll but its own. */
function useDismiss(open, setOpen, triggerRef, popupRef) {
  useEffect(() => {
    if (!open) return undefined
    function close(event) {
      // A resize's target is the window, not a node: only a press is checked for where it landed.
      const inside = event.type === 'pointerdown' && (popupRef.current?.contains(event.target) || triggerRef.current?.contains(event.target))
      if (inside) return
      // The popup's own scroll (a long list in a short window) keeps it open.
      if (event.type === 'scroll' && popupRef.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [open, setOpen, triggerRef, popupRef])
}

/**
 * The three-dot menu: a menu button, then a menu placed by placePopup.
 * Opening focuses the first item; arrows, Home and End move; Escape closes
 * back to the button; Tab, a click outside, scrolling or resizing close it.
 * Items: { label, icon, onSelect, tone }. `tone` colours the item by what it
 * does: 'success' (Activate, Reactivate, Restore) its icon, 'warning'
 * (Archive) and 'danger' (Delete, set apart by a rule) the whole item.
 */
export function RowMenu({ label, items }) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const menuId = useId()

  useLayoutEffect(() => {
    if (open && menuRef.current) placePopup(triggerRef.current, menuRef.current)
  }, [open])
  useDismiss(open, setOpen, triggerRef, menuRef)
  useEffect(() => {
    if (open) menuRef.current?.querySelector('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true })
  }, [open])

  function onKeyDown(event) {
    const entries = [...menuRef.current.querySelectorAll('[role="menuitem"]:not(:disabled)')]
    const index = entries.indexOf(document.activeElement)
    const move = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: entries.length - 1 }[event.key]
    if (move !== undefined) {
      event.preventDefault()
      entries[(move + entries.length) % entries.length].focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      triggerRef.current.focus()
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  function choose(item) {
    setOpen(false)
    // Focus returns to the button first, so a dialog the item opens hands it back there.
    triggerRef.current.focus()
    item.onSelect()
  }

  return (
    <>
      <button
        ref={triggerRef}
        className="admin-row-action"
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
      </button>
      {open && (
        <div ref={menuRef} id={menuId} className="admin-menu" role="menu" aria-label={label} onKeyDown={onKeyDown}>
          {items.map((item, index) => (
            <Fragment key={item.label}>
              {item.tone === 'danger' && index > 0 && <div className="admin-menu__rule" role="separator" />}
              <button
                className={`admin-menu__item${item.tone ? ` is-${item.tone}` : ''}`}
                role="menuitem"
                type="button"
                disabled={item.disabled}
                title={item.disabled ? item.disabledReason : undefined}
                onClick={() => choose(item)}
              >
                <Icon name={item.icon} size={18} />
                {item.label}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </>
  )
}

/**
 * A select whose list is Admin's own, never the browser's: the closed box is
 * a form control with the select chevron, the open list the row menu's panel,
 * placed the same way (below unless it truly does not fit) at the box's
 * width. A select-only combobox: focus stays on the box; Enter, Space or the
 * arrows open the list at the chosen option; the arrows, Home and End move,
 * Enter or Space picks; Escape closes it (not the dialog around it); Tab or a
 * press outside closes it without picking. `options`: [{ value, label }].
 */
export function SelectMenu({ id, label, value, options, placeholder, onChange, error, helperText, required, disabled = false }) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const boxRef = useRef(null)
  const listRef = useRef(null)
  const listId = useId()
  const messageId = error || helperText ? `${id}-message` : undefined
  const chosen = options.findIndex((option) => option.value === value)

  useLayoutEffect(() => {
    if (open && listRef.current) placePopup(boxRef.current, listRef.current, true)
  }, [open])
  useDismiss(open, setOpen, boxRef, listRef)
  // The active option stays in view when the list scrolls (a short window); only the list moves.
  useLayoutEffect(() => {
    const list = listRef.current
    const option = list?.children[active]
    if (!option) return
    if (option.offsetTop < list.scrollTop) list.scrollTop = option.offsetTop
    else if (option.offsetTop + option.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = option.offsetTop + option.offsetHeight - list.clientHeight
    }
  }, [open, active])

  function show() {
    setActive(Math.max(chosen, 0))
    setOpen(true)
  }

  function pick(index) {
    onChange(options[index].value)
    setOpen(false)
    boxRef.current.focus()
  }

  function onKeyDown(event) {
    const last = options.length - 1
    const move = { ArrowDown: Math.min(active + 1, last), ArrowUp: Math.max(active - 1, 0), Home: 0, End: last }[event.key]
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault()
        show()
      }
    } else if (move !== undefined) {
      event.preventDefault()
      setActive(move)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      pick(active)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
    } else if (event.key === 'Tab') {
      setOpen(false)
    }
  }

  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </label>
      <button
        ref={boxRef}
        id={id}
        className="field__control field__select admin-select"
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        aria-required={required || undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={messageId}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKeyDown}
        // Space would click the box again on its way up.
        onKeyUp={(event) => event.key === ' ' && event.preventDefault()}
      >
        {chosen >= 0 ? options[chosen].label : <span className="admin-select__placeholder">{placeholder}</span>}
      </button>
      {open && (
        // The press stays off the list, so focus never leaves the box.
        <ul ref={listRef} id={listId} className="admin-menu admin-select__list" role="listbox" aria-label={typeof label === 'string' ? label : undefined} onMouseDown={(event) => event.preventDefault()}>
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${listId}-${index}`}
              className={`admin-menu__item admin-select__option${index === active ? ' is-active' : ''}`}
              role="option"
              aria-selected={index === chosen}
              onPointerMove={() => setActive(index)}
              onClick={() => pick(index)}
            >
              {option.label}
              {index === chosen && <Icon name="check" size={16} />}
            </li>
          ))}
        </ul>
      )}
      <FieldMessage id={messageId} error={error} helperText={helperText} />
    </div>
  )
}

/** 1, 2, 2.5 or 5 × a power of ten: a round top for the axis. */
function niceMax(value) {
  const magnitude = 10 ** Math.floor(Math.log10(value))
  return [1, 2, 2.5, 5, 10].map((step) => step * magnitude).find((top) => top >= value)
}

/** Daily bars for `data` ([{ key, date, value }]); the same numbers sit in a table for screen readers. */
export function BarChart({ data, label, format = formatPrice }) {
  const max = niceMax(Math.max(1, ...data.map((bucket) => bucket.value)))
  const every = Math.ceil(data.length / 6)
  return (
    <figure className="admin-chart">
      <div className="admin-chart__y" aria-hidden="true">
        {[max, max / 2, 0].map((tick) => (
          <span key={tick}>{format(tick)}</span>
        ))}
      </div>
      <div className="admin-chart__plot" aria-hidden="true">
        {data.map((bucket) => (
          <span
            key={bucket.key}
            className="admin-chart__bar"
            style={{ height: `${(bucket.value / max) * 100}%` }}
            title={`${formatDay(bucket.date)}: ${format(bucket.value)}`}
          />
        ))}
      </div>
      <div className="admin-chart__x" aria-hidden="true">
        {data.map((bucket, i) => (
          <span key={bucket.key}>{(data.length - 1 - i) % every === 0 ? formatDay(bucket.date) : ''}</span>
        ))}
      </div>
      <table className="visually-hidden">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Amount</th>
          </tr>
        </thead>
        <tbody>
          {data.map((bucket) => (
            <tr key={bucket.key}>
              <td>{formatDay(bucket.date)}</td>
              <td>{format(bucket.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  )
}

/** A ring split by `parts` ([{ value, color: a custom property }]), named by `label` (it shows, the words say). */
export function Ring({ parts, center, label, className = '' }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  let at = 0
  const stops = parts.map((part) => {
    const from = at
    at += total ? (part.value / total) * 100 : 0
    return `var(${part.color}) ${from}% ${at}%`
  })
  return (
    <div
      className={`admin-donut ${className}`.trim()}
      role="img"
      aria-label={label}
      style={{ background: total ? `conic-gradient(${stops.join(', ')})` : undefined }}
    >
      <div className="admin-donut__center">{center}</div>
    </div>
  )
}

/** The ring beside its legend ([{ label, value, color }]); the legend says the numbers. */
export function Donut({ parts, center, label }) {
  const total = parts.reduce((sum, part) => sum + part.value, 0)
  return (
    <div className="admin-donut-wrap">
      <Ring parts={parts} center={center} label={label} />
      <ul className="admin-legend">
        {parts.map((part) => (
          <li key={part.label}>
            <span className="admin-legend__swatch" style={{ background: `var(${part.color})` }} aria-hidden="true" />
            <span>
              {part.label} ({total ? Math.round((part.value / total) * 100) : 0}%)
            </span>
            <strong>{formatPrice(part.value)}</strong>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * A form in a compact centred dialog (Add and Edit Category or Brand, after
 * Cosmic Beauty): Cancel and the submit button sit in its footer; the form's
 * first field takes focus. A successful save closes it (the page decides).
 */
export function FormDialog({ open, onClose, title, formId, submitLabel, firstField, busy = false, busyLabel = 'Saving…', closeDisabled = busy, children }) {
  useEffect(() => {
    if (!open) return undefined
    // After the dialog has opened (it focuses its Close button first).
    const frame = requestAnimationFrame(() => document.getElementById(firstField)?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open, firstField])

  return (
    <Modal
      className="admin-modal admin-form-dialog"
      open={open}
      onClose={onClose}
      title={title}
      actions={
        <>
          <Button variant="secondary" onClick={onClose} disabled={closeDisabled}>
            Cancel
          </Button>
          <Button type="submit" form={formId} loading={busy} loadingText={busyLabel}>
            {submitLabel}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  )
}
