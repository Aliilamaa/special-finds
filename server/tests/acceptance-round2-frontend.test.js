import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'

const source = (file) => readFile(new URL(`../../${file}`, import.meta.url), 'utf8')

test('Admin account, password reset, and password visibility UI expose the secure intended paths only', async () => {
  const [app, login, resets, settings, nav, api] = await Promise.all([
    source('src/AdminApp.jsx'), source('src/pages/admin/LoginPage.jsx'), source('src/pages/admin/PasswordResetPages.jsx'),
    source('src/pages/admin/SettingsPages.jsx'), source('src/data/admin-navigation.js'), source('src/api/auth.js'),
  ])
  assert.match(app, /path="forgot-password"/)
  assert.match(app, /path="reset-password"/)
  assert.match(app, /path="account-security"/)
  assert.match(login, /Forgot password\?/)
  assert.match(login, /type=\{showPassword \? 'text' : 'password'\}/)
  assert.match(login, /aria-label=\{showPassword \? 'Hide password' : 'Show password'\}/)
  assert.match(login, /aria-pressed=\{showPassword\}/)
  assert.match(resets, /The email addresses do not match/)
  assert.match(resets, /If this email matches the Admin account/)
  assert.match(resets, /The passwords do not match/)
  assert.match(settings, /title="Account & Security"/)
  assert.match(settings, /Password changes are not made on this page/)
  // Password changes still go only through the reset flow; the one password field here is the WP2 step-up
  // confirmation (security sweep R05) for account and new-order email changes.
  assert.doesNotMatch(settings, /label="(?:New )?Password"/i)
  assert.match(settings, /label="Current password"[\s\S]*autoComplete="current-password"/)
  assert.match(nav, /Account & Security/)
  assert.match(api, /\/admin\/account/)
  assert.match(api, /\/auth\/forgot-password/)
  assert.match(api, /\/auth\/reset-password/)
})

test('announcement is independent, branded, right-to-left, reduced-motion safe, and Text bar is absent', async () => {
  const [service, validation, settings, layout, css] = await Promise.all([
    source('server/services/websiteContentService.js'), source('server/validation/storeContent.js'), source('src/pages/admin/SettingsPages.jsx'),
    source('src/layouts/StorefrontLayout.jsx'), source('src/components/storefront/storefront-shell.css'),
  ])
  assert.match(service, /announcementBar\.visible = announcementBar\.enabled/)
  assert.doesNotMatch(service, /freeDelivery|textBar|text_bar/)
  assert.doesNotMatch(validation, /text_bar/)
  assert.doesNotMatch(settings, /Text bar|textBar|text_bar/)
  assert.match(layout, /sf-announcement__track/)
  // The deeper shade of the brand colour, so the strip stays distinct from the header band below it.
  assert.match(css, /\.sf-announcement {[^}]*background: var\(--color-brand-deep\)/)
  assert.match(css, /@keyframes sf-announcement-marquee[\s\S]*translateX\(-50%\)/)
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.sf-announcement__track[\s\S]*animation: none/)
  assert.match(css, /overflow: hidden/)
})

test('mobile Menu opens left and its category hierarchy follows the Cosmic underline and left-rule treatment', async () => {
  const [header, css, overlays] = await Promise.all([
    source('src/components/storefront/SiteHeader.jsx'), source('src/components/storefront/storefront-shell.css'), source('src/components/common/Overlays.jsx'),
  ])
  assert.match(header, /className="sf-drawer"\s*side="left"[\s\S]*title="Menu"/)
  assert.match(header, /className="sf-drawer sf-drawer--cart"[\s\S]*title=\{<CartTitle/)
  assert.match(overlays, /side = 'right'/)
  assert.match(css, /\.sf-mobile-nav__trigger\[aria-expanded="true"\][\s\S]*box-shadow: inset 0 -2px/)
  assert.match(css, /\.sf-mobile-nav__panel[\s\S]*border-inline-start: 2px/)
  assert.match(css, /\.sf-mobile-nav__panel \.sf-cat__children[\s\S]*border-inline-start-width: 2px/)
})

test('Order drawer keeps structured status history and shows only full customer email delivery rows', async () => {
  const [orders, css, statuses] = await Promise.all([
    source('src/pages/admin/OrdersPage.jsx'), source('src/components/admin/admin.css'), source('src/components/admin/admin-helpers.js'),
  ])
  assert.match(orders, /customer_order_acknowledgment: 'Customer acknowledgment'/)
  assert.match(orders, /customer_order_cancelled: 'Customer cancellation'/)
  assert.doesNotMatch(orders, /admin_new_order|Admin new-order email|recipientMasked/)
  assert.match(orders, /email\.recipientEmail/)
  assert.match(orders, /href=\{`mailto:\$\{email\.recipientEmail\}`\}/)
  assert.match(orders, /className="admin-history order-history"/)
  assert.match(orders, /Changed by \{entry\.by\}/)
  assert.match(css, /\.order-payment-grid/)
  assert.match(css, /\.order-history li/)
  assert.match(statuses, /confirmed: \{ label: 'Confirmed', tone: 'success' \}/)
  assert.match(statuses, /out_for_delivery: \{ label: 'Out for delivery', tone: 'info' \}/)
  assert.match(statuses, /cancelled: \{ label: 'Cancelled', tone: 'error' \}/)
})

test('source text has no double-encoded UTF-8 (a curly apostrophe or ellipsis re-read as Windows-1252)', async () => {
  const { readdir, readFile: read } = await import('node:fs/promises')
  const files = []
  for (const dir of ['src', 'server', 'shared', 'cloudflare']) {
    for (const entry of await readdir(new URL(`../../${dir}/`, import.meta.url), { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && /\.(jsx?|mjs|css|html|sql|md)$/.test(entry.name) && !entry.parentPath.includes('node_modules')) files.push(`${entry.parentPath}/${entry.name}`)
    }
  }
  const broken = []
  // U+00E2 U+20AC, or U+00C3 followed by a continuation-range character are UTF-8 bytes re-read as Windows-1252.
  for (const file of files) if (/\u00e2\u20ac|\u00c3[\u0080-\u00bf]/.test(await read(file, 'utf8'))) broken.push(file)
  assert.deepEqual(broken, [])
})
