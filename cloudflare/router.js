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
  if (cloudflareClientIp) headers.set('x-forwarded-for', cloudflareClientIp)

  return new Request(request, { headers })
}

export function containerEnvironment(env) {
  const names = [
    'APP_ORIGIN',
    'DATABASE_URL',
    'EMAIL_DELIVERY',
    'MEDIA_STORAGE',
    'NODE_ENV',
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_BUCKET_NAME',
    'R2_PUBLIC_BASE_URL',
    'R2_SECRET_ACCESS_KEY',
    'RESEND_API_KEY',
    'RESEND_FROM_EMAIL',
    'RESEND_FROM_NAME',
    'TRUST_PROXY',
  ]

  return Object.fromEntries(names.map((name) => {
    const value = env[name]
    if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing Container runtime binding: ${name}.`)
    return [name, value]
  }).concat([['PORT', '3000']]))
}

const notFound = () => new Response('Not found', {
  status: 404,
  headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' },
})

// A build artifact or public file: anything under /assets/, or a last segment with an extension
// (app routes and slugs never contain a dot).
const isStaticPath = (pathname) => isPath(pathname, '/assets') || /\.[A-Za-z0-9]+$/.test(pathname.slice(pathname.lastIndexOf('/') + 1))

export async function routeRequest(request, { assets, backend }) {
  const { pathname } = new URL(request.url)
  if (isPath(pathname, API_PREFIX)) return backend.fetch(containerRequest(request))
  if (isPath(pathname, LOCAL_MEDIA_PREFIX)) return notFound()
  // Assets use not_found_handling "none", so an existing file is served before the Worker runs and
  // only a miss arrives here. A missing static file is a plain uncached 404: an SPA fallback there
  // would be cached as that hashed URL under /assets/*'s year-long immutable policy (a deploy race
  // could leave a visitor with HTML for their CSS). Any other path is an app route: index.html.
  const response = await assets.fetch(request)
  if (response.status !== 404) return response
  if (isStaticPath(pathname)) return notFound()
  return assets.fetch(new Request(new URL('/', request.url), request))
}
