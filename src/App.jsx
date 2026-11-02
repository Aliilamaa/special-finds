import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router-dom'
import { LoadingIndicator } from './components/common/Feedback.jsx'
import StorefrontLayout from './layouts/StorefrontLayout.jsx'
import NotFoundPage from './pages/NotFoundPage.jsx'
import { CheckoutPage, OrderConfirmationPage } from './pages/storefront/CheckoutPage.jsx'
import HomePage from './pages/storefront/HomePage.jsx'
import ProductPage from './pages/storefront/ProductPage.jsx'
import ShopPage from './pages/storefront/ShopPage.jsx'
import TrackOrderPage from './pages/storefront/TrackOrderPage.jsx'
import PolicyPage from './pages/storefront/PolicyPage.jsx'

// The Admin is its own chunk: shoppers never download it (about half of the JavaScript).
const AdminApp = lazy(() => import('./AdminApp.jsx'))

const ComponentPreviewPage = import.meta.env.DEV
  ? lazy(() => import('./pages/ComponentPreviewPage.jsx'))
  : null

function App() {
  return (
    <Routes>
      <Route element={<StorefrontLayout />}>
        <Route index element={<HomePage />} />
        <Route path="shop" element={<ShopPage />} />
        <Route path="product/:slug" element={<ProductPage />} />
        <Route path="checkout" element={<CheckoutPage />} />
        <Route path="checkout/confirmation" element={<OrderConfirmationPage />} />
        <Route path="track-order" element={<TrackOrderPage />} />
        <Route path="policies/:slug" element={<PolicyPage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>

      <Route
        path="admin/*"
        element={
          <Suspense fallback={<main className="container layout-main"><LoadingIndicator label="Loading Admin…" /></main>}>
            <AdminApp />
          </Suspense>
        }
      />

      {import.meta.env.DEV && (
        <Route
          path="components"
          element={
            <Suspense
              fallback={
                <main className="container layout-main">Loading components…</main>
              }
            >
              <ComponentPreviewPage />
            </Suspense>
          }
        />
      )}
    </Routes>
  )
}

export default App
