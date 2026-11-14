import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ApiError } from '../../api/client.js'
import { getAdminAccount, putAdminAccount } from '../../api/auth.js'
import { useAuth } from '../../auth/auth-context.js'
import {
  POLICIES,
  getStoreDetails,
  getWebsiteContent,
  postWebsiteContent,
  putHomepagePictures,
  putStoreDetails,
} from '../../api/store-content.js'
import { uploadMedia } from '../../api/media.js'
import { Card, FormDialog, PageHeading } from '../../components/admin/AdminUI.jsx'
import { Icon } from '../../components/admin/AdminIcons.jsx'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import { Skeleton } from '../../components/common/Feedback.jsx'
import { ConfirmDialog } from '../../components/common/Overlays.jsx'
import { Input, Toggle } from '../../components/common/FormControls.jsx'
import { formatDateTime } from '../../components/admin/admin-helpers.js'
import { showToast } from '../../data/mock-store.js'
import { normalizeLebanesePhone } from '../../orders/orders.js'
import { centsToDollarInput, dollarInputToCents } from '../../utils/money-input.js'

// Settings, after Cosmic Beauty's admin structure: Store
// Details is one stacked form in titled groups; Website Content is a tabbed
// editor (announcement bar and policies) where each section saves as
// its next version. Both sit in one
// centred settings surface (admin-page--narrow). PostgreSQL-backed saves
// a save keeps the page (and tab) where it is, and the shared toast confirms.

const optional = (label) => (
  <>
    {label} <span className="field__optional">(optional)</span>
  </>
)

const ADMIN_USERNAME = /^[A-Za-z0-9_-]{3,32}$/

// The current-password refusals that belong in the step-up dialog itself; anything else is the page's to show.
const isStepUpRefusal = (error) => error instanceof ApiError && (error.code === 'current_password_invalid' || error.status === 429)

function stepUpMessage(error) {
  if (error.status !== 429) return 'The current password is incorrect.'
  const minutes = Math.ceil(Number(error.retryAfter) / 60)
  return Number.isFinite(minutes) && minutes > 0
    ? `Too many password attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`
    : 'Too many password attempts. Try again later.'
}

/**
 * Asks for the current password before a sensitive change is saved (security sweep R05). `onConfirm(password)`
 * saves; it rethrows only a step-up refusal (wrong password, too many attempts), which stays in this dialog.
 */
function StepUpDialog({ open, title, description, submitLabel, onCancel, onConfirm }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // The typed password never outlives the dialog: cleared on cancel and on every outcome.
  const clear = () => { setPassword(''); setError('') }

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    if (!password) {
      setError('Enter your current password.')
      document.getElementById('step-up-password')?.focus()
      return
    }
    setBusy(true)
    try {
      await onConfirm(password)
      clear()
    } catch (failure) {
      if (!isStepUpRefusal(failure)) throw failure
      setPassword('')
      setError(stepUpMessage(failure))
      document.getElementById('step-up-password')?.focus()
    } finally {
      setBusy(false)
    }
  }

  return (
    <FormDialog open={open} onClose={() => { clear(); onCancel() }} title={title} formId="step-up-form" submitLabel={submitLabel} firstField="step-up-password" busy={busy}>
      <form id="step-up-form" className="admin-fields" onSubmit={submit} noValidate aria-busy={busy || undefined}>
        <p className="admin-hint">{description}</p>
        <Input
          id="step-up-password"
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={password}
          error={error}
          disabled={busy}
          onChange={(event) => { setPassword(event.target.value); setError('') }}
          required
        />
      </form>
    </FormDialog>
  )
}

export function AccountSecurityPage() {
  const { updateIdentity, signOutEverywhere } = useAuth()
  const [state, setState] = useState({ status: 'loading', admin: null })
  const [values, setValues] = useState({ username: '', email: '' })
  const [errors, setErrors] = useState({})
  const [confirming, setConfirming] = useState(false)
  const [signingOut, setSigningOut] = useState({ open: false, busy: false })

  useEffect(() => {
    const controller = new AbortController()
    getAdminAccount({ signal: controller.signal }).then((admin) => {
      setState({ status: 'ready', admin })
      setValues({ username: admin.username, email: admin.email })
    }, (error) => error.name !== 'AbortError' && setState({ status: 'error', admin: null }))
    return () => controller.abort()
  }, [])

  function save(event) {
    event.preventDefault()
    const found = {}
    if (!ADMIN_USERNAME.test(values.username.trim())) found.username = 'Use 3 to 32 letters, numbers, underscores, or hyphens.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) found.email = 'Enter a valid email address.'
    setErrors(found)
    if (Object.keys(found).length) return document.getElementById(`account-${Object.keys(found)[0]}`)?.focus()
    const { admin } = state
    if (values.username.trim().toLowerCase() === admin.username && values.email.trim().toLowerCase() === admin.email.toLowerCase()) {
      showToast('No changes to save.')
      return
    }
    setConfirming(true)
  }

  async function confirmSave(currentPassword) {
    try {
      const admin = await putAdminAccount({ username: values.username.trim(), email: values.email.trim(), currentPassword })
      setConfirming(false)
      setState({ status: 'ready', admin })
      setValues({ username: admin.username, email: admin.email })
      updateIdentity(admin)
      showToast('Account details saved. Other devices were signed out.')
    } catch (error) {
      if (isStepUpRefusal(error)) throw error
      setConfirming(false)
      if (error instanceof ApiError && error.fields) {
        setErrors(error.fields)
        const first = Object.keys(error.fields)[0]
        document.getElementById(`account-${first}`)?.focus()
      } else setErrors({ form: error instanceof ApiError ? error.message : 'Account details could not be saved. Try again.' })
    }
  }

  async function signOutAll() {
    setSigningOut({ open: true, busy: true })
    try {
      await signOutEverywhere() // the session ends with it; the login page takes over
    } catch {
      setSigningOut({ open: false, busy: false })
      showToast('Could not sign out of every device. Try again.', 'error')
    }
  }

  if (state.status === 'loading') return <SettingsSkeleton page="Account & Security" description="Manage the one Admin account." />
  if (state.status === 'error') return <SettingsLoadError page="Account & Security" retry={() => window.location.reload()} />
  return <div className="admin-page admin-page--narrow">
    <PageHeading title="Account & Security" description="Manage the username and email for this Admin account." />
    <Card className="admin-settings">
      <form className="admin-settings__form" onSubmit={save} noValidate aria-busy={confirming || undefined}>
        <fieldset className="admin-settings__group">
          <legend>Account details</legend>
          <Input id="account-username" label="Username" value={values.username} maxLength={32} autoComplete="username" error={errors.username} onChange={(event) => { setValues({ ...values, username: event.target.value }); setErrors({}) }} required />
          <Input id="account-email" label="Admin email" type="email" value={values.email} maxLength={254} autoComplete="email" error={errors.email} helperText="Saving a change asks for your current password, signs out your other devices and notifies the previous email." onChange={(event) => { setValues({ ...values, email: event.target.value }); setErrors({}) }} required />
        </fieldset>
        {errors.form && <p className="field__message field__message--error" role="alert">{errors.form}</p>}
        <div className="admin-settings__actions"><Button type="submit">Save Changes</Button></div>
      </form>
      <section className="admin-security-note" aria-labelledby="admin-password-title">
        <h2 className="type-title" id="admin-password-title">Password security</h2>
        <p>Password changes are not made on this page. Use the secure email reset flow; each link expires and works once.</p>
        <Link to="/admin/forgot-password">Reset password by email</Link>
      </section>
      <section className="admin-security-note" aria-labelledby="admin-sessions-title">
        <h2 className="type-title" id="admin-sessions-title">Signed-in devices</h2>
        <p>If a phone or computer was lost, or you signed in somewhere you no longer use, sign out everywhere. Every device, this one included, will need to sign in again.</p>
        <Button variant="secondary" className="admin-security-note__action" onClick={() => setSigningOut({ open: true, busy: false })}>Sign out of all devices</Button>
      </section>
    </Card>
    <StepUpDialog
      open={confirming}
      title="Confirm account changes"
      description="Enter your current password to change the username or Admin email."
      submitLabel="Save Changes"
      onCancel={() => setConfirming(false)}
      onConfirm={confirmSave}
    />
    <ConfirmDialog
      open={signingOut.open}
      title="Sign out of all devices?"
      message="Every device signed in to this Admin, this one included, will need to sign in again."
      confirmLabel="Sign out everywhere"
      danger
      busy={signingOut.busy}
      onCancel={() => setSigningOut({ open: false, busy: false })}
      onConfirm={signOutAll}
    />
  </div>
}

/**
 * Form state for a settings form. `check` returns errors keyed by field id,
 * in page order. Errors appear on the first save, then follow every edit;
 * a failed save focuses the first problem.
 */
function useSettingsForm(initial, check) {
  const [values, setValues] = useState(initial)
  const [errors, setErrors] = useState({})
  const [attempted, setAttempted] = useState(false)

  function set(key, value) {
    const next = { ...values, [key]: value }
    setValues(next)
    if (attempted) setErrors(check(next))
  }

  /** True when the form can save; otherwise the first problem takes focus. */
  function validate() {
    const found = check(values)
    setErrors(found)
    setAttempted(true)
    const first = Object.keys(found)[0]
    if (first) document.getElementById(first)?.focus()
    return !first
  }

  function applyErrors(found) {
    setErrors(found)
    setAttempted(true)
    const first = Object.keys(found)[0]
    if (first) document.getElementById(first)?.focus()
  }

  function accept(next) {
    setValues(next)
    setErrors({})
    setAttempted(false)
  }

  return { values, errors, set, validate, applyErrors, accept }
}

function SettingsSkeleton({ page, description, content = false }) {
  return (
    <div
      className={`admin-page admin-page--narrow${content ? ' admin-page--content' : ''}`}
      aria-busy="true"
    >
      <PageHeading title={page} description={description} />
      <Card className="admin-settings admin-settings--loading">
        <span className="visually-hidden" role="status">Loading {page}</span>
        <Skeleton />
        <Skeleton />
        <Skeleton variant="block" />
        <Skeleton />
      </Card>
    </div>
  )
}

function SettingsLoadError({ page, retry }) {
  return (
    <div className="admin-page admin-page--narrow">
      <PageHeading title={page} description={`${page} could not be loaded.`} />
      <Card className="admin-settings admin-settings--load-error">
        <p role="alert">Check your connection, then try again.</p>
        <Button onClick={retry}>Try again</Button>
      </Card>
    </div>
  )
}

// Store Details ----------------------------------------------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const INSTAGRAM = /^https:\/\/(www\.)?instagram\.com\/[\w./-]*$/
const AMOUNT = /^\d{1,3}(\.\d{1,2})?$/

function emailError(value, missing) {
  if (!value.trim()) return missing
  return EMAIL.test(value.trim()) ? undefined : 'Enter an email address like orders@example.com.'
}

const feeError = (value) =>
  value.trim() && !AMOUNT.test(value.trim()) ? 'Enter an amount in US dollars, like 3 or 3.50.' : undefined

function storeErrors(values) {
  const errors = {
    'store-support-email': emailError(values.supportEmail, 'Enter the customer-support email.'),
    'store-phone': !values.businessPhone.trim()
      ? 'Enter the business phone.'
      : normalizeLebanesePhone(values.businessPhone)
        ? undefined
        : 'Enter a Lebanese number, like +961 70 123 456 or 03 123 456.',
    'store-instagram':
      values.instagramUrl.trim() && !INSTAGRAM.test(values.instagramUrl.trim())
        ? 'Enter an Instagram link, like https://www.instagram.com/yourhandle.'
        : undefined,
    'store-order-email': emailError(values.orderEmail, 'Enter the email that receives new orders.'),
    'store-fee-inside': feeError(values.deliveryFeeInside),
    'store-fee-outside': feeError(values.deliveryFeeOutside),
  }
  return Object.fromEntries(Object.entries(errors).filter(([, message]) => message))
}

export function StoreDetailsPage() {
  const [state, setState] = useState({ loading: true, value: null, error: false })
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    getStoreDetails({ signal: controller.signal })
      .then((value) => setState({ loading: false, value, error: false }))
      .catch((error) => {
        if (error.name !== 'AbortError') setState({ loading: false, value: null, error: true })
      })
    return () => controller.abort()
  }, [attempt])

  if (state.loading) {
    return (
      <SettingsSkeleton
        page="Store Details"
        description="How customers reach the store, where new orders are announced, and what delivery costs."
      />
    )
  }
  if (state.error) {
    return (
      <SettingsLoadError
        page="Store Details"
        retry={() => {
          setState({ loading: true, value: null, error: false })
          setAttempt((value) => value + 1)
        }}
      />
    )
  }
  return <StoreDetailsForm initial={state.value} />
}

function storeDetailsFormValues(details) {
  return {
    supportEmail: details.supportEmail ?? '',
    businessPhone: details.businessPhone ?? '',
    instagramUrl: details.instagramUrl ?? '',
    orderEmail: details.orderNotificationEmail ?? '',
    freeDelivery: details.freeDelivery,
    deliveryFeeInside: centsToDollarInput(details.deliveryFeeInsideCents),
    deliveryFeeOutside: centsToDollarInput(details.deliveryFeeOutsideCents),
  }
}

function storeDetailsPayload(values) {
  return {
    supportEmail: values.supportEmail.trim(),
    businessPhone: normalizeLebanesePhone(values.businessPhone),
    instagramUrl: values.instagramUrl.trim() || null,
    orderNotificationEmail: values.orderEmail.trim() || null,
    freeDelivery: values.freeDelivery,
    deliveryFeeInsideCents: values.deliveryFeeInside.trim() ? dollarInputToCents(values.deliveryFeeInside) : null,
    deliveryFeeOutsideCents: values.deliveryFeeOutside.trim() ? dollarInputToCents(values.deliveryFeeOutside) : null,
  }
}

const STORE_SERVER_FIELDS = {
  supportEmail: 'store-support-email',
  businessPhone: 'store-phone',
  instagramUrl: 'store-instagram',
  orderNotificationEmail: 'store-order-email',
  freeDelivery: 'store-free-delivery',
  deliveryFeeInsideCents: 'store-fee-inside',
  deliveryFeeOutsideCents: 'store-fee-outside',
}

function StoreDetailsForm({ initial }) {
  const form = useSettingsForm(storeDetailsFormValues(initial), storeErrors)
  const { values, errors } = form
  const [saving, setSaving] = useState(false)
  // The saved new-order email: changing it needs the current password (security sweep R05).
  const [savedOrderEmail, setSavedOrderEmail] = useState(initial.orderNotificationEmail ?? null)
  const [stepUp, setStepUp] = useState(null)
  const field = (key, id) => ({
    id,
    value: values[key],
    error: errors[id],
    disabled: saving,
    onChange: (event) => form.set(key, event.target.value),
  })

  function normalizeFee(key) {
    const cents = dollarInputToCents(values[key])
    if (cents != null) form.set(key, centsToDollarInput(cents))
  }

  function save(event) {
    event.preventDefault()
    if (saving) return
    if (!form.validate()) return
    const payload = storeDetailsPayload(values)
    if (payload.orderNotificationEmail !== savedOrderEmail) setStepUp(payload)
    else void persist(payload)
  }

  async function persist(payload, currentPassword) {
    setSaving(true)
    try {
      const saved = await putStoreDetails(currentPassword ? { ...payload, currentPassword } : payload)
      setStepUp(null)
      setSavedOrderEmail(saved.orderNotificationEmail ?? null)
      form.accept(storeDetailsFormValues(saved))
      showToast(currentPassword ? 'Store details saved. Other devices were signed out.' : 'Store details saved.')
    } catch (error) {
      if (currentPassword && isStepUpRefusal(error)) throw error
      setStepUp(null)
      if (error instanceof ApiError && error.fields) {
        form.applyErrors(Object.fromEntries(
          Object.entries(error.fields).map(([key, message]) => [STORE_SERVER_FIELDS[key] ?? key, message]),
        ))
      }
      showToast(error instanceof ApiError && error.status === 409 ? error.message : 'Store details could not be saved.', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="admin-page admin-page--narrow">
      <PageHeading
        title="Store Details"
        description="How customers reach the store, where new orders are announced, and what delivery costs."
      />

      <Card className="admin-settings">
        <form className="admin-settings__form" onSubmit={save} noValidate aria-busy={saving || undefined}>
          <fieldset className="admin-settings__group">
            <legend className="type-title">Contact</legend>
            <Input
              {...field('supportEmail', 'store-support-email')}
              label="Customer-support email"
              type="email"
              autoComplete="email"
              helperText="Where customers write with questions about an order."
              required
            />
            <Input
              {...field('businessPhone', 'store-phone')}
              label="Business phone (E.164)"
              type="tel"
              autoComplete="tel"
              placeholder="+961…"
              helperText="A Lebanese number. It is saved in international form, like +96170123456."
              required
            />
            <Input
              {...field('instagramUrl', 'store-instagram')}
              label={optional('Instagram link')}
              type="url"
              helperText="Opens from DM Us Now. The current link is a placeholder until the store’s handle is set."
            />
          </fieldset>

          <fieldset className="admin-settings__group">
            <legend className="type-title">Orders</legend>
            <Input
              {...field('orderEmail', 'store-order-email')}
              label="New-order notification email"
              type="email"
              helperText="Receives an email for every new order, beside the bell in Admin. Changing it asks for your current password and notifies the previous address."
              required
            />
          </fieldset>

          <fieldset className="admin-settings__group">
            <legend className="type-title">Delivery</legend>
            <Toggle
              id="store-free-delivery"
              checked={values.freeDelivery}
              disabled={saving}
              onChange={(event) => form.set('freeDelivery', event.target.checked)}
              label="Free delivery for the first month"
              description="While on, delivery is Free everywhere at checkout, inside and outside Beirut."
            />
            <div className="admin-fields admin-fields--two">
              <Input
                {...field('deliveryFeeInside', 'store-fee-inside')}
                label={optional('Inside Beirut delivery fee (USD)')}
                inputMode="decimal"
                placeholder="e.g. 3"
                helperText="Enter 3.50 for $3.50, or leave blank if it will be confirmed later."
                onBlur={() => normalizeFee('deliveryFeeInside')}
              />
              <Input
                {...field('deliveryFeeOutside', 'store-fee-outside')}
                label={optional('Outside Beirut delivery fee (USD)')}
                inputMode="decimal"
                placeholder="e.g. 5"
                helperText="Enter 5.00 for $5.00, or leave blank if it will be confirmed later."
                onBlur={() => normalizeFee('deliveryFeeOutside')}
              />
            </div>
            <p className="admin-hint">
              {values.freeDelivery
                ? 'Charged once free delivery ends: the shopper picks Inside or Outside Beirut at checkout and pays that zone’s fee.'
                : 'The shopper picks Inside or Outside Beirut at checkout and pays that zone’s fee.'}{' '}
              A zone left empty shows “To be confirmed”. Placed orders keep the fee they were charged.
            </p>
          </fieldset>

          <div className="admin-settings__actions">
            <Button type="submit" loading={saving && !stepUp} loadingText="Saving…">Save Changes</Button>
          </div>
        </form>
      </Card>
      <StepUpDialog
        open={Boolean(stepUp)}
        title="Confirm the new-order email"
        description="Enter your current password to change where new orders are announced. Your other devices will be signed out."
        submitLabel="Save Changes"
        onCancel={() => setStepUp(null)}
        onConfirm={(currentPassword) => persist(stepUp, currentPassword)}
      />
    </div>
  )
}

// Website Content ------------------------------------------------------------------------

/**
 * Only what Website Content still edits: the announcement bar and the policies.
 * Every other storefront word is fixed (STOREFRONT_COPY),
 * and product picks (Best Seller, KD Recommendation) live in each product.
 */
const BARS = {
  announcement: {
    contentKey: 'announcementBar',
    section: 'announcement_bar',
    toggle: 'Show the announcement bar',
    description: 'Appears on the storefront whenever this is enabled, independently of delivery fees.',
    label: 'Announcement text',
    max: 80,
    helper: 'One short storefront announcement.',
    missing: 'Enter the announcement text, or turn the bar off.',
  },
}

const TABS = [
  { key: 'announcement', label: 'Announcement bar' },
  { key: 'homepage-pictures', label: 'Homepage Pictures' },
  { key: 'policies', label: 'Policies' },
]

function HomepagePicturesSection({ saved = [], onSaved }) {
  const [pictures, setPictures] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const dirty = JSON.stringify(pictures.map(({ mediaId, alt }) => ({ mediaId, alt }))) !== JSON.stringify(saved.map(({ mediaId, alt }) => ({ mediaId, alt })))

  async function upload(event) {
    const files = [...event.target.files]
    event.target.value = ''
    if (!files.length) return
    if (pictures.length + files.length > 10) { setError('Choose up to 10 homepage pictures.'); return }
    setBusy(true); setError('')
    try {
      const uploaded = await Promise.all(files.map((file) => uploadMedia(file).then(({ media }) => media)))
      setPictures((current) => [...current, ...uploaded.map((media) => ({ mediaId: media.id, url: media.url, alt: '' }))])
    } catch (failure) {
      setError(failure.message || 'The picture could not be uploaded. Try again.')
    } finally { setBusy(false) }
  }

  function move(index, offset) {
    setPictures((current) => {
      const next = [...current]
      ;[next[index], next[index + offset]] = [next[index + offset], next[index]]
      return next
    })
  }

  async function save(event) {
    event.preventDefault()
    if (busy) return
    if (pictures.some(({ alt }) => !alt.trim())) { setError('Add alternative text for every picture.'); return }
    setBusy(true); setError('')
    try {
      const current = await putHomepagePictures(pictures.map(({ mediaId, alt }) => ({ mediaId, alt: alt.trim() })))
      setPictures(current); onSaved(current); showToast('Homepage pictures saved.')
    } catch (failure) {
      setError(failure.message || 'Homepage pictures could not be saved. Your changes are still here.')
    } finally { setBusy(false) }
  }

  return <form className="admin-settings__form" onSubmit={save} aria-busy={busy || undefined}>
    <p className="admin-hint">Pictures rotate on the homepage in this order. Product, portrait, and landscape photos are supported.</p>
    <label className="field__label" htmlFor="homepage-pictures-upload">Add pictures</label>
    <input id="homepage-pictures-upload" className="field__control" type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy || pictures.length >= 10} onChange={upload} />
    {pictures.length === 0 ? <p className="pe-empty">No homepage pictures yet.</p> : <ol className="homepage-pictures">
      {pictures.map((picture, index) => <li className="homepage-pictures__item" key={picture.mediaId}>
        <div className="homepage-pictures__preview">
          <img src={picture.url} alt="" />
          <span>{String(index + 1).padStart(2, '0')}</span>
        </div>
        <div className="homepage-pictures__details">
          <p>Picture {index + 1}</p>
          <Input label={`Picture ${index + 1} alternative text`} value={picture.alt} maxLength={120} disabled={busy} onChange={(event) => setPictures((current) => current.map((item, i) => i === index ? { ...item, alt: event.target.value } : item))} />
        </div>
        <div className="homepage-pictures__actions">
          <button className="homepage-pictures__action" type="button" aria-label={`Move picture ${index + 1} up`} title="Move up" disabled={busy || index === 0} onClick={() => move(index, -1)}><Icon name="up" size={16} /></button>
          <button className="homepage-pictures__action" type="button" aria-label={`Move picture ${index + 1} down`} title="Move down" disabled={busy || index === pictures.length - 1} onClick={() => move(index, 1)}><Icon name="down" size={16} /></button>
          <button className="homepage-pictures__action is-danger" type="button" aria-label={`Remove picture ${index + 1}`} title="Remove" disabled={busy} onClick={() => setPictures((current) => current.filter((_, i) => i !== index))}><Icon name="trash" size={16} /></button>
        </div>
      </li>)}
    </ol>}
    {error && <p className="field__message field__message--error" role="alert">{error}</p>}
    <div className="admin-settings__actions"><Button type="submit" disabled={!dirty || busy} loading={busy} loadingText="Saving…">Save Pictures</Button></div>
  </form>
}

/** "Current version: 2 · Last saved 2 October 2026, 2:43 PM", or that nothing is out yet. */
function VersionLine({ saved, dirty, never = 'Not saved yet' }) {
  return (
    <div className="admin-version" aria-live="polite">
      <p>
        {saved.version ? (
          <>
            Current version: {saved.version} · Last saved <time dateTime={saved.publishedAt}>{formatDateTime(saved.publishedAt)}</time>
          </>
        ) : (
          never
        )}
      </p>
      {dirty && <Badge tone="warning">Unsaved changes</Badge>}
    </div>
  )
}

/** A labelled text field with (required) or (optional), a hint, its character count and its error. */
function ContentField({ id, label, value, max, helper, required, error, multiline, disabled, onChange }) {
  const Control = multiline ? 'textarea' : 'input'
  const describedBy = [helper && `${id}-hint`, `${id}-count`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {label} <span className="field__optional">{required ? '(required)' : '(optional)'}</span>
      </label>
      <Control
        id={id}
        className={`field__control${multiline ? ' field__textarea admin-textarea' : ''}`}
        value={value}
        maxLength={max}
        rows={multiline ? 10 : undefined}
        required={required}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      {helper && (
        <span id={`${id}-hint`} className="field__message">
          {helper}
        </span>
      )}
      <span id={`${id}-count`} className="admin-counter">
        {value.length} / {max} characters
      </span>
      {error && (
        <span id={`${id}-error`} className="field__message field__message--error">
          {error}
        </span>
      )}
    </div>
  )
}

/** The announcement bar: on/off and one line, saved as its next version. */
function BarSection({ name, saved, onSaved }) {
  const bar = BARS[name]
  const textId = `content-${name}-text`
  const form = useSettingsForm(
    { enabled: saved.isEnabled, text: saved.text },
    (values) => (values.enabled && !values.text.trim() ? { [textId]: bar.missing } : {}),
  )
  const [saving, setSaving] = useState(false)
  const dirty = form.values.enabled !== saved.isEnabled || form.values.text !== saved.text

  async function save(event) {
    event.preventDefault()
    if (saving) return
    if (!form.validate()) return
    setSaving(true)
    try {
      const current = await postWebsiteContent(bar.section, {
        isEnabled: form.values.enabled,
        text: form.values.text.trim(),
      })
      form.accept({ enabled: current.isEnabled, text: current.text })
      onSaved(current)
      showToast('Website content saved.')
    } catch (error) {
      if (error instanceof ApiError && error.fields) {
        form.applyErrors(Object.fromEntries(
          Object.entries(error.fields).map(([key, message]) => [
            key === 'text' ? textId : key === 'isEnabled' ? `content-${name}-enabled` : key,
            message,
          ]),
        ))
      }
      showToast('Website content could not be saved.', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <VersionLine saved={saved} dirty={dirty} />
      <form className="admin-settings__form" onSubmit={save} noValidate aria-busy={saving || undefined}>
        <Toggle
          id={`content-${name}-enabled`}
          checked={form.values.enabled}
          disabled={saving}
          onChange={(event) => form.set('enabled', event.target.checked)}
          label={bar.toggle}
          description={bar.description}
        />
        <ContentField
          id={textId}
          label={bar.label}
          value={form.values.text}
          max={bar.max}
          helper={bar.helper}
          required={form.values.enabled}
          disabled={saving}
          error={form.errors[textId]}
          onChange={(value) => form.set('text', value)}
        />
        <div className="admin-settings__actions">
          <Button type="submit" loading={saving} loadingText="Saving…">Save Changes</Button>
        </div>
      </form>
    </>
  )
}

/** One policy's next version: title and body, both required; Publish makes it the current version. */
function PolicySection({ policy, saved, onSaved }) {
  const titleId = `content-${policy.key}-title`
  const bodyId = `content-${policy.key}-body`
  const form = useSettingsForm({ title: saved.title, body: saved.body }, (values) => {
    const errors = {}
    if (!values.title.trim()) errors[titleId] = 'Enter the policy title.'
    if (!values.body.trim()) errors[bodyId] = 'Write the policy before publishing it.'
    return errors
  })
  const [saving, setSaving] = useState(false)
  const dirty = form.values.title !== saved.title || form.values.body !== saved.body

  async function publish(event) {
    event.preventDefault()
    if (saving) return
    if (!form.validate()) return
    setSaving(true)
    try {
      const current = await postWebsiteContent(policy.section, {
        title: form.values.title.trim(),
        body: form.values.body.trim(),
      })
      form.accept({ title: current.title, body: current.body })
      onSaved(current)
      showToast('Policy published.')
    } catch (error) {
      if (error instanceof ApiError && error.fields) {
        form.applyErrors(Object.fromEntries(
          Object.entries(error.fields).map(([key, message]) => [key === 'title' ? titleId : bodyId, message]),
        ))
      }
      showToast('Policy could not be published.', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <VersionLine saved={saved} dirty={dirty} never="Not published yet" />
      <p className="admin-policy__draft">Edit the policy below; publishing makes it current immediately.</p>
      <form className="admin-settings__form" onSubmit={publish} noValidate aria-busy={saving || undefined}>
        <ContentField
          id={titleId}
          label="Title"
          value={form.values.title}
          max={120}
          required
          disabled={saving}
          error={form.errors[titleId]}
          onChange={(value) => form.set('title', value)}
        />
        <ContentField
          id={bodyId}
          label="Body"
          value={form.values.body}
          max={20000}
          multiline
          required
          disabled={saving}
          error={form.errors[bodyId]}
          onChange={(value) => form.set('body', value)}
        />
        <div className="admin-settings__actions admin-policy__actions">
          <Button type="submit" className="admin-policy__publish" loading={saving} loadingText="Publishing…">
            Publish new version
          </Button>
        </div>
      </form>
    </>
  )
}

/** Arrows (left/right, or up/down when vertical), Home and End move between tabs and select them. */
function tabKeyDown(event, index, count, select, nodes, vertical = false) {
  const keys = vertical ? { ArrowDown: index + 1, ArrowUp: index - 1 } : { ArrowRight: index + 1, ArrowLeft: index - 1 }
  const to = { ...keys, Home: 0, End: count - 1 }[event.key]
  if (to === undefined) return
  event.preventDefault()
  const next = (to + count) % count
  select(next)
  nodes[next].focus()
}

/** The policy list beside the selected policy's editor; drafts survive switching (panels hide, not unmount). */
function Policies({ content, onSaved }) {
  const [active, setActive] = useState(0)
  const tabs = useRef([])
  return (
    <div className="admin-policies">
      <div className="admin-policies__list" role="tablist" aria-orientation="vertical" aria-label="Policies">
        {POLICIES.map((policy, index) => (
          <button
            key={policy.key}
            ref={(node) => {
              tabs.current[index] = node
            }}
            className="admin-policies__tab"
            type="button"
            role="tab"
            id={`policy-tab-${policy.key}`}
            aria-controls={`policy-panel-${policy.key}`}
            aria-selected={active === index}
            tabIndex={active === index ? 0 : -1}
            onClick={() => setActive(index)}
            onKeyDown={(event) => tabKeyDown(event, index, POLICIES.length, setActive, tabs.current, true)}
          >
            {policy.name}
          </button>
        ))}
      </div>
      {POLICIES.map((policy, index) => (
        <section
          key={policy.key}
          className="admin-policies__panel"
          id={`policy-panel-${policy.key}`}
          role="tabpanel"
          aria-labelledby={`policy-tab-${policy.key}`}
          hidden={active !== index}
        >
          <PolicySection policy={policy} saved={content[policy.key]} onSaved={(saved) => onSaved(policy.key, saved)} />
        </section>
      ))}
    </div>
  )
}

export function WebsiteContentPage() {
  const [state, setState] = useState({ loading: true, content: null, error: false })
  const [attempt, setAttempt] = useState(0)
  const [active, setActive] = useState(0)
  const tabs = useRef([])

  useEffect(() => {
    const controller = new AbortController()
    getWebsiteContent({ signal: controller.signal })
      .then((content) => setState({ loading: false, content, error: false }))
      .catch((error) => {
        if (error.name !== 'AbortError') setState({ loading: false, content: null, error: true })
      })
    return () => controller.abort()
  }, [attempt])

  if (state.loading) {
    return (
      <SettingsSkeleton
        page="Website Content"
        description="Manage homepage pictures, the announcement bar, and published policies."
        content
      />
    )
  }
  if (state.error) {
    return (
      <SettingsLoadError
        page="Website Content"
        retry={() => {
          setState({ loading: true, content: null, error: false })
          setAttempt((value) => value + 1)
        }}
      />
    )
  }

  const content = state.content
  const saveBar = (name, saved) => setState((current) => ({
    ...current,
    content: { ...current.content, [BARS[name].contentKey]: saved },
  }))
  const savePolicy = (key, saved) => setState((current) => ({
    ...current,
    content: {
      ...current.content,
      policies: { ...current.content.policies, [key]: saved },
    },
  }))

  return (
    <div className="admin-page admin-page--narrow admin-page--content">
      <PageHeading
        title="Website Content"
        description="Manage homepage pictures, the announcement bar, and published policies."
      />

      <Card className="admin-settings">
        <div className="admin-tabs" role="tablist" aria-label="Website Content sections">
          {TABS.map((tab, index) => (
            <button
              key={tab.key}
              ref={(node) => {
                tabs.current[index] = node
              }}
              className="admin-tab"
              type="button"
              role="tab"
              id={`content-tab-${tab.key}`}
              aria-controls={`content-panel-${tab.key}`}
              aria-selected={active === index}
              tabIndex={active === index ? 0 : -1}
              onClick={() => setActive(index)}
              onKeyDown={(event) => tabKeyDown(event, index, TABS.length, setActive, tabs.current)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {TABS.map((tab, index) => (
          <section
            key={tab.key}
            id={`content-panel-${tab.key}`}
            role="tabpanel"
            aria-labelledby={`content-tab-${tab.key}`}
            hidden={active !== index}
          >
            {tab.key === 'policies'
              ? <Policies content={content.policies} onSaved={savePolicy} />
              : tab.key === 'homepage-pictures'
                ? <HomepagePicturesSection saved={content.homepagePictures} onSaved={(homepagePictures) => setState((current) => ({ ...current, content: { ...current.content, homepagePictures } }))} />
                : (
                  <BarSection
                    name={tab.key}
                    saved={content[BARS[tab.key].contentKey]}
                    onSaved={(saved) => saveBar(tab.key, saved)}
                  />
                )}
          </section>
        ))}
      </Card>
    </div>
  )
}
