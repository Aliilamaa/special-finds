import { useEffect, useLayoutEffect } from 'react'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import SiteFooter from '../components/storefront/SiteFooter.jsx'
import SiteHeader from '../components/storefront/SiteHeader.jsx'
import CartProvider from '../cart/CartProvider.jsx'
import { loadPublicProducts } from '../api/products.js'
import { loadPublicStorefront, usePublicStorefront } from '../api/store-content.js'

// Public data is shared across routes; Admin mutations invalidate it, and focus refreshes
// changes made in another tab without putting two database reads on every navigation.
function refreshPublicData() {
  loadPublicStorefront({ force: true }).catch(() => {})
  loadPublicProducts({ force: true }).catch(() => {})
}

function StorefrontLayout() {
  const publicStorefront = usePublicStorefront()
  const { pathname } = useLocation()
  const navigationType = useNavigationType()

  // The browser router does no scroll management, so a link from halfway down Home
  // used to open Shop at that same offset. New pages (push/replace) start at
  // the top, before paint; Back/Forward (POP) keeps the browser's own
  // restoration. Same-page query changes are the Shop page's concern.
  useLayoutEffect(() => {
    if (navigationType !== 'POP') window.scrollTo(0, 0)
  }, [pathname]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadPublicStorefront().catch(() => {})
    loadPublicProducts().catch(() => {})
  }, [])

  useEffect(() => {
    window.addEventListener('focus', refreshPublicData)
    return () => window.removeEventListener('focus', refreshPublicData)
  }, [])

  // Public settings enhance the shell; they must never gate shopping. Until
  // they load (or after a failure), the safe fallback is no promotion.
  const announcement = publicStorefront.data?.content.announcementBar

  return (
    <CartProvider>
      <div className="app-shell storefront-shell" data-layout="storefront">
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {/* Not sticky: it scrolls away and the header sticks on its own. */}
        {announcement?.visible && (
          <div className="sf-announcement">
            <div className="sf-announcement__track" aria-label={announcement.text}>
              <span aria-hidden="true">{announcement.text}</span>
              <span aria-hidden="true">{announcement.text}</span>
            </div>
          </div>
        )}
        <SiteHeader />
        <main className={`layout-main${pathname === '/' ? ' layout-main--home' : ' container'}`} id="main">
          <Outlet />
        </main>
        <SiteFooter />
      </div>
    </CartProvider>
  )
}

export default StorefrontLayout
