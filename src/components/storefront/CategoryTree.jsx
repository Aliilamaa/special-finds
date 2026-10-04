import { useId, useState } from 'react'
import { Link } from 'react-router-dom'

// Shared by the header (desktop panel, mobile drawer) and the home page.
// Styles live in storefront-shell.css; callers restyle it by context.

export function ChevronIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M4 6l4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** One category row: the name navigates, the caret only expands children. */
function CategoryNode({ category }) {
  const [open, setOpen] = useState(false)
  const panelId = useId()
  const hasChildren = category.children?.length > 0

  return (
    <li>
      <div className="sf-cat__row">
        <Link className="sf-cat__link" to={`/shop?category=${category.slug}`}>
          {category.name}
        </Link>
        {hasChildren && (
          <button
            className="sf-cat__caret"
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
          >
            <span className="visually-hidden">
              {open ? 'Hide' : 'Show'} {category.name} subcategories
            </span>
            <ChevronIcon />
          </button>
        )}
      </div>
      {hasChildren && (
        <ul className="sf-cat__children" id={panelId} hidden={!open}>
          {category.children.map((child) => (
            <CategoryNode key={child.slug} category={child} />
          ))}
        </ul>
      )}
    </li>
  )
}

function CategoryTree({ categories }) {
  return (
    <ul className="sf-cat">
      {categories.map((category) => (
        <CategoryNode key={category.slug} category={category} />
      ))}
    </ul>
  )
}

export default CategoryTree
