import { lazy, Suspense } from 'react'
import { Route, Routes } from 'react-router-dom'
import RequireAdmin from './auth/RequireAdmin.jsx'
import AdminLayout from './layouts/AdminLayout.jsx'
import StorefrontLayout from './layouts/StorefrontLayout.jsx'
import { BrandsPage, CategoriesPage, InventoryPage, ProductsPage } from './pages/admin/CatalogPages.jsx'
import { RevenuePage, TransactionsPage } from './pages/admin/FinancePages.jsx'
import OrdersPage from './pages/admin/OrdersPage.jsx'
import OverviewPage from './pages/admin/OverviewPage.jsx'
import ProductEditorPage from './pages/admin/ProductEditorPage.jsx'
import { StoreDetailsPage, WebsiteContentPage } from './pages/admin/SettingsPages.jsx'
import LoginPage from './pages/admin/LoginPage.jsx'
import NotFoundPage from './pages/NotFoundPage.jsx'
import { CheckoutPage, OrderConfirmationPage } from './pages/storefront/CheckoutPage.jsx'
import HomePage from './pages/storefront/HomePage.jsx'
import ProductPage from './pages/storefront/ProductPage.jsx'
import ShopPage from './pages/storefront/ShopPage.jsx'
import TrackOrderPage from './pages/storefront/TrackOrderPage.jsx'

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
        <Route path="*" element={<NotFoundPage />} />
      </Route>

      <Route path="admin/login" element={<LoginPage />} />
      <Route element={<RequireAdmin />}>
        <Route path="admin" element={<AdminLayout />}>
          <Route index element={<OverviewPage />} />
          <Route path="orders" element={<OrdersPage />} />
          <Route path="products" element={<ProductsPage />} />
          <Route path="products/new" element={<ProductEditorPage />} />
          <Route path="products/:id" element={<ProductEditorPage />} />
          <Route path="categories" element={<CategoriesPage />} />
          <Route path="brands" element={<BrandsPage />} />
          <Route path="inventory" element={<InventoryPage />} />
          <Route path="transactions" element={<TransactionsPage />} />
          <Route path="revenue" element={<RevenuePage />} />
          <Route path="store-details" element={<StoreDetailsPage />} />
          <Route path="website-content" element={<WebsiteContentPage />} />
          <Route path="*" element={<NotFoundPage homeTo="/admin" homeLabel="Return to Admin" />} />
        </Route>
      </Route>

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
