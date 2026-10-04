import { useLayoutEffect } from 'react'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import SiteFooter from '../components/storefront/SiteFooter.jsx'
import SiteHeader from '../components/storefront/SiteHeader.jsx'
import CartProvider from '../cart/CartProvider.jsx'
import { useStoreSettings, useStorefrontCatalog, useWebsiteContent } from '../data/mock-store.js'

function StorefrontLayout() {
  const { products } = useStorefrontCatalog()
  const { enabled: announcementEnabled, text: announcementText } = useWebsiteContent().announcement.values
  const { freeDelivery } = useStoreSettings()
  const { pathname } = useLocation()
  const navigationType = useNavigationType()

  // BrowserRouter does no scroll management, so a link from halfway down Home
  // used to open Shop at that same offset. New pages (push/replace) start at
  // the top, before paint; Back/Forward (POP) keeps the browser's own
  // restoration. Same-page query changes are the Shop page's concern.
  useLayoutEffect(() => {
    if (navigationType !== 'POP') window.scrollTo(0, 0)
  }, [pathname]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <CartProvider products={products}>
      <div className="app-shell storefront-shell" data-layout="storefront">
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        {/* Not sticky: it scrolls away and the header sticks on its own. */}
        {/* It announces the free-delivery promotion, so it ends with it. */}
        {freeDelivery && announcementEnabled && (
          <div className="sf-announcement">
            <p className="container">{announcementText}</p>
          </div>
        )}
        <SiteHeader />
        <main className="container layout-main" id="main">
          <Outlet />
        </main>
        <SiteFooter />
      </div>
    </CartProvider>
  )
}

export default StorefrontLayout
