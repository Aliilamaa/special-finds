import { useEffect, useRef, useState } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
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
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [showPassword, setShowPassword] = useState(false)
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
  // The one redirect after sign-in, so the page the Admin was on (kept when a session expires) wins: a second,
  // programmatic navigation from submit would race this one, and React Router applies its updates as transitions.
  if (status === 'authenticated') return <Navigate to={safeAdminDestination(location.state?.from)} replace />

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
          <div className="field">
            <label className="field__label" htmlFor="admin-password">Password <span aria-hidden="true">*</span></label>
            <div className="admin-password-field">
              <input id="admin-password" className="field__control" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" maxLength={1024} required />
              <button className="admin-password-toggle" type="button" aria-label={showPassword ? 'Hide password' : 'Show password'} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.75"/></svg>
              </button>
            </div>
          </div>
          <Link className="admin-login__forgot" to="/admin/forgot-password">Forgot password?</Link>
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
