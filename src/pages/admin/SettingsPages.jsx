import { useRef, useState } from 'react'
import { Card, PageHeading } from '../../components/admin/AdminUI.jsx'
import Badge from '../../components/common/Badge.jsx'
import Button from '../../components/common/Button.jsx'
import { Input, Toggle } from '../../components/common/FormControls.jsx'
import { formatDateTime } from '../../components/admin/admin-helpers.js'
import { POLICIES, saveStoreSettings, saveWebsiteContent, useStoreSettings, useWebsiteContent } from '../../data/mock-store.js'
import { normalizeLebanesePhone } from '../../orders/orders.js'

// Settings (Phase 3, mock), after Cosmic Beauty's admin structure: Store
// Details is one stacked form in titled groups; Website Content is a tabbed
// editor (announcement bar, text bar, policies) where each section saves as
// its next version. Both sit in one
// centred settings surface (admin-page--narrow). Saves last for this session;
// a save keeps the page (and tab) where it is, and the shared toast confirms.

const optional = (label) => (
  <>
    {label} <span className="field__optional">(optional)</span>
  </>
)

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

  return { values, setValues, errors, set, validate }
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
  const form = useSettingsForm(useStoreSettings(), storeErrors)
  const { values, errors } = form
  const field = (key, id) => ({
    id,
    value: values[key],
    error: errors[id],
    onChange: (event) => form.set(key, event.target.value),
  })

  function save(event) {
    event.preventDefault()
    if (!form.validate()) return
    const next = {
      ...values,
      supportEmail: values.supportEmail.trim(),
      // Kept in E.164, the form every channel accepts.
      businessPhone: normalizeLebanesePhone(values.businessPhone),
      instagramUrl: values.instagramUrl.trim(),
      orderEmail: values.orderEmail.trim(),
      deliveryFeeInside: values.deliveryFeeInside.trim(),
      deliveryFeeOutside: values.deliveryFeeOutside.trim(),
    }
    form.setValues(next)
    saveStoreSettings(next)
  }

  return (
    <div className="admin-page admin-page--narrow">
      <PageHeading
        title="Store Details"
        description="How customers reach the store, where new orders are announced, and what delivery costs."
      />

      <Card className="admin-settings">
        <form className="admin-settings__form" onSubmit={save} noValidate>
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
              helperText="Receives an email for every new order, beside the bell in Admin."
              required
            />
          </fieldset>

          <fieldset className="admin-settings__group">
            <legend className="type-title">Delivery</legend>
            <Toggle
              id="store-free-delivery"
              checked={values.freeDelivery}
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
              />
              <Input
                {...field('deliveryFeeOutside', 'store-fee-outside')}
                label={optional('Outside Beirut delivery fee (USD)')}
                inputMode="decimal"
                placeholder="e.g. 5"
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
            <Button type="submit">Save Changes</Button>
          </div>
        </form>
      </Card>
    </div>
  )
}

// Website Content ------------------------------------------------------------------------

/**
 * Only what Website Content still edits: the announcement bar, the text bar
 * and the policies. Every other storefront word is fixed (STOREFRONT_COPY),
 * and product picks (New arrival, KD Recommendation) live in each product.
 */
const BARS = {
  announcement: {
    toggle: 'Show the announcement bar',
    description: 'The slim line above the storefront header. It shows while free delivery is on in Store Details.',
    label: 'Announcement text',
    max: 80,
    helper: 'One short line about the free-delivery promotion.',
    missing: 'Enter the announcement text, or turn the bar off.',
  },
  textBar: {
    toggle: 'Show the text bar',
    description: 'A short line of text for the storefront. Saved for this session: the storefront has no text bar yet.',
    label: 'Text bar text',
    max: 120,
    helper: 'Keep it to one line.',
    missing: 'Enter the text, or turn the text bar off.',
  },
}

const TABS = [
  { key: 'announcement', label: 'Announcement bar' },
  { key: 'textBar', label: 'Text bar' },
  { key: 'policies', label: 'Policies' },
]

/** "Current version: 2 · Last saved 2 October 2026, 2:43 PM", or that nothing is out yet. */
function VersionLine({ saved, dirty, never = 'Not saved yet' }) {
  return (
    <div className="admin-version">
      <p>
        {saved.version ? (
          <>
            Current version: {saved.version} · Last saved <time dateTime={saved.savedAt}>{formatDateTime(saved.savedAt)}</time>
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
function ContentField({ id, label, value, max, helper, required, error, multiline, onChange }) {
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

/** The announcement bar or the text bar: on/off and one line, saved as its next version. */
function BarSection({ name, saved }) {
  const bar = BARS[name]
  const textId = `content-${name}-text`
  const form = useSettingsForm(saved.values, (values) => (values.enabled && !values.text.trim() ? { [textId]: bar.missing } : {}))
  const dirty = form.values.enabled !== saved.values.enabled || form.values.text !== saved.values.text

  function save(event) {
    event.preventDefault()
    if (!form.validate()) return
    const values = { enabled: form.values.enabled, text: form.values.text.trim() }
    form.setValues(values)
    saveWebsiteContent(name, values)
  }

  return (
    <>
      <VersionLine saved={saved} dirty={dirty} />
      <form className="admin-settings__form" onSubmit={save} noValidate>
        <Toggle
          id={`content-${name}-enabled`}
          checked={form.values.enabled}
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
          error={form.errors[textId]}
          onChange={(value) => form.set('text', value)}
        />
        <div className="admin-settings__actions">
          <Button type="submit">Save Changes</Button>
        </div>
      </form>
    </>
  )
}

/** One policy's next version: title and body, both required; Publish makes it the current version. */
function PolicySection({ policy, saved }) {
  const titleId = `content-${policy.key}-title`
  const bodyId = `content-${policy.key}-body`
  const form = useSettingsForm(saved.values, (values) => {
    const errors = {}
    if (!values.title.trim()) errors[titleId] = 'Enter the policy title.'
    if (!values.body.trim()) errors[bodyId] = 'Write the policy before publishing it.'
    return errors
  })
  const dirty = form.values.title !== saved.values.title || form.values.body !== saved.values.body

  function publish(event) {
    event.preventDefault()
    if (!form.validate()) return
    const values = { title: form.values.title.trim(), body: form.values.body.trim() }
    form.setValues(values)
    saveWebsiteContent(policy.key, values)
  }

  return (
    <>
      <VersionLine saved={saved} dirty={dirty} never="Not published yet" />
      <p className="admin-policy__draft">Draft for the next version</p>
      <form className="admin-settings__form" onSubmit={publish} noValidate>
        <ContentField
          id={titleId}
          label="Title"
          value={form.values.title}
          max={120}
          required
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
          error={form.errors[bodyId]}
          onChange={(value) => form.set('body', value)}
        />
        <div className="admin-settings__actions admin-policy__actions">
          <Button type="submit" className="admin-policy__publish">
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
function Policies({ content }) {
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
          <PolicySection policy={policy} saved={content[policy.key]} />
        </section>
      ))}
    </div>
  )
}

export function WebsiteContentPage() {
  const content = useWebsiteContent()
  const [active, setActive] = useState(0)
  const tabs = useRef([])

  return (
    <div className="admin-page admin-page--narrow admin-page--content">
      <PageHeading
        title="Website Content"
        description="The announcement bar, the text bar and the store's policies. Each saves as its next version."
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
            {tab.key === 'policies' ? <Policies content={content} /> : <BarSection name={tab.key} saved={content[tab.key]} />}
          </section>
        ))}
      </Card>
    </div>
  )
}
