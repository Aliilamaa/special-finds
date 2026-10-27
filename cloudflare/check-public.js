// Production public checks after a release or an edge-settings change (server/PRODUCTION.md → Release rollback → Public
// checks): unauthenticated only. No credentials, no sign-in attempt, no data change (an Origin refusal records nothing),
// no redirects followed. Also checks that staging is still behind its own Access application. Exit code 1 on any FAIL.
// Checkout is expected open (live since 2026-10-27); a FAIL means its state changed unexpectedly. During a planned pause:
//   npm run check:public                          checkout expected open
//   npm run check:public -- --checkout paused     checkout expected paused
import WebSocket from 'ws'

const checkoutFlag = process.argv.indexOf('--checkout')
const EXPECT_PAUSED = { open: false, paused: true }[checkoutFlag === -1 ? 'open' : process.argv[checkoutFlag + 1]]
if (EXPECT_PAUSED === undefined) throw new Error('Use --checkout open or --checkout paused.')

const APEX = 'specialfindslb.com'
const MEDIA = 'media.specialfindslb.com'
const STAGING = 'staging.specialfindslb.com'
const STAGING_AUD = '2a65585fd224c2d38303475fe81ca3b1869e19cea57a9f9bf408a8fb1eac8c7a' // wrangler.jsonc env.staging ACCESS_AUD
const results = []
const check = (label, pass, detail) => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'} ${label}${detail === undefined ? '' : ` :: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`.slice(0, 400)) }
const get = async (url, init = {}) => {
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(90000), ...init })
  return { status: response.status, headers: response.headers, body: await response.text(), location: response.headers.get('location') }
}
const toAccess = (r) => r.status === 302 && Boolean(r.location) && new URL(r.location, 'https://x').host === 'specialfindslb.cloudflareaccess.com'
const socket = (host, headers = {}) => new Promise((resolve) => {
  const ws = new WebSocket(`wss://${host}/api/v1/admin/realtime`, { headers: { Origin: `https://${host}`, ...headers }, followRedirects: false, handshakeTimeout: 30000 })
  ws.on('unexpected-response', (_req, res) => { ws.terminate(); resolve({ status: res.statusCode, to: res.headers.location ? new URL(res.headers.location, 'https://x').host : '' }) })
  ws.on('open', () => { ws.close(); resolve({ status: 101 }) }); ws.on('error', () => resolve({ status: 'error' }))
})

console.log('--- health, storefront, checkout')
const live = await get(`https://${APEX}/api/v1/health/live`)
check('liveness 200', live.status === 200, live.body.slice(0, 40))
const ready = await get(`https://${APEX}/api/v1/health`)
check('readiness: database ok', ready.status === 200 && ready.body.includes('"database":"ok"'), ready.body.slice(0, 60))
const storefront = await get(`https://${APEX}/api/v1/storefront`)
let data = {}; try { data = JSON.parse(storefront.body) } catch { /* reported below */ }
check(`checkout ${EXPECT_PAUSED ? 'paused' : 'open'} as expected`, data.settings?.checkoutPaused === EXPECT_PAUSED, { checkoutPaused: data.settings?.checkoutPaused })
const products = await get(`https://${APEX}/api/v1/storefront/products`)
let p = {}; try { p = JSON.parse(products.body) } catch { /* reported below */ }
const lists = Object.fromEntries(['categories', 'brands'].map((k) => [k, Array.isArray(data[k]) ? data[k].length : null]))
check('storefront public: settings, content, categories, brands and products readable', storefront.status === 200 && typeof data.content === 'object' && Object.values(lists).every((n) => n !== null) && products.status === 200 && Array.isArray(p.products), { ...lists, products: p.products?.length ?? null })
for (const path of ['/', '/shop', '/track-order']) {
  const r = await get(`https://${APEX}${path}`)
  check(`storefront page ${path} public`, r.status === 200 && r.body.includes('<div id="root"'), r.status)
}

console.log('--- the Admin surface without Access, protected by the app')
for (const path of ['/admin', '/admin/login', '/admin/orders']) {
  const r = await get(`https://${APEX}${path}`)
  check(`${path}: the app page directly (no Access challenge)`, r.status === 200 && r.body.includes('<div id="root"') && !toAccess(r), `${r.status} ${r.location ?? ''}`)
}
const json401 = (r) => r.status === 401 && r.headers.get('cache-control') === 'no-store' && /"code"/.test(r.body)
for (const path of ['/api/v1/auth/me', '/api/v1/admin/orders', '/api/v1/admin/products', '/api/v1/admin/notifications', '/api/v1/admin/store-details', '/api/v1/admin/overview', '/api/v1/admin/security', '/api/v1/admin/media']) {
  const r = await get(`https://${APEX}${path}`)
  check(`${path} without a session: 401 JSON, no-store`, json401(r), `${r.status} ${r.location ?? ''}`)
}
const forged = await get(`https://${APEX}/api/v1/admin/orders`, { headers: { 'Cf-Access-Jwt-Assertion': 'forged.jwt.value', 'Cf-Access-Client-Id': 'x', 'Cf-Access-Client-Secret': 'y', Cookie: '__Host-sf_admin=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } })
check('forged Access headers and a made-up session cookie grant nothing (401)', json401(forged), forged.status)
const write = await get(`https://${APEX}/api/v1/admin/checkout`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: `https://${APEX}` }, body: '{"paused":false}' })
check('resuming checkout without a session refused (401)', write.status === 401, write.status)
const noOrigin = await get(`https://${APEX}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"x","password":"y"}' })
check('sign-in without the site Origin refused (403, nothing recorded)', noOrigin.status === 403, noOrigin.status)
const ws = await socket(APEX)
check('realtime WebSocket without a session refused (401)', ws.status === 401, ws)
const wsForeign = await socket(APEX, { Origin: 'https://evil.example' })
check('realtime WebSocket from a foreign Origin refused', wsForeign.status !== 101, wsForeign)
const upper = await get(`https://${APEX}/ADMIN`)
check('/ADMIN: only the app shell, never Admin data', upper.status === 200 || upper.status === 404, upper.status)

console.log('--- routing and frontend')
const home = await get(`https://${APEX}/`)
const main = /\/assets\/index-[A-Za-z0-9_-]+\.js/.exec(home.body)?.[0]
// Files in dist (/, /favicon.ico, /assets/…) are served by Static Assets without running the Worker (run_worker_first
// covers only /api and /media), so the Worker's www redirect never sees them: these need the zone's www Redirect Rule.
for (const path of ['/', '/?utm_source=check', '/favicon.ico', main ?? '/assets/index-missing.js', '/shop?x=1', '/admin/orders']) {
  const r = await get(`https://www.${APEX}${path}`)
  check(`www${path} -> 301 apex, path and query kept`, r.status === 301 && r.location === `https://${APEX}${path}`, `${r.status} ${r.location}`)
}
for (const [path, expected] of [['/api/v1/%2e%2e/api/v1/health', 404], ['/media/x.jpg', 404], ['/assets/missing.js', 404]]) check(`${path} -> ${expected}`, (await get(`https://${APEX}${path}`)).status === expected)
const graphql = await get(`https://${APEX}/graphql`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
check('POST /graphql -> 405', graphql.status === 405, graphql.status)
const script = main ? await get(`https://${APEX}${main}`) : { body: '' }
const adminChunk = /assets\/AdminApp-[A-Za-z0-9_-]+\.js/.exec(script.body)?.[0]
const admin = adminChunk ? await get(`https://${APEX}/${adminChunk}`) : { body: '', status: 0 }
check('production build, no preview page, Admin code without the Security section', script.body.includes('Minified React error') && !script.body.includes('ComponentPreviewPage') && admin.status === 200 && !/Latest security events|admin\/security|Sign-ins, checkout limits and order email/.test(admin.body), { main, adminChunk })

console.log('--- edge settings')
check('HSTS and nosniff on the site', /max-age=\d+/.test(home.headers.get('strict-transport-security') ?? '') && home.headers.get('x-content-type-options') === 'nosniff', { hsts: home.headers.get('strict-transport-security'), nosniff: home.headers.get('x-content-type-options') })
const media = await get(`https://${MEDIA}/`)
check(`${MEDIA}: nosniff (zone Transform Rule)`, media.headers.get('x-content-type-options') === 'nosniff', { status: media.status, nosniff: media.headers.get('x-content-type-options') })
// The CSP allows scripts from the site only; an injected third-party script is blocked and logs a CSP violation.
// Cloudflare injects only into responses for browsers, hence the browser headers.
const page = await get(`https://${APEX}/`, { headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130' } })
const injected = [...page.body.matchAll(/<script[^>]+src="(https?:\/\/[^"]+)"/g)].map((match) => new URL(match[1]).host)
check('no third-party script injected into the page (e.g. Web Analytics automatic setup)', injected.length === 0, injected)

console.log('--- staging stays behind its own Access application')
for (const path of ['/', '/admin', '/api/v1/health/live', '/api/v1/auth/me', '/shop']) {
  const r = await get(`https://${STAGING}${path}`)
  const kid = r.location ? new URL(r.location, 'https://x').searchParams.get('kid') : null
  check(`staging ${path} challenged by the staging application`, toAccess(r) && kid === STAGING_AUD, { status: r.status, kidMatches: kid === STAGING_AUD })
}
const stagingWs = await socket(STAGING)
check('staging realtime challenged by Access', stagingWs.status === 302 && stagingWs.to === 'specialfindslb.cloudflareaccess.com', stagingWs)
console.log(`${results.filter(Boolean).length}/${results.length} PASS`)
if (results.includes(false)) process.exitCode = 1
