import { Link, useLocation, useNavigate } from 'react-router-dom'
import Button from '../common/Button.jsx'
import { ChevronIcon } from './CategoryTree.jsx'
import './back-button.css'

/*
 * Back to wherever the shopper came from (the page keeps its state and
 * scroll, exactly like the browser's Back). When this is the first page
 * opened in the tab, e.g. from an Instagram link, there is nothing to go
 * back to, so it says where it goes instead: the Shop.
 */
function BackButton() {
  const navigate = useNavigate()
  const location = useLocation()

  if (location.key === 'default') {
    return (
      <Link className="button button--secondary back-button" to="/shop">
        <ChevronIcon />
        Back to Shop
      </Link>
    )
  }

  return (
    <Button variant="secondary" className="back-button" onClick={() => navigate(-1)}>
      <ChevronIcon />
      Back
    </Button>
  )
}

export default BackButton
