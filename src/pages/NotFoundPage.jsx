import { Link } from 'react-router-dom'

function NotFoundPage({ homeTo = '/', homeLabel = 'Return to Special Finds' }) {
  return (
    <section className="page surface stack" aria-labelledby="not-found-title">
      <p className="eyebrow">404</p>
      <h1 id="not-found-title">Page not found</h1>
      <p>The page you requested does not exist.</p>
      <Link to={homeTo}>{homeLabel}</Link>
    </section>
  )
}

export default NotFoundPage
