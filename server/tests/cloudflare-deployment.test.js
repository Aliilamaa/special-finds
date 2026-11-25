import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from 'jose'
import { accessIdentityAllowed } from '../../cloudflare/access.js'
import { checkDist } from '../../cloudflare/check-dist.js'
import { buildTarget, renderHeaders } from '../../cloudflare/headers.js'
import { containerEnvironment, routeDeployment, routeRequest } from '../../cloudflare/router.js'

const rootFile = (path) => new URL(`../../${path}`, import.meta.url)

// The asset layer with not_found_handling "none": a file that exists, else a bare 404.
const FILES = {
  '/': ['<!doctype html>', 'text/html', 'no-cache'],
  '/assets/index-abc123.js': ['export {}', 'text/javascript', 'public, max-age=31536000, immutable'],
  '/assets/index-abc123.css': ['body{}', 'text/css', 'public, max-age=31536000, immutable'],
}

function adapters({ backendResponse = new Response('api', { status: 207, headers: { 'Cache-Control': 'no-store' } }) } = {}) {
  const calls = { assets: [], backend: [] }
  return {
    calls,
    assets: {
      async fetch(request) {
        calls.assets.push(request)
        await request.arrayBuffer() // the binding consumes the body, as on Cloudflare
        const file = FILES[new URL(request.url).pathname]
        return file
          ? new Response(file[0], { headers: { 'Content-Type': file[1], 'Cache-Control': file[2] } })
          : new Response(null, { status: 404 })
      },
    },
    backend: {
      fetch(request) {
        calls.backend.push(request)
        return backendResponse
      },
    },
  }
}

test('app routes that match no file fall back to index.html', async () => {
  for (const pathname of ['/shop', '/product/test-product', '/admin/login', '/admin/orders', '/track-order', '/policies/delivery', '/policies/cancellation-and-refund', '/policies/privacy', '/policies/terms-and-conditions', '/does-not-exist', '/assets-guide']) {
    const adapter = adapters()
    const response = await routeRequest(new Request(`https://specialfindslb.com${pathname}?q=1`), adapter)
    assert.equal(response.status, 200, pathname)
    assert.equal(response.headers.get('content-type'), 'text/html', pathname)
    assert.equal(await response.text(), '<!doctype html>')
    assert.equal(new URL(adapter.calls.assets.at(-1).url).pathname, '/', pathname)
    assert.equal(adapter.calls.backend.length, 0, pathname)
  }
})

test('an existing asset passes through untouched, keeping its immutable caching', async () => {
  for (const pathname of ['/assets/index-abc123.js', '/assets/index-abc123.css']) {
    const adapter = adapters()
    const response = await routeRequest(new Request(`https://specialfindslb.com${pathname}`), adapter)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable')
    assert.equal(adapter.calls.assets.length, 1)
  }
})

test('a missing static file is an uncached 404, never index.html', async () => {
  const missing = ['/assets/index-gone99.js', '/assets/index-gone99.css', '/assets/index-gone99.js.map', '/assets/inter-latin-gone.woff2',
    '/assets/logo-gone.png', '/assets/nested/chunk.mjs', '/assets/', '/assets', '/favicon.ico', '/robots.txt', '/img/photo.webp', '/app.js', '/styles.css']
  for (const pathname of missing) {
    const adapter = adapters()
    const response = await routeRequest(new Request(`https://specialfindslb.com${pathname}`), adapter)
    assert.equal(response.status, 404, pathname)
    assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8', pathname)
    assert.equal(response.headers.get('cache-control'), 'no-store', pathname)
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff', pathname)
    assert.doesNotMatch(await response.text(), /<!doctype html>/i, pathname)
    assert.equal(adapter.calls.assets.length, 1, pathname) // the one lookup; no fallback fetch
  }
})

// Scanners POST to /graphql, /wp-json and the like; production answered with a Worker exception (500) on 2026-10-25.
test('outside the API, any method but GET or HEAD is a plain uncached 405 that touches neither assets nor the Container', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    for (const pathname of ['/graphql', '/graphql/api', '/wp-json', '/wp-json/wp/v2/users', '/.rt/verify', '/', '/shop', '/admin/login', '/assets/index-abc123.js', '/favicon.ico']) {
      const adapter = adapters()
      const response = await routeRequest(new Request(`https://specialfindslb.com${pathname}`, { method, body: '{"query":"{__typename}"}' }), adapter)
      assert.equal(response.status, 405, `${method} ${pathname}`)
      assert.equal(response.headers.get('allow'), 'GET, HEAD')
      assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8')
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
      assert.deepEqual([adapter.calls.assets.length, adapter.calls.backend.length], [0, 0], `${method} ${pathname}`)
    }
  }
  const head = adapters()
  assert.equal((await routeRequest(new Request('https://specialfindslb.com/shop', { method: 'HEAD' }), head)).status, 200, 'HEAD still reads pages')
})

test('API and both existing health endpoints route only to the backend', async () => {
  for (const pathname of ['/api', '/api/v1/health/live', '/api/v1/health', '/api/v1/products']) {
    const adapter = adapters()
    const response = await routeRequest(new Request(`https://specialfindslb.com${pathname}`), adapter)
    assert.equal(response.status, 207)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(adapter.calls.backend.length, 1, pathname)
    assert.equal(adapter.calls.assets.length, 0, pathname)
  }
})

test('legacy local media paths never fall through to SPA HTML', async () => {
  for (const pathname of ['/media', '/media/opaque-key']) {
    const adapter = adapters()
    const response = await routeRequest(new Request(`https://specialfindslb.com${pathname}`), adapter)
    assert.equal(response.status, 404)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(adapter.calls.backend.length, 0)
    assert.equal(adapter.calls.assets.length, 0)
  }
})

test('API requests preserve normal data while stripping forged internal-job headers', async () => {
  for (const method of ['POST', 'PATCH', 'DELETE']) {
    const adapter = adapters()
    const body = method === 'PATCH' ? new Uint8Array([0, 1, 2, 255]) : JSON.stringify({ method })
    const request = new Request('https://specialfindslb.com/api/v1/resource?include=one', {
      method,
      headers: {
        'Content-Type': method === 'PATCH' ? 'application/octet-stream' : 'application/json',
        Cookie: 'sf_admin=opaque-session',
        Origin: 'https://specialfindslb.com',
        'X-Request-ID': 'request-id',
        'X-SF-Internal-Job': 'staged-media-cleanup-v1',
      },
      body,
    })
    await routeRequest(request, adapter)
    const forwarded = adapter.calls.backend[0]
    assert.equal(forwarded.method, method)
    assert.equal(new URL(forwarded.url).search, '?include=one')
    assert.equal(forwarded.headers.get('cookie'), 'sf_admin=opaque-session')
    assert.equal(forwarded.headers.get('origin'), 'https://specialfindslb.com')
    assert.equal(forwarded.headers.get('x-request-id'), 'request-id')
    assert.equal(forwarded.headers.get('x-sf-internal-job'), null)
    assert.deepEqual(new Uint8Array(await forwarded.arrayBuffer()), new Uint8Array(body instanceof Uint8Array ? body : new TextEncoder().encode(body)))
  }

  const adapter = adapters()
  await routeRequest(new Request('https://specialfindslb.com/api/v1/health'), adapter)
  assert.equal(adapter.calls.backend[0].method, 'GET')
})

test('the adapter preserves the exact backend response object and status', async () => {
  const backendResponse = new Response('created', { status: 201, headers: { Location: '/api/v1/orders/1' } })
  const adapter = adapters({ backendResponse })
  const response = await routeRequest(new Request('https://specialfindslb.com/api/v1/orders'), adapter)
  assert.equal(response, backendResponse)
  assert.equal(response.status, 201)
  assert.equal(response.headers.get('location'), '/api/v1/orders/1')
})

test('raw Admin media upload bytes reach the backend unchanged', async () => {
  const adapter = adapters()
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3])
  const request = new Request('https://specialfindslb.com/api/v1/admin/media', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': 'photo.jpg',
      Origin: 'https://specialfindslb.com',
    },
    body: bytes,
  })
  await routeRequest(request, adapter)
  const forwarded = adapter.calls.backend[0]
  assert.equal(forwarded.headers.get('content-type'), 'application/octet-stream')
  assert.equal(forwarded.headers.get('x-file-name'), 'photo.jpg')
  assert.deepEqual(new Uint8Array(await forwarded.arrayBuffer()), bytes)
})

test('production: the realtime upgrade passes to the same backend without Worker-side auth (WP2 adds it)', async () => {
  const upgradeResponse = { status: 101, webSocket: { accepted: true } }
  const adapter = adapters({ backendResponse: upgradeResponse })
  const request = new Request('https://specialfindslb.com/api/v1/admin/realtime', {
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      Cookie: 'sf_admin=opaque-session',
      Origin: 'https://specialfindslb.com',
    },
  })
  const response = await routeRequest(request, adapter)
  const forwarded = adapter.calls.backend[0]
  assert.equal(response, upgradeResponse)
  assert.equal(forwarded.headers.get('upgrade'), 'websocket')
  assert.equal(forwarded.headers.get('connection'), 'Upgrade')
  assert.equal(forwarded.headers.get('cookie'), 'sf_admin=opaque-session')
  assert.equal(forwarded.headers.get('origin'), 'https://specialfindslb.com')
})

test('client-controlled forwarding chains are replaced by Cloudflare client IP', async () => {
  const adapter = adapters()
  const request = new Request('https://specialfindslb.com/api/v1/auth/login', {
    headers: {
      'CF-Connecting-IP': '203.0.113.42',
      Forwarded: 'for=198.51.100.9',
      'X-Forwarded-For': '198.51.100.9, 192.0.2.8',
    },
  })
  await routeRequest(request, adapter)
  const headers = adapter.calls.backend[0].headers
  assert.equal(headers.get('x-forwarded-for'), '203.0.113.42')
  assert.equal(headers.has('forwarded'), false)
})

test('no forwarding identity is invented when Cloudflare client IP is absent', async () => {
  const adapter = adapters()
  const request = new Request('https://specialfindslb.com/api/v1/auth/login', {
    headers: { 'X-Forwarded-For': '198.51.100.9' },
  })
  await routeRequest(request, adapter)
  assert.equal(adapter.calls.backend[0].headers.has('x-forwarded-for'), false)
})

test('Container environment is the explicit runtime contract: no test database, Resend values only when delivering', () => {
  const base = {
    APP_ORIGIN: 'https://specialfindslb.com',
    DATABASE_URL: 'postgresql://example.invalid/app',
    DEPLOY_ENV: 'production',
    EMAIL_DELIVERY: 'resend',
    MEDIA_STORAGE: 'r2',
    NODE_ENV: 'production',
    R2_ACCOUNT_ID: 'account',
    R2_ACCESS_KEY_ID: 'access',
    R2_BUCKET_NAME: 'special-finds-media',
    R2_PUBLIC_BASE_URL: 'https://media.specialfindslb.com',
    R2_SECRET_ACCESS_KEY: 'secret',
    TRUST_PROXY: '1',
  }
  const resend = { RESEND_API_KEY: 're_placeholder', RESEND_FROM_EMAIL: 'orders@specialfindslb.com', RESEND_FROM_NAME: 'Special Finds' }
  const result = containerEnvironment({ ...base, ...resend, TEST_DATABASE_URL: 'must-not-pass', ACCESS_AUD: 'worker-only' })
  assert.deepEqual(result, { ...base, ...resend, PORT: '3000' })
  assert.equal('TEST_DATABASE_URL' in result, false)
  for (const name of ['TRUST_PROXY', 'DEPLOY_ENV', 'DATABASE_URL']) assert.throws(() => containerEnvironment({ ...base, [name]: '' }), new RegExp(name))

  // A sink deployment never receives a Resend key, even one still bound to the Worker; staging needs its host allowlist.
  const staging = { ...base, DEPLOY_ENV: 'staging', EMAIL_DELIVERY: 'sink', DATABASE_ALLOWED_HOSTS: 'ep-staging.example.neon.tech' }
  assert.deepEqual(containerEnvironment({ ...staging, ...resend }), { ...staging, PORT: '3000' })
  assert.throws(() => containerEnvironment({ ...staging, DATABASE_ALLOWED_HOSTS: '' }), /DATABASE_ALLOWED_HOSTS/)
  assert.equal(containerEnvironment({ ...staging, EMAIL_RECIPIENT_ALLOWLIST: 'owner@example.com' }).EMAIL_RECIPIENT_ALLOWLIST, 'owner@example.com')
})

test('Wrangler config is non-secret, single-instance and SPA-safe, with the apex and www as its only ingress', async () => {
  const config = JSON.parse(await readFile(rootFile('wrangler.jsonc'), 'utf8'))
  assert.equal(config.workers_dev, false)
  assert.equal(config.preview_urls, false)
  assert.deepEqual(config.triggers.crons, ['0 * * * *'])
  assert.deepEqual(config.env.staging.triggers.crons, [])
  assert.deepEqual(config.routes, [{ pattern: 'specialfindslb.com', custom_domain: true }, { pattern: 'www.specialfindslb.com', custom_domain: true }])
  // Every deploy rebuilds dist/ for production and refuses an artifact built for anything else.
  assert.equal(config.build.command, 'npm run build && node cloudflare/check-dist.js production')
  assert.equal(config.vars.DEPLOY_ENV, 'production')
  // WP5/B6.4: Worker and Container logs on, Worker invocation logs off (they would record request URLs, R16).
  for (const environment of [config, config.env.staging]) {
    assert.deepEqual(environment.observability, { enabled: true, logs: { enabled: true, invocation_logs: false } })
    assert.deepEqual(environment.containers[0].observability, { logs: { enabled: true } })
  }
  assert.equal(config.containers[0].max_instances, 1)
  assert.equal(config.containers[0].image, './Dockerfile')
  // Unconstrained, staging started in Newark (~85 ms per query to Neon Frankfurt); EEUR measured Berlin (~13 ms).
  assert.deepEqual(config.containers[0].constraints, { regions: ['EEUR'] })
  // The Worker owns the SPA fallback, so a missing static file can 404 instead of caching HTML (router.js).
  assert.equal(config.assets.not_found_handling, 'none')
  assert.deepEqual(config.assets.run_worker_first, ['/api', '/api/*', '/media', '/media/*'])
  assert.equal(config.vars.NODE_ENV, 'production')
  assert.equal(config.vars.APP_ORIGIN, 'https://specialfindslb.com')
  assert.equal(config.vars.R2_BUCKET_NAME, 'special-finds-media-production', 'a new, empty bucket; the retained one keeps old QA uploads')
  assert.equal(config.vars.R2_STAGING_BUCKET_NAME, 'special-finds-media-quarantine-production')
  // The production Admin surface's Access application (path-based on the apex, 2026-10-25).
  assert.deepEqual([config.vars.ACCESS_TEAM_DOMAIN, config.vars.ACCESS_AUD], ['specialfindslb.cloudflareaccess.com', 'f35b2a74e78d0020772e83f16fa6ae8ee24285b7b317a1e7e0027ddfa95b1a4a'])
  assert.equal(config.vars.TRUST_PROXY, '1')
  for (const name of ['DATABASE_URL', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_STAGING_ACCESS_KEY_ID', 'R2_STAGING_SECRET_ACCESS_KEY', 'RESEND_API_KEY']) {
    assert.equal(name in config.vars, false, name)
  }
})

test('Wrangler staging has no public URL, runs the Worker first on every path, sinks email and uses only placeholder origins', async () => {
  const config = JSON.parse(await readFile(rootFile('wrangler.jsonc'), 'utf8'))
  const staging = config.env.staging
  assert.equal(staging.name, 'special-finds-staging')
  assert.equal(staging.workers_dev, false)
  assert.equal(staging.preview_urls, false)
  // Its only ingress: the custom domain behind the Access application (WP1-B). Production attaches nothing yet.
  assert.deepEqual(staging.routes, [{ pattern: 'staging.specialfindslb.com', custom_domain: true }])
  assert.equal('route' in staging, false)
  assert.equal(staging.build.command, 'npm run build:staging && node cloudflare/check-dist.js staging')
  // The Access gate must see assets and app routes too, not only /api and /media.
  assert.deepEqual(staging.assets, { ...config.assets, run_worker_first: true })
  assert.deepEqual(staging.containers, config.containers)
  assert.deepEqual(staging.exports, config.exports)
  assert.equal(staging.durable_objects.bindings[0].name, 'BACKEND_CONTAINER')
  assert.equal(staging.durable_objects.bindings[0].class_name, 'BackendContainer')
  assert.equal('script_name' in staging.durable_objects.bindings[0], false)
  // WP1-B (2026-10-23): the staging host behind the Access application, its public synthetic-media host, and the
  // Zero Trust team and application audience. DATABASE_ALLOWED_HOSTS is the staging Neon project's direct endpoint (never -pooler).
  assert.deepEqual(staging.vars, {
    NODE_ENV: 'production',
    DEPLOY_ENV: 'staging',
    APP_ORIGIN: 'https://staging.specialfindslb.com',
    TRUST_PROXY: '1',
    MEDIA_STORAGE: 'r2',
    R2_BUCKET_NAME: 'special-finds-media-staging',
    R2_PUBLIC_BASE_URL: 'https://staging-media.specialfindslb.com',
    EMAIL_DELIVERY: 'sink',
    MAINTENANCE_MODE: 'off',
    ACCESS_TEAM_DOMAIN: 'specialfindslb.cloudflareaccess.com',
    ACCESS_AUD: '2a65585fd224c2d38303475fe81ca3b1869e19cea57a9f9bf408a8fb1eac8c7a',
    DATABASE_ALLOWED_HOSTS: 'ep-muddy-firefly-b9krbmks.c-7.eu-central-1.aws.neon.tech',
  })
  for (const name of ['DATABASE_URL', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'RESEND_API_KEY', 'RESEND_FROM_EMAIL', 'ACCESS_ALLOWED_EMAILS', 'ACCESS_SERVICE_CLIENT_ID']) {
    assert.equal(name in staging.vars, false, name)
  }
})

test('Docker runtime is lockfile-built, production-only, non-root, and exec-form Node', async () => {
  const dockerfile = await readFile(rootFile('Dockerfile'), 'utf8')
  assert.match(dockerfile, /npm ci --omit=dev/)
  assert.equal(dockerfile.match(/^FROM node:22-bookworm-slim@sha256:[0-9a-f]{64} AS /gm)?.length, 2, 'both stages pinned by digest')
  assert.match(dockerfile, /USER node/)
  assert.match(dockerfile, /EXPOSE 3000/)
  assert.match(dockerfile, /CMD \["node", "server\/server\.js"\]/)
  assert.doesNotMatch(dockerfile, /db:migrate|\.env|TEST_DATABASE_URL|npm run server:dev/)

  const dockerignore = await readFile(rootFile('.dockerignore'), 'utf8')
  for (const pattern of ['node_modules', 'dist', '.git', '.env', 'server/tests', 'server/uploads', '.claude', '.impeccable', '*.log']) {
    assert.match(dockerignore, new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'), pattern)
  }
  assert.match(dockerignore, /^server\/db\/setup-local\.sql$/m)
})

test('static headers enforce CSP, SPA freshness, and immutable hashed assets', async () => {
  const headers = renderHeaders(buildTarget('production'))
  // public/_headers as last committed (44b7a60, sha256 de7f4b0e…) with one change, WP5's base-uri 'none' (R18).
  assert.equal(createHash('sha256').update(headers.replace("base-uri 'none'", "base-uri 'self'")).digest('hex'), 'de7f4b0e7a0dfce83223264b870d1b1e241148fd52eba4efb66a28d12dc0520c')
  assert.equal(createHash('sha256').update(headers).digest('hex'), '1c91c71f6c366afa740accd5e3397466f5e85ee2096a9339a14226c39c8cbc1b')
  assert.match(headers, /base-uri 'none'/)
  assert.match(headers, /Content-Security-Policy:/)
  assert.match(headers, /script-src 'self'/)
  assert.doesNotMatch(headers, /unsafe-eval|default-src \*/)
  assert.match(headers, /img-src 'self' https:\/\/media\.specialfindslb\.com data: blob:/)
  assert.match(headers, /connect-src 'self' wss:\/\/specialfindslb\.com/)
  assert.match(headers, /font-src 'self';/)
  assert.doesNotMatch(headers, /googleapis|gstatic/, 'fonts are self-hosted: no third-party font or stylesheet host')
  assert.match(headers, /X-Content-Type-Options: nosniff/)
  assert.match(headers, /frame-ancestors 'none'/)
  assert.match(headers, /\/assets\/\*[\s\S]*max-age=31536000, immutable/)
  assert.match(headers, /\/index\.html[\s\S]*Cache-Control: no-cache/)
})

test('Worker uses one named Container and its WebSocket-capable fetch method', async () => {
  const worker = await readFile(rootFile('cloudflare/worker.js'), 'utf8')
  assert.match(worker, /getContainer\(env\.BACKEND_CONTAINER, 'primary'\)/)
  assert.match(worker, /backend:/)
  assert.match(worker, /defaultPort = 3000/)
  assert.match(worker, /pingEndpoint = 'localhost\/api\/v1\/health\/live'/)
  assert.doesNotMatch(worker, /containerFetch|new WebSocket|Authorization/)
  assert.match(worker, /routeDeployment\(request, env,/)
  assert.match(worker, /staged media cleanup dispatch failed/)
  assert.match(worker, /throw Object\.assign\(new Error\(`Staged media cleanup returned HTTP/)
  assert.doesNotMatch(await readFile(rootFile('cloudflare/access.js'), 'utf8'), /Authorization/)
  // A running Container started from another configuration (credentials, MAINTENANCE_MODE) is stopped when the object
  // starts on a new Worker version; rehearsed on Cloudflare 2026-10-23. Staging sleeps when idle, production never.
  assert.match(worker, /if \(ctx\.container\.running && await ctx\.storage\.get\('configuration'\) !== this\.configuration\) await this\.stop\(\)/)
  assert.match(worker, /onStart\(\) \{\s+return this\.ctx\.storage\.put\('configuration', this\.configuration\)/)
  assert.match(worker, /this\.keepAlive = env\.DEPLOY_ENV !== 'staging'\s+this\.sleepAfter = this\.keepAlive \? '24h' : '15m'/)
  // Staging's idle deadline survives an object reset while the instance runs (seen on Cloudflare 2026-10-24).
  assert.match(worker, /if \(this\.resetWhileRunning && saved < this\.sleepAfterMs && this\.inflightRequests === 0\) this\.sleepAfterMs = saved/)
  assert.match(worker, /await this\.ctx\.storage\.put\('idleStopAt', this\.sleepAfterMs\)/)
})

// --- WP1: the staging Access gate (STAGING-IDENTITY) ---

const TEAM = 'specialfinds.cloudflareaccess.com'
const AUD = 'a1b2c3d4'.repeat(8)
const STAGING_HOST = 'https://staging.special-finds.invalid'
const STAGING = {
  DEPLOY_ENV: 'staging',
  APP_ORIGIN: STAGING_HOST,
  ACCESS_TEAM_DOMAIN: TEAM,
  ACCESS_AUD: AUD,
  ACCESS_ALLOWED_EMAILS: 'owner@example.com, second@example.com',
  ACCESS_SERVICE_CLIENT_ID: 'harness-client.access',
}
const HUMAN = { sub: '7335d417-61da-459d-899c-0a01c76a2f94', email: 'Owner@Example.com', type: 'app' }
const MACHINE = { sub: '', common_name: 'harness-client.access', type: 'app' }
const signing = await generateKeyPair('RS256')
const keys = createLocalJWKSet({ keys: [{ ...await exportJWK(signing.publicKey), kid: 'access-1', alg: 'RS256' }] })
const now = () => Math.floor(Date.now() / 1000)

async function accessToken(claims, { key = signing.privateKey, alg = 'RS256', issuer = `https://${TEAM}`, audience = AUD, expires = now() + 300 } = {}) {
  let jwt = new SignJWT(claims).setProtectedHeader({ alg, kid: 'access-1' }).setIssuedAt()
  if (issuer) jwt = jwt.setIssuer(issuer)
  if (audience) jwt = jwt.setAudience(audience)
  if (expires) jwt = jwt.setExpirationTime(expires)
  return jwt.sign(key)
}

async function staged(path, { token, env = STAGING, origin = STAGING_HOST, headers = {}, keySet = keys } = {}) {
  const adapter = adapters()
  const request = new Request(`${origin}${path}`, {
    headers: { ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}), 'Cf-Access-Client-Id': 'id', 'Cf-Access-Client-Secret': 'secret', Cookie: 'sf_admin=session', ...headers },
  })
  const response = await routeDeployment(request, env, adapter, { keys: keySet })
  return { response, adapter, forwarded: [...adapter.calls.assets, ...adapter.calls.backend] }
}
const UPGRADE = { Connection: 'Upgrade', Upgrade: 'websocket', Origin: STAGING_HOST }

test('staging: an allowlisted human or the service token reaches assets, app routes, API and realtime, without Access headers', async () => {
  for (const claims of [HUMAN, MACHINE]) {
    const token = await accessToken(claims)
    for (const [path, headers] of [['/'], ['/shop'], ['/assets/index-abc123.js'], ['/api/v1/health/live'], ['/api/v1/admin/realtime', UPGRADE]]) {
      const { response, forwarded } = await staged(path, { token, headers })
      assert.notEqual(response.status, 403, `${claims.sub || 'machine'} ${path}`)
      assert.ok(forwarded.length >= 1, path)
      for (const request of forwarded) {
        for (const name of ['cf-access-jwt-assertion', 'cf-access-client-id', 'cf-access-client-secret']) assert.equal(request.headers.has(name), false, `${path} ${name}`)
        assert.equal(request.headers.get('cookie'), 'sf_admin=session', 'the app session still decides Admin access')
      }
    }
    const upgrade = await staged('/api/v1/admin/realtime', { token, headers: UPGRADE })
    assert.equal(upgrade.adapter.calls.backend[0].headers.get('upgrade'), 'websocket')
  }
})

test('staging refuses a missing, malformed, forged or unacceptable token with 403 before anything is routed', async () => {
  const other = await generateKeyPair('RS256')
  const elliptic = await generateKeyPair('ES256')
  const cases = {
    missing: undefined,
    malformed: 'not.a.token',
    'bad signature': await accessToken(HUMAN, { key: other.privateKey }),
    'not RS256': await accessToken(HUMAN, { key: elliptic.privateKey, alg: 'ES256' }),
    unsigned: new UnsecuredJWT(HUMAN).setIssuer(`https://${TEAM}`).setAudience(AUD).setExpirationTime(now() + 300).encode(),
    'wrong issuer': await accessToken(HUMAN, { issuer: 'https://other.cloudflareaccess.com' }),
    'no issuer': await accessToken(HUMAN, { issuer: null }),
    'wrong audience': await accessToken(HUMAN, { audience: 'b'.repeat(64) }),
    'missing exp': await accessToken(HUMAN, { expires: null }),
    expired: await accessToken(HUMAN, { expires: now() - 120 }),
    'future nbf': await accessToken({ ...HUMAN, nbf: now() + 3600 }),
    'unlisted email': await accessToken({ ...HUMAN, email: 'intruder@example.com' }),
    'human without email': await accessToken({ sub: HUMAN.sub }),
    'human with common_name': await accessToken({ ...HUMAN, common_name: MACHINE.common_name }),
    'machine with another client': await accessToken({ ...MACHINE, common_name: 'other-client.access' }),
    'machine carrying an email': await accessToken({ ...MACHINE, email: 'owner@example.com' }),
  }
  for (const [name, token] of Object.entries(cases)) {
    for (const [path, headers] of [['/'], ['/assets/index-abc123.js'], ['/api/v1/health'], ['/api/v1/admin/realtime', UPGRADE]]) {
      const { response, forwarded } = await staged(path, { token, headers })
      assert.equal(response.status, 403, `${name} ${path}`)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(forwarded.length, 0, `${name} ${path}: nothing reaches assets or the backend`)
    }
  }
})

test('staging: a foreign host is 404; missing configuration or unreachable team keys are 503; nothing is forwarded', async () => {
  const token = await accessToken(HUMAN)
  const foreign = await staged('/api/v1/health', { token, origin: 'https://special-finds-staging.example.workers.dev' })
  assert.deepEqual([foreign.response.status, foreign.forwarded.length], [404, 0])

  const config = JSON.parse(await readFile(rootFile('wrangler.jsonc'), 'utf8'))
  const broken = [
    ...['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD', 'ACCESS_ALLOWED_EMAILS', 'ACCESS_SERVICE_CLIENT_ID', 'APP_ORIGIN'].map((name) => ({ ...STAGING, [name]: '' })),
    { ...STAGING, ACCESS_TEAM_DOMAIN: `https://${TEAM}` },
    { ...STAGING, ACCESS_TEAM_DOMAIN: 'specialfinds.example.com' },
    { ...config.env.staging.vars }, // the committed placeholders: Access values are still empty
  ]
  for (const env of broken) {
    const { response, forwarded } = await staged('/', { token, env, origin: env.APP_ORIGIN || STAGING_HOST })
    assert.deepEqual([response.status, forwarded.length], [503, 0], JSON.stringify(env))
  }
  const unreachable = await staged('/', { token, keySet: async () => { throw new TypeError('fetch failed') } })
  assert.deepEqual([unreachable.response.status, unreachable.forwarded.length], [503, 0])
})

test('the identity policy admits a service token only on staging', () => {
  const policy = { allowedEmails: ['owner@example.com'], serviceClientId: MACHINE.common_name }
  assert.equal(accessIdentityAllowed(MACHINE, { ...policy, deployEnv: 'staging' }), true)
  assert.equal(accessIdentityAllowed(MACHINE, { ...policy, deployEnv: 'production' }), false)
  assert.equal(accessIdentityAllowed(HUMAN, { ...policy, deployEnv: 'production' }), true)
})

test('production: the public storefront needs no Access; an unknown deployment serves nothing', async () => {
  for (const [path, served] of [['/', 'assets'], ['/shop', 'assets'], ['/track-order', 'assets'], ['/api/v1/health', 'backend'], ['/api/v1/storefront/products', 'backend']]) {
    const adapter = adapters()
    const response = await routeDeployment(new Request(`https://specialfindslb.com${path}`), { DEPLOY_ENV: 'production' }, adapter)
    assert.equal(response.status, path.startsWith('/api') ? 207 : 200, path)
    assert.ok(adapter.calls[served].length >= 1, path) // an app route is a miss, then the index.html fallback
    assert.equal(adapter.calls[served === 'assets' ? 'backend' : 'assets'].length, 0, path)
  }
  for (const DEPLOY_ENV of [undefined, '', 'prod', 'Staging']) {
    const adapter = adapters()
    const response = await routeDeployment(new Request('https://specialfindslb.com/'), { DEPLOY_ENV }, adapter)
    assert.deepEqual([response.status, adapter.calls.assets.length + adapter.calls.backend.length], [503, 0], String(DEPLOY_ENV))
  }
})

test('the restore fence: MAINTENANCE_MODE=on keeps every API request and upgrade away from the Container, except the liveness probe', async () => {
  // Admin paths (realtime included) pass the Access gate first in production; the fence then applies the same way.
  for (const path of ['/api/v1/storefront/products', '/api/v1/storefront/orders', '/api/v1/health', '/api/v1/admin/realtime', '/api/v1/admin/orders']) {
    const adapter = adapters()
    const request = new Request(`https://specialfindslb.com${path}`, { headers: path.endsWith('realtime') ? { Upgrade: 'websocket' } : {} })
    const response = path.startsWith('/api/v1/admin') ? await routeRequest(request, { ...adapter, fenced: true }) : await routeDeployment(request, { DEPLOY_ENV: 'production', MAINTENANCE_MODE: 'on' }, adapter)
    assert.equal(response.status, 503, path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal((await response.json()).error.code, 'maintenance')
    assert.equal(adapter.calls.backend.length, 0, `${path} never reaches the Container`)
  }
  const probe = adapters()
  assert.equal((await routeDeployment(new Request('https://specialfindslb.com/api/v1/health/live'), { DEPLOY_ENV: 'production', MAINTENANCE_MODE: 'on' }, probe)).status, 207)
  assert.equal(probe.calls.backend.length, 1, 'the liveness probe reaches the Container, which reports it is fenced')
  const shop = adapters()
  assert.equal((await routeDeployment(new Request('https://specialfindslb.com/shop'), { DEPLOY_ENV: 'production', MAINTENANCE_MODE: 'on' }, shop)).status, 200, 'static pages still load')
  const open = adapters()
  assert.equal((await routeDeployment(new Request('https://specialfindslb.com/api/v1/storefront/products'), { DEPLOY_ENV: 'production', MAINTENANCE_MODE: 'off' }, open)).status, 207)
  // The Container receives the switch too.
  assert.equal(containerEnvironment({ NODE_ENV: 'production', DEPLOY_ENV: 'production', APP_ORIGIN: 'https://specialfindslb.com', TRUST_PROXY: '1', DATABASE_URL: 'postgresql://u:p@h/d', MEDIA_STORAGE: 'r2', R2_ACCOUNT_ID: 'a', R2_ACCESS_KEY_ID: 'b', R2_SECRET_ACCESS_KEY: 'c', R2_BUCKET_NAME: 'special-finds-media', R2_PUBLIC_BASE_URL: 'https://media.specialfindslb.com', EMAIL_DELIVERY: 'disabled', MAINTENANCE_MODE: 'on' }).MAINTENANCE_MODE, 'on')
})

// --- WP2: the production Admin surface (security sweep B1.3; T-L07, T-B08 at the Worker) ---

// Production's Admin relies on the app's sign-in, without Cloudflare Access in front (owner decision 2026-10-25).
const PRODUCTION = { DEPLOY_ENV: 'production', APP_ORIGIN: 'https://specialfindslb.com' }
async function production(path, { token, host = 'https://specialfindslb.com', env = PRODUCTION, headers = {} } = {}) {
  const adapter = adapters()
  const request = new Request(`${host}${path}`, { headers: { ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}), Cookie: 'sf_admin=session', ...headers } })
  const response = await routeDeployment(request, env, adapter, { keys })
  return { response, forwarded: [...adapter.calls.assets, ...adapter.calls.backend] }
}
const ADMIN_SURFACE = [['/api/v1/admin/orders'], ['/api/v1/admin'], ['/api/v1/auth/login'], ['/api/v1/auth'], ['/api/v1/admin/realtime', UPGRADE], ['/admin'], ['/admin/orders'], ['/Admin/Login'], ['/ADMIN']]

test('production: www redirects to the apex with its path and query, before anything is served or gated', async () => {
  for (const path of ['/', '/shop/bags?sort=new', '/admin/orders', '/api/v1/health/live']) {
    const { response, forwarded } = await production(path, { host: 'https://www.specialfindslb.com' })
    assert.deepEqual([response.status, response.headers.get('location'), forwarded.length], [301, `https://specialfindslb.com${path}`, 0], path)
  }
  const apex = await production('/')
  assert.notEqual(apex.response.status, 301)
})

test('production Admin surface reaches the app without an Access token (its session protects it), and Access headers never reach the Container', async () => {
  const human = await accessToken(HUMAN)
  for (const [path, headers] of ADMIN_SURFACE) {
    for (const token of [undefined, human, 'forged.jwt.value']) {
      const reached = await production(path, { token, headers: { ...headers, 'Cf-Access-Client-Id': 'x', 'Cf-Access-Client-Secret': 'y' } })
      assert.ok(reached.forwarded.length >= 1 && reached.response.status !== 403, `${path} with ${token ? 'a token' : 'no token'}`)
      for (const request of reached.forwarded.filter((r) => new URL(r.url).pathname.startsWith('/api/'))) {
        for (const name of ['cf-access-jwt-assertion', 'cf-access-client-id', 'cf-access-client-secret']) assert.equal(request.headers.has(name), false, `${path}: ${name}`)
      }
    }
  }
})

test('production serves its Admin surface only on its own host, needs no Access settings, and fails closed without its origin', async () => {
  const human = await accessToken(HUMAN)
  // www only redirects to the apex (above); any other host gets nothing.
  for (const [host, status] of [['https://www.specialfindslb.com', 301], ['https://special-finds.example.workers.dev', 404]]) {
    for (const [path] of ADMIN_SURFACE) {
      const { response, forwarded } = await production(path, { token: human, host })
      assert.deepEqual([response.status, forwarded.length], [status, 0], `${host}${path}`)
    }
  }
  // Without a usable origin the Admin surface fails closed; the storefront stays up.
  for (const origin of ['', 'not a url']) {
    const env = { ...PRODUCTION, APP_ORIGIN: origin }
    const admin = await production('/api/v1/admin/orders', { env })
    assert.deepEqual([admin.response.status, admin.forwarded.length], [503, 0], origin)
    assert.equal((await production('/api/v1/storefront', { env })).response.status, 207, `${origin}: the storefront stays up`)
  }
  // Leftover Access settings change nothing: no token is required or checked.
  assert.equal((await production('/api/v1/auth/me', { env: { ...PRODUCTION, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ACCESS_ALLOWED_EMAILS: 'owner@example.com' } })).response.status, 207)
})

test('T-B08 at the Worker: case, slash, empty-segment and version variants of API paths are a no-store 404 everywhere', async () => {
  const variants = ['/api/v1/AUTH/login', '/api/v1/auth/login/', '/api/v1/Admin/orders', '/api/v1/admin//orders', '/API/v1/auth/login', '/api/V1/admin/orders',
    '/api/v1/auth/%6cogin', '/api/v1/admin/orders%2F1', '/api', '/api/', '/api/v2/admin/orders', '/api/v1/', '/api/v1/admin/realtime/']
  const human = await accessToken(HUMAN)
  for (const env of [PRODUCTION, { DEPLOY_ENV: 'development' }, STAGING]) {
    for (const path of variants) {
      const host = env === STAGING ? STAGING_HOST : 'https://specialfindslb.com'
      const adapter = adapters()
      const response = await routeDeployment(new Request(`${host}${path}`, { headers: { 'Cf-Access-Jwt-Assertion': human } }), env, adapter, { keys })
      assert.deepEqual([response.status, adapter.calls.backend.length + adapter.calls.assets.length], [404, 0], `${env.DEPLOY_ENV} ${path}`)
      assert.equal(response.headers.get('cache-control'), 'no-store')
    }
  }
  // Dot segments arrive resolved (URL parsing), so they reach the same route as the canonical path.
  const resolved = await production('/api/v1/admin/%2e%2e/auth/login')
  assert.deepEqual([resolved.response.status, resolved.forwarded.map((r) => new URL(r.url).pathname)], [207, ['/api/v1/auth/login']])
})

test('a scanner POST outside the API is a 405 only after every gate: API 404, Admin host, staging Access', async () => {
  const post = (url, env, token) => {
    const adapter = adapters()
    const request = new Request(url, { method: 'POST', body: '{}', headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {} })
    return routeDeployment(request, env, adapter, { keys }).then((response) => [response.status, adapter.calls.assets.length + adapter.calls.backend.length])
  }
  for (const path of ['/graphql', '/wp-json/wp/v2/users', '/.rt/verify', '/admin', '/Admin/Login']) {
    assert.deepEqual(await post(`https://specialfindslb.com${path}`, PRODUCTION), [405, 0], path)
    assert.deepEqual(await post(`${STAGING_HOST}${path}`, STAGING), [403, 0], `staging ${path}: Access refuses first`)
    assert.deepEqual(await post(`${STAGING_HOST}${path}`, STAGING, await accessToken(HUMAN)), [405, 0], `staging ${path}`)
  }
  assert.deepEqual(await post('https://special-finds.example.workers.dev/admin', PRODUCTION), [404, 0], 'Admin host check first')
  assert.deepEqual(await post('https://specialfindslb.com/api/graphql', PRODUCTION), [404, 0], 'non-canonical API path')
  assert.deepEqual(await post('https://specialfindslb.com/api/v1/auth/login', PRODUCTION), [207, 1], 'API POSTs still reach the Container')
})

// --- WP1: per-environment builds and the deploy-time artifact check (BUILD) ---

test('staging headers use only its own origins', () => {
  const headers = renderHeaders(buildTarget('staging'))
  assert.match(headers, /img-src 'self' https:\/\/staging-media\.specialfindslb\.com data: blob:; connect-src 'self' wss:\/\/staging\.specialfindslb\.com;/)
  assert.doesNotMatch(headers, /\/\/(media\.)?specialfindslb\.com/, 'no production origin')
})

test('a build target has no fallback: a missing, empty, non-https or production staging origin fails the build', async () => {
  const config = JSON.parse(await readFile(rootFile('wrangler.jsonc'), 'utf8'))
  const cases = [['APP_ORIGIN', undefined], ['APP_ORIGIN', ''], ['R2_PUBLIC_BASE_URL', '  '], ['R2_PUBLIC_BASE_URL', 'http://media.staging.special-finds.invalid'],
    ['APP_ORIGIN', 'https://specialfindslb.com'], ['APP_ORIGIN', 'https://www.specialfindslb.com'], ['R2_PUBLIC_BASE_URL', 'https://media.specialfindslb.com']]
  for (const [name, value] of cases) {
    const changed = structuredClone(config)
    if (value === undefined) delete changed.env.staging.vars[name]
    else changed.env.staging.vars[name] = value
    assert.throws(() => buildTarget('staging', changed), Error, `${name}=${value}`)
  }
  for (const mode of ['development', 'test', 'env']) assert.throws(() => buildTarget(mode, config), /No build environment/)
})

test('checkDist refuses an artifact built for the other environment, local origins, and outside tests the placeholders', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sf-check-dist-'))
  const build = async (name, headers, script) => {
    const dist = path.join(root, name)
    await mkdir(path.join(dist, 'assets'), { recursive: true })
    await writeFile(path.join(dist, '_headers'), headers)
    await writeFile(path.join(dist, 'index.html'), '<!doctype html><script type="module" src="/assets/index.js"></script>')
    await writeFile(path.join(dist, 'assets', 'index.js'), script)
    return dist
  }
  try {
    const production = await build('production', renderHeaders(buildTarget('production')), 'const fallback="https://specialfindslb.com"')
    const staging = await build('staging', renderHeaders(buildTarget('staging')), 'const fallback="https://staging.specialfindslb.com"')
    const local = await build('local', renderHeaders(buildTarget('production')), 'const fallback="http://localhost"')
    assert.deepEqual(await checkDist('production', { dist: production, deployment: false }), [])
    // Production's Admin relies on the app's sign-in (2026-10-25): its deploys need no Access settings. Staging keeps
    // Access on the whole host, so a staging configuration without them is refused.
    assert.deepEqual(await checkDist('production', { dist: production }), [])
    const configured = JSON.parse(await readFile(rootFile('wrangler.jsonc'), 'utf8'))
    Object.assign(configured.vars, { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' })
    assert.deepEqual(await checkDist('production', { dist: production, config: configured }), [])
    Object.assign(configured.env.staging.vars, { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' })
    assert.deepEqual(await checkDist('staging', { dist: staging, config: configured }), ['staging has no ACCESS_TEAM_DOMAIN or ACCESS_AUD in wrangler.jsonc'])
    assert.deepEqual(await checkDist('staging', { dist: staging, deployment: false }), [])
    assert.deepEqual(await checkDist('staging', { dist: production, deployment: false }), [`${production}/_headers is not the staging headers`, `${path.join('assets', 'index.js')} contains https://specialfindslb.com`])
    assert.deepEqual(await checkDist('production', { dist: staging, deployment: false }), [`${staging}/_headers is not the production headers`, `${path.join('assets', 'index.js')} contains https://staging.specialfindslb.com`])
    assert.deepEqual(await checkDist('production', { dist: local, deployment: false }), [`${path.join('assets', 'index.js')} contains http://localhost`])
    // A development bundle (NODE_ENV=development while building) is refused, as every Wrangler deploy shipped one until 2026-10-25.
    await writeFile(path.join(production, 'assets', 'ComponentPreviewPage-abc123.js'), 'export {}')
    assert.deepEqual(await checkDist('production', { dist: production, deployment: false }), [`${production} is a development build`])
    await rm(path.join(production, 'assets', 'ComponentPreviewPage-abc123.js'))
    // Staging is configured (WP1-B); a configuration still holding the .invalid placeholders is refused.
    assert.deepEqual(await checkDist('staging', { dist: staging }), [])
    const placeholder = structuredClone(configured)
    Object.assign(placeholder.env.staging.vars, { APP_ORIGIN: 'https://staging.special-finds.invalid', R2_PUBLIC_BASE_URL: 'https://media.staging.special-finds.invalid' })
    assert.match((await checkDist('staging', { dist: staging, config: placeholder })).join(), /placeholder \.invalid origins/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
  // The deploy hook itself refuses an unknown environment.
  for (const environment of ['development']) {
    const result = spawnSync(process.execPath, ['cloudflare/check-dist.js', environment], { encoding: 'utf8' })
    assert.equal(result.status, 1, environment)
    assert.match(result.stderr, /Refusing to deploy/, environment)
  }
})
