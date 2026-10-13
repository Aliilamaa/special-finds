import { Route, Routes } from 'react-router-dom'
import { AuthProvider } from './auth/AuthProvider.jsx'
import RequireAdmin from './auth/RequireAdmin.jsx'
import AdminLayout from './layouts/AdminLayout.jsx'
import { BrandsPage, CategoriesPage, InventoryPage, ProductsPage } from './pages/admin/CatalogPages.jsx'
import { RevenuePage, TransactionsPage } from './pages/admin/FinancePages.jsx'
import LoginPage from './pages/admin/LoginPage.jsx'
import { ForgotPasswordPage, ResetPasswordPage } from './pages/admin/PasswordResetPages.jsx'
import OrdersPage from './pages/admin/OrdersPage.jsx'
import OverviewPage from './pages/admin/OverviewPage.jsx'
import ProductEditorPage from './pages/admin/ProductEditorPage.jsx'
import { AccountSecurityPage, StoreDetailsPage, WebsiteContentPage } from './pages/admin/SettingsPages.jsx'
import NotFoundPage from './pages/NotFoundPage.jsx'

/**
 * Everything Admin (/admin/*), loaded as one chunk with its CSS on the first Admin visit:
 * shoppers never download it, and the session check (/auth/me) runs only here.
 */
function AdminApp() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="login" element={<LoginPage />} />
        <Route path="forgot-password" element={<ForgotPasswordPage />} />
        <Route path="reset-password" element={<ResetPasswordPage />} />
        <Route element={<RequireAdmin />}>
          <Route element={<AdminLayout />}>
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
            <Route path="account-security" element={<AccountSecurityPage />} />
            <Route path="*" element={<NotFoundPage homeTo="/admin" homeLabel="Return to Admin" />} />
          </Route>
        </Route>
      </Routes>
    </AuthProvider>
  )
}

export default AdminApp
