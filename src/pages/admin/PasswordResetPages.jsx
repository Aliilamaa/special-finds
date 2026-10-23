import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import logoUrl from '../../assets/special-finds-logo-dark.png'
import { requestPasswordReset, resetPassword } from '../../api/auth.js'
import { ApiError } from '../../api/client.js'
import Button from '../../components/common/Button.jsx'
import { Input } from '../../components/common/FormControls.jsx'
import './login.css'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function AuthCard({ eyebrow, title, description, children }) {
  return <main className="admin-login"><section className="admin-login__card" aria-labelledby="admin-reset-title">
    <img className="admin-login__logo" src={logoUrl} alt="Special Finds" width="1200" height="286" />
    <div className="admin-login__heading"><p className="eyebrow">{eyebrow}</p><h1 id="admin-reset-title">{title}</h1><p className="text-muted">{description}</p></div>
    {children}
  </section></main>
}

export function ForgotPasswordPage() {
  const [values, setValues] = useState({ email: '', confirm: '' })
  const [errors, setErrors] = useState({})
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)

  async function submit(event) {
    event.preventDefault()
    const email = values.email.trim().toLowerCase()
    const found = {}
    if (!EMAIL.test(email)) found.email = 'Enter a valid email address.'
    if (values.confirm.trim().toLowerCase() !== email) found.confirm = 'The email addresses do not match.'
    setErrors(found)
    if (Object.keys(found).length) return document.getElementById(`reset-${Object.keys(found)[0]}`)?.focus()
    setBusy(true)
    try {
      await requestPasswordReset(email)
      setSent(true)
    } catch (error) {
      setErrors({ form: error instanceof ApiError && error.status === 429 ? 'Too many attempts. Please wait and try again.' : 'Reset could not be requested. Please try again.' })
    } finally { setBusy(false) }
  }

  return <AuthCard eyebrow="Admin security" title="Forgot password" description="Enter the Admin email. For privacy, the confirmation is the same whether or not an address matches the account.">
    {sent ? <div className="admin-login__form"><p className="admin-login__notice" role="status">If this email matches the Admin account, a reset link has been sent. Check the inbox and spam folder.</p><Link to="/admin/login">Return to sign in</Link></div> : <form className="admin-login__form" onSubmit={submit} noValidate>
      <Input id="reset-email" label="Admin email" type="email" autoComplete="email" value={values.email} error={errors.email} onChange={(event) => { setValues({ ...values, email: event.target.value }); setErrors({}) }} required />
      <Input id="reset-confirm" label="Confirm Admin email" type="email" autoComplete="email" value={values.confirm} error={errors.confirm} onChange={(event) => { setValues({ ...values, confirm: event.target.value }); setErrors({}) }} required />
      {errors.form && <p className="admin-login__error" role="alert">{errors.form}</p>}
      <Button type="submit" loading={busy} loadingText="Requesting…">Email reset link</Button>
      <Link to="/admin/login">Return to sign in</Link>
    </form>}
  </AuthCard>
}

export function ResetPasswordPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [values, setValues] = useState({ password: '', confirm: '' })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  async function submit(event) {
    event.preventDefault()
    if (values.password.length < 12) return setError('Use at least 12 characters.')
    if (values.password !== values.confirm) return setError('The passwords do not match.')
    setBusy(true); setError('')
    try { await resetPassword(token, values.password); setDone(true) }
    catch (cause) { setError(cause instanceof ApiError && [400, 422].includes(cause.status) ? 'This reset link is invalid, expired, or already used.' : cause instanceof ApiError && cause.status === 429 ? 'Too many attempts. Please wait a few minutes and try again.' : 'Password could not be reset. Please try again.') }
    finally { setBusy(false) }
  }

  return <AuthCard eyebrow="Admin security" title="Choose a new password" description="The link can be used once and expires after 30 minutes.">
    {done ? <div className="admin-login__form"><p className="admin-login__notice" role="status">Password updated. All previous Admin sessions have been signed out.</p><Link className="button button--primary" to="/admin/login">Sign in</Link></div> : <form className="admin-login__form" onSubmit={submit} noValidate>
      <Input id="new-password" label="New password" type="password" autoComplete="new-password" minLength={12} maxLength={1024} value={values.password} onChange={(event) => { setValues({ ...values, password: event.target.value }); setError('') }} required />
      <Input id="confirm-password" label="Confirm new password" type="password" autoComplete="new-password" minLength={12} maxLength={1024} value={values.confirm} onChange={(event) => { setValues({ ...values, confirm: event.target.value }); setError('') }} required />
      {error && <p className="admin-login__error" role="alert">{error}</p>}
      <Button type="submit" loading={busy} loadingText="Updating…">Update password</Button>
      <Link to="/admin/login">Return to sign in</Link>
    </form>}
  </AuthCard>
}
