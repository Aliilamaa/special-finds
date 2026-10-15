import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { containerEnvironment, routeRequest } from '../../cloudflare/router.js'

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
      fetch(request) {
        calls.assets.push(request)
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
  for (const pathname of ['/shop', '/product/test-product', '/admin/login', '/admin/orders', '/track-order', '/does-not-exist', '/assets-guide']) {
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

test('API methods, query, cookies, Origin, content type, and bodies are preserved', async () => {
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

test('realtime upgrade is passed to the same backend without Worker-side auth', async () => {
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

test('Container environment has the explicit runtime contract and no test database', () => {
  const expected = {
    APP_ORIGIN: 'https://specialfindslb.com',
    DATABASE_URL: 'postgresql://example.invalid/app',
    EMAIL_DELIVERY: 'resend',
    MEDIA_STORAGE: 'r2',
    NODE_ENV: 'production',
    R2_ACCOUNT_ID: 'account',
    R2_ACCESS_KEY_ID: 'access',
    R2_BUCKET_NAME: 'special-finds-media',
    R2_PUBLIC_BASE_URL: 'https://media.specialfindslb.com',
    R2_SECRET_ACCESS_KEY: 'secret',
    RESEND_API_KEY: 're_placeholder',
    RESEND_FROM_EMAIL: 'orders@specialfindslb.com',
    RESEND_FROM_NAME: 'Special Finds',
    TRUST_PROXY: '1',
  }
  const result = containerEnvironment({ ...expected, TEST_DATABASE_URL: 'must-not-pass' })
  assert.deepEqual(result, { ...expected, PORT: '3000' })
  assert.equal('TEST_DATABASE_URL' in result, false)
  assert.throws(() => containerEnvironment({ ...expected, TRUST_PROXY: '' }), /TRUST_PROXY/)
})

test('Wrangler config is non-secret, route-free, single-instance, and SPA-safe', async () => {
  const config = JSON.parse(await readFile(rootFile('wrangler.jsonc'), 'utf8'))
  assert.equal(config.workers_dev, false)
  assert.equal('routes' in config, false)
  assert.equal(config.containers[0].max_instances, 1)
  assert.equal(config.containers[0].image, './Dockerfile')
  // Unconstrained, staging started in Newark (~85 ms per query to Neon Frankfurt); EEUR measured Berlin (~13 ms).
  assert.deepEqual(config.containers[0].constraints, { regions: ['EEUR'] })
  // The Worker owns the SPA fallback, so a missing static file can 404 instead of caching HTML (router.js).
  assert.equal(config.assets.not_found_handling, 'none')
  assert.deepEqual(config.assets.run_worker_first, ['/api', '/api/*', '/media', '/media/*'])
  assert.equal(config.vars.NODE_ENV, 'production')
  assert.equal(config.vars.APP_ORIGIN, 'https://specialfindslb.com')
  assert.equal(config.vars.TRUST_PROXY, '1')
  for (const name of ['DATABASE_URL', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'RESEND_API_KEY']) {
    assert.equal(name in config.vars, false, name)
  }
})

test('Wrangler staging is isolated, production-like, and workers.dev-only', async () => {
  const config = JSON.parse(await readFile(rootFile('wrangler.jsonc'), 'utf8'))
  const staging = config.env.staging
  assert.equal(staging.name, 'special-finds-staging')
  assert.equal(staging.workers_dev, true)
  assert.equal('routes' in staging, false)
  assert.equal('route' in staging, false)
  assert.deepEqual(staging.assets, config.assets)
  assert.deepEqual(staging.containers, config.containers)
  assert.deepEqual(staging.exports, config.exports)
  assert.equal(staging.durable_objects.bindings[0].name, 'BACKEND_CONTAINER')
  assert.equal(staging.durable_objects.bindings[0].class_name, 'BackendContainer')
  assert.equal('script_name' in staging.durable_objects.bindings[0], false)
  assert.deepEqual(staging.vars, {
    NODE_ENV: 'production',
    APP_ORIGIN: 'https://special-finds-staging.specialfindslb.workers.dev',
    TRUST_PROXY: '1',
    MEDIA_STORAGE: 'r2',
    R2_BUCKET_NAME: 'special-finds-media',
    R2_PUBLIC_BASE_URL: 'https://media.specialfindslb.com',
    EMAIL_DELIVERY: 'resend',
    RESEND_FROM_EMAIL: 'orders@specialfindslb.com',
    RESEND_FROM_NAME: 'Special Finds',
  })
  for (const name of ['DATABASE_URL', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'RESEND_API_KEY']) {
    assert.equal(name in staging.vars, false, name)
  }
})

test('Docker runtime is lockfile-built, production-only, non-root, and exec-form Node', async () => {
  const dockerfile = await readFile(rootFile('Dockerfile'), 'utf8')
  assert.match(dockerfile, /npm ci --omit=dev/)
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
  const headers = await readFile(rootFile('public/_headers'), 'utf8')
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
})
