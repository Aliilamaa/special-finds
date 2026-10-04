import Button from './Button.jsx'

function Pagination({ page, totalPages, onPageChange, disabled = false }) {
  const lastPage = Math.max(1, totalPages)
  const currentPage = Math.min(Math.max(1, page), lastPage)

  return (
    <nav className="pagination" aria-label="Pagination">
      <Button
        variant="secondary"
        disabled={disabled || currentPage === 1}
        onClick={() => onPageChange(currentPage - 1)}
      >
        Previous
      </Button>
      <span aria-live="polite">
        Page <strong>{currentPage}</strong> of <strong>{lastPage}</strong>
      </span>
      <Button
        variant="secondary"
        disabled={disabled || currentPage === lastPage}
        onClick={() => onPageChange(currentPage + 1)}
      >
        Next
      </Button>
    </nav>
  )
}

export default Pagination
