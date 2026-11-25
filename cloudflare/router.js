import { CANONICAL_API_PATH, DEPLOY_ENVIRONMENTS, isApiPath } from '../shared/vocabulary.js'
import { ACCESS_HEADERS, accessGate, refuse } from './access.js'

const API_PREFIX = '/api'
const LOCAL_MEDIA_PREFIX = '/media'

const isPath = (pathname, prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)

function containerRequest(request) {
  const headers = new Headers(request.headers)
  const cloudflareClientIp = headers.get('cf-connecting-ip')

  // Express trusts X-Forwarded-For only after deployment verifies the hop count. Until then,
  // remove the client-supplied chain and rebuild it solely from Cloudflare's edge-owned header.
  headers.delete('forwarded')
  headers.delete('x-forwarded-for')
  // Only the scheduled Worker handler can set this marker; strip every public request's copy.
  headers.delete('x-sf-internal-job')
  // Access credentials and assertions are the edge's business; the Container never sees them.
  for (const name of ACCESS_HEADERS) headers.delete(name)
  if (cloudflareClientIp) headers.set('x-forwarded-for', cloudflareClientIp)

  return new Request(request, { headers })
}

const REQUIRED_CONTAINER_BINDINGS = [
  'APP_ORIGIN',
  'DATABASE_URL',
  'DEPLOY_ENV',
  'EMAIL_DELIVERY',
  'MEDIA_STORAGE',
  'NODE_ENV',
  'R2_ACCOUNT_ID',
  'R2_ACCESS_KEY_ID',
  'R2_BUCKET_NAME',
  'R2_PUBLIC_BASE_URL',
  'R2_SECRET_ACCESS_KEY',
  'TRUST_PROXY',
]

// The explicit Container contract; server/config.js stays the one validator of the values. Resend settings
// reach the Container only when it delivers through Resend, so a sink deployment never holds a key.
export function containerEnvironment(env) {
  const present = (name) => typeof env[name] === 'string' && env[name].trim() !== ''
  const required = [...REQUIRED_CONTAINER_BINDINGS, ...(env.DEPLOY_ENV === 'staging' ? ['DATABASE_ALLOWED_HOSTS'] : [])]
  const optional = [
    'MAINTENANCE_MODE', 'EMAIL_RECIPIENT_ALLOWLIST',
    'R2_STAGING_BUCKET_NAME', 'R2_STAGING_ACCESS_KEY_ID', 'R2_STAGING_SECRET_ACCESS_KEY',
    ...(env.EMAIL_DELIVERY === 'resend' ? ['RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'RESEND_FROM_NAME'] : []),
  ]
  const missing = required.find((name) => !present(name))
  if (missing) throw new Error(`Missing Container runtime binding: ${missing}.`)
  return Object.fromEntries([...required, ...optional.filter(present)].map((name) => [name, env[name]]).concat([['PORT', '3000']]))
}

const plain = (status, text, headers = {}) => new Response(text, {
  status,
  headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers },
})
const notFound = () => plain(404, 'Not found')
const methodNotAllowed = () => plain(405, 'Method not allowed', { Allow: 'GET, HEAD' })

// A build artifact or public file: anything under /assets/, or a last segment with an extension
// (app routes and slugs never contain a dot).
const isStaticPath = (pathname) => isPath(pathname, '/assets') || /\.[A-Za-z0-9]+$/.test(pathname.slice(pathname.lastIndexOf('/') + 1))

const maintenance = () => new Response(JSON.stringify({ error: { code: 'maintenance', message: 'Special Finds is briefly unavailable for maintenance. Please try again soon.' } }), {
  status: 503,
  headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '300', 'X-Content-Type-Options': 'nosniff' },
})

export async function routeRequest(request, { assets, backend, fenced = false }) {
  const { pathname } = new URL(request.url)
  if (isPath(pathname, API_PREFIX)) {
    // The restore fence (MAINTENANCE_MODE=on): no API request or WebSocket reaches the Container except the liveness
    // probe, through which the Container itself reports that it is fenced.
    if (fenced && pathname !== '/api/v1/health/live') return maintenance()
    return backend.fetch(containerRequest(request))
  }
  if (isPath(pathname, LOCAL_MEDIA_PREFIX)) return notFound()
  // Outside the API only reads are served. Refused before the asset lookup, which consumes a request body: scanner
  // POSTs (/graphql, /wp-json) made the index.html fallback below throw on the used request (500, 2026-10-25).
  if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed()
  // Assets use not_found_handling "none", so an existing file is served before the Worker runs and
  // only a miss arrives here. A missing static file is a plain uncached 404: an SPA fallback there
  // would be cached as that hashed URL under /assets/*'s year-long immutable policy (a deploy race
  // could leave a visitor with HTML for their CSS). Any other path is an app route: index.html.
  const response = await assets.fetch(request)
  if (response.status !== 404) return response
  if (isStaticPath(pathname)) return notFound()
  return assets.fetch(new Request(new URL('/', request.url), request))
}

// The Admin surface on production (security sweep B1.3): the Admin and auth APIs, realtime included, and the /admin
// app, whose path is matched case-insensitively because the SPA router is.
const isAdminSurface = (pathname) => isPath(pathname, '/api/v1/admin') || isPath(pathname, '/api/v1/auth') || isPath(pathname.toLowerCase(), '/admin')

/**
 * The Worker entry. An unknown deployment serves nothing. A non-canonical API path is a 404 before anything else
 * (R29). Staging then passes its Access gate on every path. Production serves its Admin surface only on its own host,
 * behind the app's own sign-in and session (owner decision 2026-10-25: no Cloudflare Access in front).
 */
export async function routeDeployment(request, env, adapters, { keys } = {}) {
  if (!DEPLOY_ENVIRONMENTS.includes(env.DEPLOY_ENV)) return refuse(503)
  const url = new URL(request.url)
  // The site lives on its origin; www (a second custom domain of the Worker) redirects there, path and query kept.
  if (URL.canParse(env.APP_ORIGIN) && url.hostname === `www.${new URL(env.APP_ORIGIN).hostname}`) {
    return Response.redirect(`${env.APP_ORIGIN}${url.pathname}${url.search}`, 301)
  }
  const { pathname } = url
  if (isApiPath(pathname) && !CANONICAL_API_PATH.test(pathname)) return notFound()
  const fenced = env.MAINTENANCE_MODE === 'on'
  if (env.DEPLOY_ENV === 'staging') {
    const gated = await accessGate(request, env, { keys })
    if (gated instanceof Response) return gated
    return routeRequest(gated, { ...adapters, fenced })
  }
  if (env.DEPLOY_ENV === 'production' && isAdminSurface(pathname)) {
    if (!URL.canParse(env.APP_ORIGIN)) return refuse(503)
    if (url.host !== new URL(env.APP_ORIGIN).host) return notFound()
  }
  return routeRequest(request, { ...adapters, fenced })
}
