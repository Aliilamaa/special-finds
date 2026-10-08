import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { AdminAuthLoading, AdminAuthUnavailable } from './AuthProvider.jsx'
import { useAuth } from './auth-context.js'

function RequireAdmin() {
  const { status } = useAuth()
  const location = useLocation()
  if (status === 'checking') return <AdminAuthLoading />
  if (status === 'unavailable') return <AdminAuthUnavailable />
  if (status !== 'authenticated') {
    return (
      <Navigate
        to="/admin/login"
        replace
        state={{ from: `${location.pathname}${location.search}${location.hash}` }}
      />
    )
  }
  return <Outlet />
}

export default RequireAdmin
