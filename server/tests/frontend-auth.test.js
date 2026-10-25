import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { ApiError, apiRequest, setUnauthorizedHandler } from '../../src/api/client.js'
import { adminInitials, authCheckStatus, safeAdminDestination } from '../../src/auth/helpers.js'
import { adminNavGroupForPath } from '../../src/data/admin-navigation.js'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  setUnauthorizedHandler(null)
})

test('Admin identity helpers derive initials and accept only internal Admin destinations', () => {
  assert.equal(adminInitials('Khadija Eldor'), 'KE')
  assert.equal(adminInitials(' Khadija '), 'K')
  assert.equal(safeAdminDestination('/admin/products/123?tab=stock'), '/admin/products/123?tab=stock')
  for (const unsafe of ['https://evil.example', '//evil.example/admin', '/adminish', '/admin/login', '/admin/login?next=/admin']) {
    assert.equal(safeAdminDestination(unsafe), '/admin')
  }
})

// Found in the 2026-10-25 browser pass: a second navigate() after signIn raced the page's own redirect (React Router
// transitions), so a sign-in after an expired session landed on the Overview instead of the page that was open.
test('sign-in returns to the saved Admin page through one redirect', async () => {
  const { readFile } = await import('node:fs/promises')
  const login = await readFile(new URL('../../src/pages/admin/LoginPage.jsx', import.meta.url), 'utf8')
  assert.match(login, /status === 'authenticated'\) return <Navigate to=\{safeAdminDestination\(location\.state\?\.from\)\} replace \/>/)
  assert.doesNotMatch(login, /useNavigate|navigate\(/)
})

test('mobile Admin navigation identifies the active accordion section', () => {
  assert.equal(adminNavGroupForPath('/admin'), null)
  assert.equal(adminNavGroupForPath('/admin/orders'), null)
  assert.equal(adminNavGroupForPath('/admin/products/123'), 'Catalog')
  assert.equal(adminNavGroupForPath('/admin/revenue'), 'Finance')
  assert.equal(adminNavGroupForPath('/admin/website-content'), 'Settings')
})

test('Auth bootstrap distinguishes unauthenticated sessions from service failures', () => {
  assert.equal(authCheckStatus(new ApiError(401, 'unauthorized', 'Authentication required.')), 'unauthenticated')
  assert.equal(authCheckStatus(new ApiError(500, 'internal_error', 'Unexpected error.')), 'unavailable')
  assert.equal(authCheckStatus(new TypeError('Network failed.')), 'unavailable')
})

test('API client parses standard errors and notifies only for protected 401 responses', async () => {
  let unauthorized = 0
  setUnauthorizedHandler(() => { unauthorized += 1 })
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { code: 'unauthorized', message: 'Authentication required.' } }),
    { status: 401, headers: { 'Content-Type': 'application/json' } },
  )

  await assert.rejects(() => apiRequest('/admin/example'), (error) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 401)
    assert.equal(error.code, 'unauthorized')
    return true
  })
  assert.equal(unauthorized, 1)
  await assert.rejects(() => apiRequest('/auth/login', { authFailure: false }), ApiError)
  assert.equal(unauthorized, 1)
})

test('API client preserves validation fields and rate-limit retry information', async () => {
  globalThis.fetch = async () => new Response(
    JSON.stringify({ error: { code: 'rate_limited', message: 'Try later.' } }),
    { status: 429, headers: { 'Content-Type': 'application/json', 'Retry-After': '42' } },
  )
  await assert.rejects(() => apiRequest('/auth/login', { method: 'POST', body: {} }), (error) => {
    assert.equal(error.status, 429)
    assert.equal(error.retryAfter, '42')
    return true
  })
})

test('Admin code and the Admin session check stay out of the storefront bundle', async () => {
  const { readFile } = await import('node:fs/promises')
  const read = (file) => readFile(new URL(`../../${file}`, import.meta.url), 'utf8')
  const [app, main, admin] = await Promise.all([read('src/App.jsx'), read('src/main.jsx'), read('src/AdminApp.jsx')])
  assert.match(app, /const AdminApp = lazy\(\(\) => import\('\.\/AdminApp\.jsx'\)\)/)
  assert.match(app, /path="admin\/\*"/)
  assert.doesNotMatch(app, /from '\.\/(pages\/admin|layouts\/AdminLayout|auth)\//, 'no static Admin import in the storefront entry')
  assert.doesNotMatch(main, /AuthProvider|auth\//, 'shoppers never trigger /auth/me')
  assert.match(admin, /<AuthProvider>\s*<Routes>/)
})
