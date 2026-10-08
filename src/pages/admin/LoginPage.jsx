import { useEffect, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import logoUrl from '../../assets/special-finds-logo-dark.png'
import { ApiError } from '../../api/client.js'
import { AdminAuthLoading, AdminAuthUnavailable } from '../../auth/AuthProvider.jsx'
import { useAuth } from '../../auth/auth-context.js'
import { safeAdminDestination } from '../../auth/helpers.js'
import Button from '../../components/common/Button.jsx'
import { Input } from '../../components/common/FormControls.jsx'
import './login.css'

function loginMessage(error) {
  if (error instanceof ApiError && error.status === 401) return 'Invalid username or password.'
  if (error instanceof ApiError && error.status === 429) return 'Too many sign-in attempts. Please wait and try again.'
  if (error instanceof ApiError && error.status === 422) return 'Enter a valid username and password.'
  return 'Sign in is temporarily unavailable. Please try again.'
}

function LoginPage() {
  const { status, notice, signIn } = useAuth()
  const location = useLocation()
  const navigate = useNavigate()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const pendingRef = useRef(false)
  const headingRef = useRef(null)
  const errorRef = useRef(null)
  const noticeRef = useRef(null)

  useEffect(() => {
    ;(notice ? noticeRef.current : headingRef.current)?.focus()
  }, [notice, status])

  useEffect(() => {
    if (error) errorRef.current?.focus()
  }, [error])

  if (status === 'checking') return <AdminAuthLoading />
  if (status === 'unavailable') return <AdminAuthUnavailable />
  if (status === 'authenticated') return <Navigate to="/admin" replace />

  async function submit(event) {
    event.preventDefault()
    if (pendingRef.current) return
    pendingRef.current = true
    const form = event.currentTarget
    const data = new FormData(form)
    setSubmitting(true)
    setError('')
    try {
      await signIn({ username: data.get('username'), password: data.get('password') })
      navigate(safeAdminDestination(location.state?.from), { replace: true })
    } catch (cause) {
      setError(loginMessage(cause))
    } finally {
      pendingRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <main className="admin-login">
      <section className="admin-login__card" aria-labelledby="admin-login-title">
        <img className="admin-login__logo" src={logoUrl} alt="Special Finds" width="1200" height="286" />
        <div className="admin-login__heading">
          <p className="eyebrow">Admin</p>
          <h1 id="admin-login-title" ref={headingRef} tabIndex={-1}>Sign in</h1>
          <p className="text-muted">Use your Admin account to continue.</p>
        </div>
        <form className="admin-login__form" onSubmit={submit} aria-describedby="admin-login-feedback" noValidate>
          <Input
            id="admin-username"
            label="Username"
            name="username"
            type="text"
            autoComplete="username"
            maxLength={32}
            required
          />
          <Input
            id="admin-password"
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
            maxLength={1024}
            required
          />
          <div className="admin-login__feedback" id="admin-login-feedback">
            {notice && !error && (
              <p className="admin-login__notice" ref={noticeRef} role="status" tabIndex={-1}>{notice}</p>
            )}
            {error && (
              <p className="admin-login__error" ref={errorRef} role="alert" tabIndex={-1}>{error}</p>
            )}
          </div>
          <Button className="admin-login__submit" type="submit" loading={submitting} loadingText="Signing in…">
            Sign in
          </Button>
        </form>
      </section>
    </main>
  )
}

export default LoginPage
