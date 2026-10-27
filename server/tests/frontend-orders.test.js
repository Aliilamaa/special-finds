import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { afterEach, test } from 'node:test'
import { setUnauthorizedHandler } from '../../src/api/client.js'
import { normalizeEmailAddress } from '../../shared/email.js'
import {
  deleteNotification,
  getNotifications,
  getOrder,
  getOrderEmails,
  getOrders,
  getOverview,
  getRevenue,
  getTransactions,
  markAllNotificationsRead,
  cancelOrdersAsSpam,
  placeOrder,
  runOrderAction,
  setNotificationRead,
  trackOrder,
} from '../../src/api/orders.js'
import { cartItems, cartReducer, cartSnapshot } from '../../src/cart/cart.js'
import {
  CASH_ON_DELIVERY,
  checkoutErrors,
  deliveryFeeCents,
  lastConfirmation,
  orderTotals,
  DEFAULT_PHONE_COUNTRY,
  PHONE_COUNTRIES,
  formatPhone,
  normalizeLebaneseMobile,
  normalizePhone,
  normalizeOrderReference,
  saveConfirmation,
  trackingErrors,
} from '../../src/orders/orders.js'

const originalFetch = globalThis.fetch
const source = (path) => readFile(new URL(`../../src/${path}`, import.meta.url), 'utf8')
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } })
afterEach(() => { globalThis.fetch = originalFetch; setUnauthorizedHandler(null) })

test('Order API helpers use the public and protected contracts with exact mutations', async () => {
  const calls = []
  globalThis.fetch = async (url, options = {}) => {
    const method = options.method ?? 'GET'
    calls.push({ url, method, body: options.body && JSON.parse(options.body) })
    if (method === 'DELETE' || method === 'PATCH') return new Response(null, { status: 204 })
    if (url.includes('/storefront/')) return json({ order: { reference: 'SF-ABC234' } }, url.endsWith('/orders') ? 201 : 200)
    if (url.includes('/finance/transactions')) return json({ items: [], pagination: {} })
    if (url.includes('/finance/revenue')) return json({ current: { revenueCents: 0 } })
    if (url.endsWith('/overview')) return json({ orderCounts: {} })
    if (url.endsWith('/notifications')) return json({ items: [], unreadCount: 0 })
    if (url.endsWith('/orders/7/emails')) return json({ emails: [{ type: 'customer_order_acknowledgment', status: 'pending' }] })
    if (url.match(/\/orders\/7(?:\/|$)/)) return json({ order: { id: '7' } })
    return json({ items: [], pagination: {}, counts: {} })
  }
  const body = { checkoutKey: crypto.randomUUID() }
  assert.equal((await placeOrder(body)).reference, 'SF-ABC234')
  assert.equal((await trackOrder({ trackingId: 'SF-ABC234', phone: '03 123 456' })).reference, 'SF-ABC234')
  await getOrders({ page: 2, search: 'SF-ABC234', status: '', period: '7' })
  await getOrder('7'); await getOrderEmails('7'); await runOrderAction('7', 'confirm'); await cancelOrdersAsSpam(['7', '8'])
  await getTransactions({ page: 1, status: 'reversed' }); await getRevenue(30); await getOverview(); await getNotifications()
  await setNotificationRead('9', true); await markAllNotificationsRead(); await deleteNotification('9')
  assert.deepEqual(calls.map(({ method, url }) => `${method} ${url}`), [
    'POST /api/v1/storefront/orders', 'POST /api/v1/storefront/track-order',
    'GET /api/v1/admin/orders?page=2&search=SF-ABC234&period=7', 'GET /api/v1/admin/orders/7',
    'GET /api/v1/admin/orders/7/emails', 'POST /api/v1/admin/orders/7/confirm', 'POST /api/v1/admin/orders/cancel-spam',
    'GET /api/v1/admin/finance/transactions?page=1&status=reversed', 'GET /api/v1/admin/finance/revenue?days=30',
    'GET /api/v1/admin/overview', 'GET /api/v1/admin/notifications', 'PATCH /api/v1/admin/notifications/9',
    'PATCH /api/v1/admin/notifications/read-all', 'DELETE /api/v1/admin/notifications/9',
  ])
  assert.deepEqual(calls[0].body, body)
  assert.deepEqual(calls[6].body, { orderIds: ['7', '8'] })
  assert.deepEqual(calls[11].body, { read: true })
})

test('checkout helpers keep COD-only totals, mandatory fields, real zones, and safe confirmation storage', () => {
  assert.deepEqual(CASH_ON_DELIVERY, { id: 'cod', label: 'Cash on Delivery' })
  const valid = { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456', area: 'Hamra', zone: 'inside_beirut', address: 'Main Street' }
  assert.deepEqual(checkoutErrors(valid), {})
  assert.ok(checkoutErrors({ ...valid, email: '' }).email)
  assert.ok(checkoutErrors({ ...valid, phone: '123' }).phone)
  assert.equal(deliveryFeeCents({ freeDelivery: true }, 'inside_beirut'), 0)
  assert.equal(deliveryFeeCents({ freeDelivery: false, deliveryFeeInside: '5.00' }, 'inside_beirut'), 500)
  assert.equal(deliveryFeeCents({ freeDelivery: false, deliveryFeeInside: '' }, 'inside_beirut'), null)
  assert.deepEqual(orderTotals([{ lineCents: 4200 }], 500), { subtotalCents: 4200, deliveryFeeCents: 500, totalCents: 4700 })
  assert.ok(trackingErrors({ reference: 'bad', phone: '70 123 456' }).reference)
  const values = new Map(); const storage = { setItem: (key, value) => values.set(key, value), getItem: (key) => values.get(key) }
  saveConfirmation({ reference: 'SF-ABC234', status: 'pending_confirmation' }, storage)
  assert.deepEqual(lastConfirmation(storage), { reference: 'SF-ABC234', status: 'pending_confirmation' })
})

test('checkout shares strict practical email and Lebanese mobile validation with tracking', () => {
  const base = { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456', area: 'Hamra', zone: 'inside_beirut', address: 'Main Street' }
  const validEmails = ['customer@gmail.com', 'customer@hotmail.com', 'customer@outlook.com', 'customer@yahoo.com', 'customer@icloud.com', ' Customer@GMAIL.com ']
  // Well-formed, but checkout takes mainstream providers only (shared/customer-email.js).
  const unsupportedEmails = ['person@company.com', 'person@business.org', 'person@university.edu', 'person@domain.co.uk', ' Customer@MyShop.co.uk ', 'someone@asdad.com']
  const invalidEmails = ['dasdw@', 'abc', 'a@b', '@gmail.com', 'user@', 'user@.com', 'user@example.', 'user..name@example.com', 'user@example..com', 'user@-example.com', 'user@example-.com', 'user@@example.com', 'first@example.com,second@example.com', 'user @example.com', `user@example.com\n`, 'a'.repeat(255), ['user@example.com'], { value: 'user@example.com' }]
  for (const email of validEmails) {
    assert.ok(normalizeEmailAddress(email), String(email))
    assert.equal(checkoutErrors({ ...base, email }).email, undefined, String(email))
  }
  for (const email of unsupportedEmails) {
    assert.ok(normalizeEmailAddress(email), String(email))
    assert.equal(checkoutErrors({ ...base, email }).email, 'Please use a supported email provider.', String(email))
  }
  for (const email of invalidEmails) {
    assert.equal(normalizeEmailAddress(email), null, String(email))
    assert.equal(checkoutErrors({ ...base, email }).email, 'Enter a valid email address.', String(email))
  }

  const prefixes = ['03', '70', '71', '76', '78', '79', '81']
  for (const prefix of prefixes) {
    const local = `${prefix} 123 456`
    const international = `+961 ${prefix === '03' ? '3' : prefix} 123 456`
    const canonical = `+961${prefix === '03' ? '3' : prefix}123456`
    assert.equal(normalizeLebaneseMobile(local), canonical)
    assert.equal(normalizeLebaneseMobile(international), canonical)
    assert.equal(checkoutErrors({ ...base, phone: local }).phone, undefined)
    assert.equal(trackingErrors({ reference: 'SF-ABC234', phone: international }).phone, undefined)
  }
  for (const phone of ['08 123 456', '01 123 456', '04 123 456', '05 123 456', '06 123 456', '09 123 456', '72 123 456', '77 123 456', '70 123', '70 123 4567', '70 ABC 456', '+962 70 123 456', '70 123 456 / 71 123 456', `70 123 456\n`, ['70 123 456'], { value: '70 123 456' }]) {
    assert.equal(normalizeLebaneseMobile(phone), null, String(phone))
    assert.equal(checkoutErrors({ ...base, phone }).phone, 'Enter a valid phone number for the chosen country.', String(phone))
    assert.equal(trackingErrors({ reference: 'SF-ABC234', phone }).phone, 'Enter a valid phone number for the chosen country.', String(phone))
  }
})

test('the phone field offers every country, defaults to Lebanon, and normalizes a chosen country to E.164', () => {
  const base = { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456', area: 'Hamra', zone: 'inside_beirut', address: 'Main Street' }
  assert.equal(DEFAULT_PHONE_COUNTRY, 'LB')
  // The whole world, each with its calling code and a readable name, sorted for the menu.
  assert.ok(PHONE_COUNTRIES.length > 200, String(PHONE_COUNTRIES.length))
  for (const code of ['LB', 'US', 'CA', 'GB', 'FR', 'AE', 'SA', 'JP', 'BR', 'AU']) {
    const found = PHONE_COUNTRIES.find((country) => country.code === code)
    assert.ok(found && /^[0-9]+$/.test(found.callingCode) && found.name.length > 2, code)
  }
  assert.deepEqual(['LB', 'US', 'CA', 'GB', 'FR', 'AE', 'SA'].map((code) => PHONE_COUNTRIES.find((country) => country.code === code).callingCode), ['961', '1', '1', '44', '33', '971', '966'])
  assert.deepEqual([...PHONE_COUNTRIES].sort((first, second) => first.name.localeCompare(second.name)), PHONE_COUNTRIES)

  // Lebanon stays the default and keeps its existing mobile entry, with no +961 typed.
  for (const prefix of ['03', '70', '71', '76', '78', '79', '81']) {
    const national = prefix === '03' ? '3' : prefix
    assert.equal(normalizePhone(`${prefix} 123 456`), `+961${national}123456`)
    assert.equal(normalizePhone(`${prefix} 123 456`, 'LB'), `+961${national}123456`)
    assert.equal(checkoutErrors({ ...base, country: 'LB', phone: `${prefix}123456` }).phone, undefined, prefix)
  }

  // Other countries validate against the chosen country and store canonical E.164.
  assert.equal(normalizePhone('2025550123', 'US'), '+12025550123')
  assert.equal(normalizePhone('(202) 555-0123', 'US'), '+12025550123')
  assert.equal(normalizePhone('07400 123456', 'GB'), '+447400123456')
  assert.equal(normalizePhone('50 123 4567', 'AE'), '+971501234567')
  assert.equal(normalizePhone('11 98765 4321', 'BR'), '+5511987654321')
  for (const [country, phone] of [['US', '2025550123'], ['GB', '07400123456'], ['AE', '501234567'], ['JP', '9012345678']]) {
    assert.equal(checkoutErrors({ ...base, country, phone }).phone, undefined, country)
    assert.equal(trackingErrors({ reference: 'SF-ABC234', country, phone }).phone, undefined, country)
  }

  // Invalid and impossible numbers are refused for the chosen country, not waved through.
  for (const [country, phone] of [['US', '123'], ['US', '0000000000'], ['GB', '999999999'], ['LB', '01 123 456'], ['AE', '12'], ['JP', '1'], ['US', '9'.repeat(40)]]) {
    assert.equal(normalizePhone(phone, country), null, `${country} ${phone}`)
    assert.equal(checkoutErrors({ ...base, country, phone }).phone, 'Enter a valid phone number for the chosen country.', `${country} ${phone}`)
  }

  // A pasted international number carries its own country: never prefixed twice.
  assert.equal(normalizePhone('+44 7400 123456', 'LB'), '+447400123456')
  assert.equal(normalizePhone('+1 202 555 0123', 'LB'), '+12025550123')
  assert.equal(normalizePhone('0044 7400 123456', 'LB'), '+447400123456')
  assert.equal(normalizePhone('+961 70 123 456', 'US'), '+96170123456')
  assert.equal(normalizePhone('+961 3 123 456', 'GB'), '+9613123456')
  for (const pasted of ['+44 7400 123456', '+1 202 555 0123', '+961 70 123 456']) {
    const canonical = normalizePhone(pasted, 'LB')
    assert.ok(canonical.startsWith('+') && !canonical.slice(1).includes('+'), canonical)
    assert.doesNotMatch(canonical, /^\+961\+?44/)
    assert.equal(normalizePhone(canonical, 'LB'), canonical, 'already canonical values are stable')
  }
  // Admin keeps a readable canonical number for any country.
  assert.equal(formatPhone('+96170123456'), '+961 70 123 456')
  assert.equal(formatPhone('+12025550123'), '+1 202 555 0123')
})

test('Checkout and Track Order share one country-code phone control that fits a 320px screen', async () => {
  const [checkout, track, controls, css] = await Promise.all([
    source('pages/storefront/CheckoutPage.jsx'), source('pages/storefront/TrackOrderPage.jsx'),
    source('components/common/FormControls.jsx'), source('components/common/base-components.css'),
  ])
  // One shared control and one shared country list: neither page builds its own.
  for (const page of [checkout, track]) {
    assert.match(page, /<PhoneField/)
    assert.match(page, /country={values\.country}/)
    assert.match(page, /onCountryChange={change}/)
    assert.match(page, /DEFAULT_PHONE_COUNTRY/)
    assert.doesNotMatch(page, /getCountries|callingCode|\+961 \u{25BE}/)
  }
  assert.ok(controls.includes("import { PHONE_COUNTRIES } from '../../../shared/phone.js'"))
  // A native select: scrollable, keyboard operable and labelled, with no custom menu or modal.
  assert.match(controls, /<select/)
  assert.match(controls, /aria-label="Country calling code"/)
  assert.match(controls, /aria-describedby={messageId}/)
  assert.match(controls, /<label className="field__label" htmlFor={id}>/)
  // The open list names each country first, so typing a name jumps to it; closed, only the code shows.
  assert.match(controls, /PHONE_COUNTRIES\.map\(\({ code, callingCode: dial, name }\) => \(\s*<option key={code} value={code}>\s*{name} \+{dial}/)
  assert.match(controls, /<span className="field__phone-dial" aria-hidden="true">\+{callingCode}<\/span>/)
  assert.doesNotMatch(controls, /role="dialog"|Modal|onKeyDown/)
  // A narrow code box, its select text hidden behind the code, and the number takes the rest down to 320px.
  assert.match(css, /\.field__phone {\s+display: flex;/)
  assert.match(css, /\.field__phone-code {[^}]*position: relative;[^}]*flex: none;[^}]*width: 5\.5rem;/)
  assert.match(css, /\.field__phone-select {[^}]*color: transparent;[^}]*white-space: nowrap;/)
  assert.match(css, /\.field__phone-dial {[^}]*position: absolute;[^}]*pointer-events: none;/)
  assert.match(css, /\.field__phone-number {[^}]*min-width: 0;/)
  assert.match(css, /\.field__phone-select::picker\(select\) {[^}]*overflow-y: auto;/)
})

test('catalogue refresh updates price and availability without silently reducing requested quantity', () => {
  const product = {
    id: '1', slug: 'bag', name: 'Bag', media: [], options: [], sellableVariantId: '2',
    variants: [{ id: '2', optionValueIds: [], price: { regularCents: 5000, saleCents: null, currentCents: 5000 }, availableQuantity: 4 }],
  }
  let lines = cartReducer([], { type: 'add', line: cartSnapshot(product, product.variants[0]), quantity: 3 })
  const changed = { ...product, variants: [{ ...product.variants[0], price: { regularCents: 5500, saleCents: null, currentCents: 5500 }, availableQuantity: 1 }] }
  lines = cartReducer(lines, { type: 'refresh', products: [changed] })
  assert.deepEqual([lines[0].quantity, lines[0].availableQuantity, cartItems(lines)[0].unitCents], [3, 1, 5500])
})

test('checkout, confirmation and tracking UI use real APIs with pending, conflict, focus and privacy states', async () => {
  const [checkout, track, orderHelpers] = await Promise.all([
    source('pages/storefront/CheckoutPage.jsx'), source('pages/storefront/TrackOrderPage.jsx'), source('orders/orders.js'),
  ])
  assert.match(checkout, /Promise\.all\(\[\s*cart\.refresh\(\),\s*loadPublicStorefront\(\{ force: true \}\)/)
  assert.match(checkout, /if \(pending\) return/)
  assert.match(checkout, /loading=\{pending\}/)
  assert.ok(checkout.indexOf('await placeOrder') < checkout.indexOf('cart.clear()'))
  assert.match(checkout, /stock_changed[\s\S]*Review its quantity/)
  assert.match(checkout, /quote_changed[\s\S]*price or delivery detail changed/i)
  assert.match(checkout, /Your cart is safe/)
  assert.match(checkout, /Pending confirmation|order\.status/)
  assert.doesNotMatch(checkout, /Whish|email was sent|mock Product/i)
  // Sent in the canonical form its validation accepted: "sf 7kq2mx" or "7KQ2MX" is SF-7KQ2MX (the server takes only that).
  assert.match(track, /await trackOrder\({ trackingId: normalizeOrderReference\(values\.reference\), phone: normalizePhone\(values\.phone, values\.country\) \}\)/)
  assert.equal(normalizeOrderReference('sf 7kq2mx'), 'SF-7KQ2MX')
  assert.equal(normalizeOrderReference('7KQ2MX'), 'SF-7KQ2MX')
  assert.match(track, /catch \(error\) \{[\s\S]*setNotice\(trackingNotice\(error\)\)/)
  // Only a 404 says "not found"; a throttle or outage says so instead of denying the Order exists.
  assert.match(track, /error\.status === 404\) return NOT_FOUND/)
  assert.match(track, /error\.status === 429\) return 'Too many tracking requests/)
  assert.match(track, /return 'Order tracking isn’t available right now/)
  assert.doesNotMatch(track, /order\.(?:paymentStatus|paymentMethod|whishPublicId)|order\.contact\.email/)
  assert.doesNotMatch(`${checkout}\n${track}`, /recipientMasked|lastFailure|email outbox|email status|attempts/i)
  assert.doesNotMatch(orderHelpers, /findOrder\(|useOrders|mock-admin/)
})

test('Store Details has no checkout control; the backend switch and the storefront notice stay (owner decision 2026-10-27)', async () => {
  const [settings, ordersApi, adminRoutes, checkout] = await Promise.all([source('pages/admin/SettingsPages.jsx'), source('api/orders.js'),
    readFile(new URL('../routes/admin.js', import.meta.url), 'utf8'), source('pages/storefront/CheckoutPage.jsx')])
  assert.doesNotMatch(`${settings}\n${ordersApi}`, /CheckoutCard|setCheckoutPaused|Pause checkout|Resume checkout|store-checkout-title|\/admin\/checkout/)
  assert.match(adminRoutes, /router\.put\('\/checkout'/, 'the emergency switch stays in the API')
  assert.match(checkout, /checkout_paused/, 'shoppers still see the paused notice')
})

test('Overview shows only the owner-chosen cards: no Security card (owner decision 2026-10-25)', async () => {
  const [overview, api] = await Promise.all([source('pages/admin/OverviewPage.jsx'), source('api/auth.js')])
  assert.deepEqual([...overview.matchAll(/<StatCard[^>]*label="([^"]+)"/g)].map((match) => match[1]), ['New orders', 'Orders in progress', 'Restock needed', 'Total revenue'])
  assert.deepEqual([...overview.matchAll(/<Card\s+title="([^"]+)"/g)].map((match) => match[1]), ['Recent orders', 'Revenue overview', 'Inventory alerts', 'Top selling products'])
  assert.doesNotMatch(`${overview}\n${api}`, /SecurityCard|getSecuritySummary|\/admin\/security|security events/i)
})

test('Admin Orders, finance and bell are server-backed with guarded actions and no mock fallback', async () => {
  const [orders, finance, overview, layout, api, checkoutCss, adminCss, adminHelpers] = await Promise.all([
    source('pages/admin/OrdersPage.jsx'), source('pages/admin/FinancePages.jsx'), source('pages/admin/OverviewPage.jsx'),
    source('layouts/AdminLayout.jsx'), source('api/orders.js'), source('pages/storefront/checkout.css'), source('components/admin/admin.css'), source('components/admin/admin-helpers.js'),
  ])
  for (const text of [orders, finance, overview, layout, api]) assert.doesNotMatch(text, /mock-admin|useOrders|transactionsOf|revenueCents\(|useNotifications/)
  assert.match(orders, /shown\.allowedActions/)
  for (const action of ['confirm', 'cancel', 'out_for_delivery', 'delivery_failed', 'cancel_spam', 'bulk_spam']) assert.match(orders, new RegExp(action))
  // COD only (D24): no Whish recording; a Whish reference recorded before is still shown.
  assert.doesNotMatch(orders, /markWhishPaid|mark-whish-paid|whish-form/)
  assert.match(orders, /cancelOrdersAsSpam\(\[\.\.\.selected\]\)[\s\S]*orders_not_pending/)
  assert.match(orders, /busyAction/)
  assert.match(orders, /dispatch_stock_shortage[\s\S]*Restore stock before dispatch/)
  assert.match(orders, /Whish Public ID/)
  assert.match(orders, /ConfirmDialog[\s\S]*Cancel order[\s\S]*delivery as failed/)
  assert.match(orders, /getOrderEmails/)
  assert.match(orders, /Customer acknowledgment/)
  assert.doesNotMatch(orders, /Admin new-order email/)
  assert.match(orders, /recipientEmail/)
  assert.match(orders, /Email status unavailable/)
  assert.match(orders, /StatusBadge status=\{email\.status\}/)
  assert.match(orders, /email\.sentAt[\s\S]*formatDateTime\(email\.sentAt\)/)
  for (const [status, label] of [['pending', 'Pending'], ['processing', 'Sending'], ['sent', 'Sent'], ['failed', 'Failed'], ['held', 'Held'], ['expired', 'Expired']]) assert.match(adminHelpers, new RegExp(`${status}: \\{ label: '${label}'`))
  assert.match(orders, /getOrder\(selectedId[\s\S]*getOrderEmails\(selectedId/)
  assert.match(orders, /getOrderEmails\(selectedId[\s\S]*setEmailDetail\(\{ status: 'error'/)
  assert.doesNotMatch(orders, /Promise\.all\([\s\S]*getOrderEmails/)
  assert.doesNotMatch(orders, /resend|providerMessageId|claimToken|leaseExpires/i)
  assert.match(finance, /getTransactions/); assert.match(finance, /getRevenue/); assert.match(finance, /amountCents/)
  assert.match(overview, /getOverview/)
  assert.match(layout, /createNotificationSync\(/); assert.match(api, /load = \(\) => getNotifications\(\)/); assert.match(layout, /markAllNotificationsRead/); assert.match(layout, /Notifications, \$\{unreadCount\} unread|unreadCount/)
  assert.match(checkoutCss, /@media \(max-width: 30rem\)/)
  assert.match(adminCss, /\.admin-table-scroll/)
})

test('Admin Order email delivery loads on its own, drops stale responses and keeps Order actions independent', async () => {
  const [orders, adminCss, adminHelpers] = await Promise.all([source('pages/admin/OrdersPage.jsx'), source('components/admin/admin.css'), source('components/admin/admin-helpers.js')])
  // Separate effect keyed by Order and retry; late or aborted responses never land, and closing/switching resets the section.
  assert.match(orders, /useEffect\(\(\) => \{\s*if \(!selectedId\) return undefined\s*const controller = new AbortController\(\)\s*getOrderEmails\(selectedId/)
  assert.match(orders, /getOrderEmails\(selectedId, \{ signal: controller\.signal \}\)\.then\(\(emails\) => !controller\.signal\.aborted && setEmailDetail\(\{ status: 'ready', id: selectedId, emails \}\)/)
  assert.match(orders, /getOrder\(selectedId, \{ signal: controller\.signal \}\)\.then\(\(order\) => !controller\.signal\.aborted && setDetail/)
  assert.match(orders, /return \(\) => \{ controller\.abort\(\); setEmailDetail\(\{ status: 'idle', emails: \[\] \}\) \}\s*\}, \[selectedId, emailAttempt\]\)/)
  assert.match(orders, /emailDetail\.id === selectedId \? emailDetail : \{ status: 'loading', emails: \[\] \}/)
  // Loading keeps labelled customer rows; failure shows only the unavailable notice and a status-only retry.
  assert.match(orders, /aria-busy=\{state\.status === 'loading'\}/)
  assert.match(orders, /state\.status !== 'ready'\) return <span className="text-muted">Loading…<\/span>/)
  assert.match(orders, /role="status">Email status unavailable<\/p><Button className="button--compact" variant="secondary" onClick=\{onRetry\}>Try again<\/Button>/)
  assert.match(orders, /onEmailRetry=\{\(\) => setEmailAttempt\(\(n\) => n \+ 1\)\}/)
  // Missing customer rows are never faked as Pending, and Admin delivery is omitted from this UI.
  assert.match(orders, /return <span className="text-muted">Status unavailable<\/span>/)
  assert.doesNotMatch(orders, /admin_new_order/)
  assert.match(orders, /if \(!byType\.has\(email\.type\)\) byType\.set\(email\.type, email\)/)
  // Optional fields only when they carry information.
  assert.match(orders, /\{email\.attempts > 0 && <span>Attempts: \{email\.attempts\}<\/span>\}\{email\.sentAt && <span>Sent \{formatDateTime\(email\.sentAt\)\}<\/span>\}\{email\.lastFailure && <span>\{email\.lastFailure\}<\/span>\}/)
  assert.doesNotMatch(orders, /resend|send now|force send|providerMessageId|claimToken|leaseExpires/i)
  for (const banned of ['Delivered', 'Opened', 'Bounced']) assert.doesNotMatch(adminHelpers, new RegExp(`label: '${banned}'`))
  assert.match(adminHelpers, /pending: \{ label: 'Pending', tone: 'neutral' \}/)
  // An Order action keeps the drawer on the acted Order (it used to drop the id and stick on "Loading Order…").
  assert.match(orders, /setDetail\(\{ status: 'ready', id: selectedId, order \}\); setAsking\(null\)/)
  assert.match(adminCss, /\.order-email \.order-facts > div \{\s*flex-direction: column;/)
})

test('a refused Order action re-reads the Order, and a lost-answer checkout explains itself', async () => {
  // A successful action re-reads the email state too: a cancellation queues the customer's email.
  assert.ok((await (await import('node:fs/promises')).readFile(new URL('../../src/pages/admin/OrdersPage.jsx', import.meta.url), 'utf8')).includes('load(); setEmailAttempt((n) => n + 1);'))
  const { readFile } = await import('node:fs/promises')
  const read = (file) => readFile(new URL(`../../${file}`, import.meta.url), 'utf8')
  const [orders, checkout] = await Promise.all([read('src/pages/admin/OrdersPage.jsx'), read('src/pages/storefront/CheckoutPage.jsx')])
  assert.match(orders, /const id = detail\.order\.id; load\(\); getOrder\(id\)\.then\(\(order\) => setDetail\(\(current\) => current\.id === id \? \{ status: 'ready', id, order \} : current\)/)
  assert.match(checkout, /error\.code === 'checkout_already_processed'[\s\S]*This Order was already placed/)
})

test('notification drawer follows the Cosmic Beauty pattern on the same sync wiring', async () => {
  const { formatAgo } = await import('../../src/components/admin/admin-helpers.js')
  const now = Date.parse('2026-10-14T12:00:00Z')
  const ago = (ms) => formatAgo(new Date(now - ms).toISOString(), now)
  assert.deepEqual([ago(20_000), ago(5 * 60_000), ago(3 * 3_600_000), ago(2 * 86_400_000), ago(40 * 86_400_000), formatAgo('not a date', now)],
    ['just now', '5 min ago', '3 hr ago', '2 d ago', '40 d ago', ''])
  const { readFile } = await import('node:fs/promises')
  const [layout, topbar, css] = await Promise.all(['src/layouts/AdminLayout.jsx', 'src/components/admin/AdminTopbar.jsx', 'src/components/admin/admin.css'].map((file) => readFile(new URL(`../../${file}`, import.meta.url), 'utf8')))
  assert.match(topbar, /unreadCount > 99 \? '99\+' : unreadCount/)
  assert.match(layout, /className="sf-drawer admin-notes-drawer"/)
  assert.match(layout, /\[\['all', 'All'\], \['unread', 'Unread'\]\][\s\S]*aria-pressed=\{noteFilter === value\}/)
  assert.match(layout, /\{unread > 0 && \([\s\S]*Mark all read/)
  assert.match(layout, /\['This week',[\s\S]*\['Earlier',/)
  assert.match(layout, /You have no unread notifications\.[\s\S]*You have no notifications yet\./)
  // Before the first read lands: Loading, never a false "no notifications".
  assert.match(layout, /useState\(null\)/)
  assert.ok(layout.includes('if (items == null) return <p className="admin-notes__empty" role="status">Loading notifications…</p>'))
  assert.match(layout, /label: 'View order'[\s\S]*label: 'Mark as read'[\s\S]*label: 'Mark as unread'[\s\S]*label: 'Dismiss'/)
  assert.match(layout, /<time className="admin-note__time" dateTime=\{note\.at\} title=\{formatWhen\(note\.at\)\}>/)
  assert.match(css, /\.dialog--drawer\.admin-notes-drawer \{\s*width: min\(92vw, 23\.5rem\);/)
  assert.match(css, /\.admin-notes__scroll \{[\s\S]*overflow-y: auto;/)
  assert.match(css, /\.admin-note\.is-unread \{\s*background: var\(--color-brand-soft\);/)
})

test('a taken SKU is shown on its own input: the Product SKU, or the exact Variant (its dialog opened)', async () => {
  const { readFile } = await import('node:fs/promises')
  const editor = await readFile(new URL('../../src/pages/admin/ProductEditorPage.jsx', import.meta.url), 'utf8')
  assert.match(editor, /error\.code === 'sku_taken'/)
  assert.ok(editor.includes(String.raw`/^variants\.(\d+)\.sku$/`), 'the server field variants.<index>.sku maps to that row')
  assert.match(editor, /`variant-\$\{rows\[index\]\.key\}-sku`/)
  assert.match(editor, /if \(!found\['product-sku'\] && variant\) setPanel\('variants'\)/)
  assert.match(editor, /setFocusId\(found\['product-sku'\] \? 'product-sku' : variant \?\? 'pe-manage-variants'\)/)
  // The generic banner stays for unexpected failures only.
  const skuBranch = editor.slice(editor.indexOf("error.code === 'sku_taken'"), editor.indexOf('} else {', editor.indexOf("error.code === 'sku_taken'")))
  assert.doesNotMatch(skuBranch, /Product could not be saved/)
  assert.doesNotMatch(editor, /Another product already uses this SKU/)
})
