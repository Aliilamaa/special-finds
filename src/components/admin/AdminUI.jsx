import { useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Badge from '../common/Badge.jsx'
import Button from '../common/Button.jsx'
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
 * An amount in its money state: collected reads as earned, pending as
 * waiting, not collected is struck through. The row's status pill says the
 * same in words.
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

/** "Edit", named for what it edits ("Edit Bags"): the one row action on Products, Categories and Brands. */
export function EditButton({ name, onClick }) {
  return (
    <Button variant="secondary" className="button--compact admin-edit" onClick={onClick}>
      <Icon name="edit" size={16} />
      Edit<span className="visually-hidden"> {name}</span>
    </Button>
  )
}

/**
 * The three-dot menu: a menu button, then a menu fixed to the viewport
 * (so a scrolling table never clips it). Opening focuses the first item;
 * arrows, Home and End move; Escape closes back to the button; Tab, a click
 * outside, scrolling or resizing close it. Items: { label, icon } plus
 * `onSelect`, `to` (an Admin route) or `href` (a new tab); `danger` sets a
 * destructive item (Delete) in the error ink.
 */
export function RowMenu({ label, items }) {
  const [menu, setMenu] = useState(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const menuId = useId()

  useEffect(() => {
    if (!menu) return undefined
    menuRef.current?.querySelector('[role="menuitem"]')?.focus()
    function close(event) {
      const inside = menuRef.current?.contains(event.target) || triggerRef.current?.contains(event.target)
      if (event.type === 'pointerdown' && inside) return
      setMenu(null)
    }
    document.addEventListener('pointerdown', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('pointerdown', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [menu])

  function toggle() {
    if (menu) {
      setMenu(null)
      return
    }
    const bounds = triggerRef.current.getBoundingClientRect()
    const width = 208
    const height = items.length * 44 + 12
    // Inside a sliding drawer (transformed), the drawer, not the viewport, places a fixed menu.
    const host = triggerRef.current.closest('dialog')
    const origin = host && getComputedStyle(host).transform !== 'none' ? host.getBoundingClientRect() : { left: 0, top: 0 }
    setMenu({
      left: Math.max(8, Math.min(bounds.right - width, window.innerWidth - width - 8)) - origin.left,
      top:
        (bounds.bottom + 4 + height <= window.innerHeight - 8
          ? bounds.bottom + 4
          : Math.max(8, bounds.top - height - 4)) - origin.top,
    })
  }

  function onKeyDown(event) {
    const entries = [...menuRef.current.querySelectorAll('[role="menuitem"]')]
    const index = entries.indexOf(document.activeElement)
    const move = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: entries.length - 1 }[event.key]
    if (move !== undefined) {
      event.preventDefault()
      entries[(move + entries.length) % entries.length].focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      setMenu(null)
      triggerRef.current.focus()
    } else if (event.key === 'Tab') {
      setMenu(null)
    }
  }

  function choose(item) {
    setMenu(null)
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
        aria-expanded={Boolean(menu)}
        aria-controls={menu ? menuId : undefined}
        onClick={toggle}
      >
        <Icon name="more" />
      </button>
      {menu && (
        <div
          ref={menuRef}
          id={menuId}
          className="admin-menu"
          role="menu"
          aria-label={label}
          style={{ left: menu.left, top: menu.top }}
          onKeyDown={onKeyDown}
        >
          {items.map((item) => {
            const content = (
              <>
                <Icon name={item.icon} size={18} />
                {item.label}
              </>
            )
            if (item.to) {
              return (
                <Link key={item.label} className="admin-menu__item" role="menuitem" to={item.to}>
                  {content}
                </Link>
              )
            }
            if (item.href) {
              return (
                <a
                  key={item.label}
                  className="admin-menu__item"
                  role="menuitem"
                  href={item.href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => setMenu(null)}
                >
                  {content}
                  <span className="visually-hidden"> (opens in a new tab)</span>
                </a>
              )
            }
            return (
              <button
                key={item.label}
                className={`admin-menu__item${item.danger ? ' is-danger' : ''}`}
                role="menuitem"
                type="button"
                onClick={() => choose(item)}
              >
                {content}
              </button>
            )
          })}
        </div>
      )}
    </>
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
 * Cosmic Beauty): Cancel (Close once something was saved: a save keeps the
 * dialog open) and the submit button sit in its footer; the form's first
 * field takes focus.
 */
export function FormDialog({ open, onClose, title, formId, submitLabel, firstField, cancelLabel = 'Cancel', children }) {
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
          <Button variant="secondary" onClick={onClose}>
            {cancelLabel}
          </Button>
          <Button type="submit" form={formId}>
            {submitLabel}
          </Button>
        </>
      }
    >
      {children}
    </Modal>
  )
}
