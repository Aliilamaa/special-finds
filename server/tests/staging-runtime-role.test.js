import { draftProduct } from './product-fixture.js'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import pg from 'pg'
import sharp from 'sharp'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { startServer } from '../runtime.js'
import { saveAdmin } from '../scripts/create-admin.js'
import { bootstrapEnvironment } from '../scripts/bootstrap-environment.js'
import { runtimeRoleAcceptance } from '../scripts/verify-runtime-role.js'
import { hashPassword } from '../security/password.js'
import { OPERATOR, startDisposablePostgres } from './disposable-postgres.js'

// WP1 (RUNTIME-ROLE): after a real bootstrap, the app runs as the real sf_runtime LOGIN role. The Admin and
// storefront flows must work under exactly the matrix (identity sequences, ON DELETE actions and trigger EXECUTE
// included), and db:verify-runtime's checks must pass: identity, refused role switches, refused writes.
const silent = { info() {}, warn() {}, error() {} }
const DATABASE = 'sf_staging_runtime'
const RUNTIME_PASSWORD = randomBytes(18).toString('base64url')
let instance, mediaDir, runtimeConfig

const operatorPool = () => createPool({ databaseUrl: instance.url(OPERATOR, DATABASE), deployEnv: 'staging', pgPoolMax: 1 }, silent)

before(async () => {
  instance = await startDisposablePostgres()
  const setup = new pg.Pool({ connectionString: instance.url(OPERATOR), max: 1 })
  await setup.query(`CREATE DATABASE ${DATABASE}`)
  await setup.end()
  const bootstrapPool = createPool({ databaseUrl: instance.url(OPERATOR, DATABASE), deployEnv: 'staging', pgPoolMax: 1 }, silent, { mode: 'bootstrap' })
  try { await bootstrapEnvironment({ pool: bootstrapPool, database: DATABASE, logger: silent }) } finally { await bootstrapPool.end() }

  // The operator's follow-up steps: the runtime password (PRODUCTION.md "The runtime password"), then admin:create through the guarded pool.
  const pool = operatorPool()
  try {
    await pool.query(`ALTER ROLE sf_runtime PASSWORD '${RUNTIME_PASSWORD}'`)
    await saveAdmin(pool, { input: { username: 'staging_owner', email: 'owner@staging.example', name: 'Staging Owner' }, passwordHash: await hashPassword('staging passphrase 123') })
    await pool.query('UPDATE store_settings SET delivery_fee_inside_cents = 500, delivery_fee_outside_cents = 900, order_notification_email = $1', ['owner@staging.example'])
  } finally { await pool.end() }

  mediaDir = await mkdtemp(path.join(os.tmpdir(), 'sf-staging-media-'))
  runtimeConfig = { ...loadConfig(process.env), deployEnv: 'staging', databaseUrl: instance.url('sf_runtime', DATABASE, RUNTIME_PASSWORD), mediaStorage: 'local', mediaDir, pgPoolMax: 4 }
})
after(async () => {
  await instance?.stop()
  if (mediaDir) await rm(mediaDir, { recursive: true, force: true })
})

test('the Admin and storefront run end to end as the real sf_runtime LOGIN role under exactly the matrix', async () => {
  const sent = []
  const transport = { async send(message) { sent.push(message); return { providerMessageId: `fake-${sent.length}` } } }
  const runtime = await startServer({ config: runtimeConfig, logger: silent, transport, port: 0, host: '127.0.0.1' }) // verifies the matrix first
  const base = `http://127.0.0.1:${runtime.server.address().port}/api/v1`
  let cookie = ''
  const call = async (step, method, route, body, headers = {}) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { Origin: runtimeConfig.appOrigin, ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined || body instanceof Uint8Array ? {} : { 'Content-Type': 'application/json' }), ...(method === 'POST' && route === '/admin/products' ? { 'Idempotency-Key': randomUUID() } : {}), ...headers },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body),
    })
    const text = await response.text()
    assert.ok(response.ok, `${step}: ${method} ${route} -> ${response.status} ${text.slice(0, 300)}`)
    if (response.headers.get('set-cookie')?.startsWith('sf_admin=')) cookie = response.headers.get('set-cookie').split(';')[0]
    return text ? JSON.parse(text) : null
  }
  const until = async (check) => { for (let tries = 0; tries < 200; tries += 1) { if (await check()) return true; await new Promise((resolve) => setTimeout(resolve, 25)) } return false }
  const outbox = () => runtime.emailDispatcher && sent.length
  const operator = operatorPool() // test bookkeeping only: Order ids by reference

  try {
    await call('login', 'POST', '/auth/login', { username: 'staging_owner', password: 'staging passphrase 123' })
    await call('session', 'GET', '/auth/me')
    await call('account', 'PUT', '/admin/account', { username: 'staging_owner', email: 'owner@staging.example', currentPassword: 'staging passphrase 123' })

    // Catalogue: categories, brands, media, a simple and a configurable Product.
    const category = (await call('category', 'POST', '/admin/categories', { name: 'Bags', parentId: null, imageMediaId: null, position: 1 })).category
    await call('category edit', 'PUT', `/admin/categories/${category.id}`, { name: 'Handbags', parentId: null, imageMediaId: null, position: 1 })
    const spare = (await call('category 2', 'POST', '/admin/categories', { name: 'Spare', parentId: null, imageMediaId: null, position: 2 })).category
    await call('category archive', 'PATCH', `/admin/categories/${spare.id}/status`, { status: 'archived' })
    await call('category delete', 'DELETE', `/admin/categories/${spare.id}`)
    const brand = (await call('brand', 'POST', '/admin/brands', { name: 'Atelier', logoMediaId: null, position: 1 })).brand
    const spareBrand = (await call('brand 2', 'POST', '/admin/brands', { name: 'Spare Brand', logoMediaId: null, position: 2 })).brand
    await call('brand archive', 'PATCH', `/admin/brands/${spareBrand.id}/status`, { status: 'archived' })
    await call('brand delete', 'DELETE', `/admin/brands/${spareBrand.id}`)
    const png = new Uint8Array(await sharp({ create: { width: 3, height: 2, channels: 3, background: '#7e4a53' } }).png().toBuffer())
    const media = (await call('upload', 'POST', '/admin/media', png, { 'Content-Type': 'image/png', 'X-File-Name': 'bag.png' })).media
    const blank = { name: null, description: null, productSku: null, categoryId: category.id, brandId: brand.id, basePriceCents: null, salePriceCents: null, isBestSeller: false, isKdRecommendation: false, kdRecommendationOrder: null, media: [], options: [], acknowledgeStockBelowReserved: false }
    const variant = (changes) => ({ id: null, key: 'default', valueKeys: [], sku: null, priceOverrideCents: null, salePriceOverrideCents: null, onHand: 5, threshold: 1, mediaKey: null, isActive: true, ...changes })
    const simple = (await call('draft', 'POST', '/admin/products', draftProduct({ categoryId: category.id, brandId: brand.id }))).product
    await call('save simple', 'PUT', `/admin/products/${simple.id}`, { ...blank, name: 'Rose Bag', productSku: 'ROSE-1', categoryId: category.id, brandId: brand.id, basePriceCents: 5000,
      media: [{ id: null, key: 'm1', mediaId: media.id, position: 1, isActive: true, description: null }], variants: [variant({ id: simple.variants[0].id })] })
    await call('activate', 'PATCH', `/admin/products/${simple.id}/status`, { status: 'active' })
    const shoe = (await call('draft 2', 'POST', '/admin/products', draftProduct({ categoryId: category.id, brandId: brand.id }))).product
    const shoeImage = (await call('upload option image', 'POST', '/admin/media', png, { 'Content-Type': 'image/png', 'X-File-Name': 'shoe-option.png' })).media
    const size = (values, imageValue = null) => [{ id: null, key: 'size', name: 'Size', position: 1, isActive: true, values: values.map((value, index) => ({ id: null, key: value, label: value, position: index + 1, isActive: true, priceAdjustmentCents: 0, mediaKey: value === imageValue ? 'shoe-image' : null })) }]
    let saved = (await call('save options', 'PUT', `/admin/products/${shoe.id}`, { ...blank, name: 'Shoe', basePriceCents: 7000,
      media: [{ id: null, key: 'shoe-image', mediaId: shoeImage.id, position: 1, isActive: true, description: null }], options: size(['38', '39'], '39'),
      variants: ['38', '39'].map((key) => variant({ key, valueKeys: [key], sku: `SHOE-${key}` })) })).product
    assert.ok(saved.options[0].values.find((value) => value.label === '39')?.mediaId, 'sf_runtime can persist and read an option-value image reference')
    // What the editor sends back for a saved Product (products-api.test.js): drop size 39, then go back to simple.
    const options = (dto, keep) => dto.options.map((o) => ({ id: o.id, key: o.key, name: o.name, position: o.position, isActive: o.isActive,
      values: o.values.map((v) => ({ id: v.id, key: v.key, label: v.label, position: v.position, isActive: keep(v), priceAdjustmentCents: v.priceAdjustmentCents })) }))
    const editorVariant = (v, changes = {}) => ({ id: v.id, key: v.key, valueKeys: v.valueIds.map((x) => `value:${x}`), sku: v.sku, priceOverrideCents: null, salePriceOverrideCents: null, onHand: v.onHand, expectedOnHand: v.onHand, mediaKey: null, isActive: v.isActive, ...changes })
    const size38 = saved.options[0].values.find((value) => value.label === '38').id
    saved = (await call('drop a value', 'PUT', `/admin/products/${shoe.id}`, { ...blank, name: 'Shoe', basePriceCents: 7000, options: options(saved, (value) => value.label === '38'),
      variants: saved.variants.filter((v) => v.key !== 'default').map((v) => editorVariant(v, { isActive: v.valueIds.includes(size38) })) })).product
    await call('back to simple', 'PUT', `/admin/products/${shoe.id}`, { ...blank, name: 'Shoe', productSku: 'SHOE-1', basePriceCents: 7000, options: [],
      variants: saved.variants.filter((v) => v.key === 'default').map((v) => editorVariant(v, { isActive: true })) })

    // Inventory, store details, website content, storefront reads.
    const simpleVariant = (await call('product', 'GET', `/admin/products/${simple.id}`)).product.variants[0].id
    await call('adjust', 'POST', `/admin/inventory/${simpleVariant}/adjustments`, { delta: 2, reason: 'received' })
    await call('threshold', 'PATCH', `/admin/inventory/${simpleVariant}/threshold`, { threshold: 2 })
    await call('movements', 'GET', `/admin/inventory/${simpleVariant}/movements`)
    await call('store details', 'PUT', '/admin/store-details', { supportEmail: 'support@staging.example', businessPhone: '03 123 456', instagramUrl: 'https://instagram.com/special.finds/', orderNotificationEmail: 'owner@staging.example', freeDelivery: false, deliveryFeeInsideCents: 500, deliveryFeeOutsideCents: 900 })
    await call('content', 'POST', '/admin/website-content/announcement_bar', { isEnabled: true, text: 'Staging only' })
    await call('storefront', 'GET', '/storefront')
    await call('storefront products', 'GET', '/storefront/products')

    // Checkout (order number sequence, identity columns, triggers), the dispatcher, and every Order transition.
    const order = async (email = 'maya@gmail.com', phone = '70 123 456') => {
      const body = { checkoutKey: crypto.randomUUID(), customer: { name: 'Maya Saad', email, phone },
        delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: '', notes: '' },
        lines: [{ productId: simple.id, variantId: simpleVariant, quantity: 1, expectedRegularCents: 5000, expectedUnitCents: 5000 }],
        expected: { subtotalCents: 5000, deliveryFeeCents: 500, totalCents: 5500 } }
      const created = (await call('checkout', 'POST', '/storefront/orders', body)).order
      return (await operator.query('SELECT id FROM orders WHERE tracking_id = $1', [created.reference])).rows[0].id
    }
    const cod = await order()
    assert.ok(await until(() => outbox() >= 2), 'the dispatcher delivered both Order emails')
    await call('confirm', 'POST', `/admin/orders/${cod}/confirm`, {})
    await call('dispatch', 'POST', `/admin/orders/${cod}/out-for-delivery`, {})
    await call('failed delivery', 'POST', `/admin/orders/${cod}/delivery-failed`, {})
    // Runtime role can record a verified Whish payment and ordinary cancellation history.
    const whish = await order()
    await call('confirm Whish order', 'POST', '/admin/orders/' + whish + '/confirm', {})
    await call('record Whish', 'POST', '/admin/orders/' + whish + '/mark-whish-paid', { publicId: 'WH-RUNTIME-1' })
    const cancelled = await order()
    await call('cancel', 'POST', '/admin/orders/' + cancelled + '/cancel', {})
    await call('order emails', 'GET', '/admin/orders/' + cancelled + '/emails')
    await call('pause checkout', 'PUT', '/admin/checkout', { paused: true })
    await call('checkout status', 'GET', '/admin/checkout')
    await call('resume checkout', 'PUT', '/admin/checkout', { paused: false })
    await call('security card', 'GET', '/admin/security')
    for (const route of ['/admin/overview', '/admin/finance/transactions', '/admin/finance/revenue', '/admin/inventory', '/admin/inventory/summary', '/admin/orders']) await call('report', 'GET', route)
    const notifications = (await call('notifications', 'GET', '/admin/notifications')).items
    await call('read', 'PATCH', `/admin/notifications/${notifications[0].id}`, { read: true })
    await call('remove notification', 'DELETE', `/admin/notifications/${notifications[0].id}`)
    await call('read all', 'PATCH', '/admin/notifications/read-all', {})

    // An ordered Product is archive-only (D26); a never-ordered one deletes with its stock history (ON DELETE actions).
    await call('archive', 'PATCH', `/admin/products/${simple.id}/status`, { status: 'archived' })
    const refused = await fetch(`${base}/admin/products/${simple.id}`, { method: 'DELETE', headers: { Origin: runtimeConfig.appOrigin, Cookie: cookie } })
    assert.equal(refused.status, 409, 'delete ordered product')
    await call('delete product', 'DELETE', `/admin/products/${shoe.id}`)

    // Password reset: token row, email, consumption, session revocation; then the new password works.
    const sentBefore = sent.length
    await call('forgot', 'POST', '/auth/forgot-password', { email: 'owner@staging.example' })
    const resetEmail = () => sent.slice(sentBefore).find((message) => /token=/.test(message.text ?? ''))
    assert.ok(await until(resetEmail), 'reset email sent (after the reply)')
    const token = /token=([A-Za-z0-9_-]{43})/.exec(resetEmail().text)?.[1]
    assert.ok(token)
    await call('reset', 'POST', '/auth/reset-password', { token, password: 'replacement passphrase 456' })
    cookie = ''
    await call('login again', 'POST', '/auth/login', { username: 'staging_owner', password: 'replacement passphrase 456' })
    await call('logout', 'POST', '/auth/logout', {})
  } finally {
    await runtime.close()
    await operator.end()
  }
})

// Records every statement a check sends, so a test can prove which ones never ran.
function recording(client) {
  const statements = []
  return { statements, spy: { query: (sql, values) => { statements.push(String(sql)); return client.query(sql, values) }, escapeIdentifier: (name) => client.escapeIdentifier(name) } }
}
const PROBING = /^\s*(BEGIN|SAVEPOINT|SET\s|TRUNCATE|UPDATE|DELETE|INSERT|CREATE|ALTER)/i

test('db:verify-runtime stops at the first failed preflight: no role switch or write is ever attempted', async () => {
  const runtimePool = createPool({ ...runtimeConfig, pgPoolMax: 1 }, silent)
  const operator = operatorPool()
  try {
    const cases = [
      [operator, { database: DATABASE }, ['connected as sf_operator/sf_operator, not sf_runtime']],
      [runtimePool, { database: 'other_database' }, [`connected to ${DATABASE}, not other_database`]],
      [runtimePool, { database: DATABASE, environment: 'production' }, ['database is not marked production']],
    ]
    for (const [pool, options, expected] of cases) {
      const client = await pool.connect()
      try {
        const { statements, spy } = recording(client)
        assert.deepEqual(await runtimeRoleAcceptance(spy, options), expected)
        assert.deepEqual(statements.filter((sql) => PROBING.test(sql)), [], JSON.stringify(options))
      } finally { client.release() }
    }

    await operator.query('GRANT DELETE ON payment_transactions TO sf_runtime')
    const client = await runtimePool.connect()
    try {
      const { statements, spy } = recording(client)
      assert.deepEqual(await runtimeRoleAcceptance(spy, { database: DATABASE }), ['sf_runtime has DELETE on payment_transactions'])
      assert.deepEqual(statements.filter((sql) => PROBING.test(sql)), [], 'privilege drift stops the check before probing')
    } finally { client.release() }
  } finally {
    await operator.query('REVOKE DELETE ON payment_transactions FROM sf_runtime')
    await operator.end()
    await runtimePool.end()
  }
})

test('db:verify-runtime checks pass for the real LOGIN role: identity, matrix, refused role switches and refused writes', async () => {
  const pool = createPool({ ...runtimeConfig, pgPoolMax: 1 }, silent)
  const client = await pool.connect()
  try {
    const { statements, spy } = recording(client)
    assert.deepEqual(await runtimeRoleAcceptance(spy, { database: DATABASE }), [])
    assert.ok(statements.includes('TRUNCATE payment_transactions') && statements.includes('SET SESSION AUTHORIZATION "sf_operator"'), 'the probes ran')
    // The probes really ran and were refused, not skipped: a direct attempt fails the same way.
    await assert.rejects(client.query('TRUNCATE payment_transactions'), (error) => error.code === '42501')
  } finally {
    client.release()
    await pool.end()
  }
})

test('staging refuses to start when the runtime role drifts from the matrix', async () => {
  const pool = operatorPool()
  try {
    await pool.query('GRANT TRUNCATE ON payment_transactions TO sf_runtime')
    await assert.rejects(startServer({ config: runtimeConfig, logger: silent, port: 0, host: '127.0.0.1' }), /differs from the runtime privilege matrix:\n- sf_runtime has TRUNCATE on payment_transactions/)
    await pool.query('REVOKE TRUNCATE ON payment_transactions FROM sf_runtime')
    const runtime = await startServer({ config: runtimeConfig, logger: silent, port: 0, host: '127.0.0.1' })
    await runtime.close()
  } finally { await pool.end() }
})

test('T-D06 timeouts: the role-level statement and lock timeouts end a slow query and a lock wait', async () => {
  const operator = operatorPool()
  try {
    // Shortened for the test; the role-level mechanism is what is proven (production values: RUNTIME_ROLE_SETTINGS).
    await operator.query("ALTER ROLE sf_runtime SET statement_timeout = '1s'; ALTER ROLE sf_runtime SET lock_timeout = '200ms'")
    const pool = createPool({ ...runtimeConfig, pgPoolMax: 1 }, silent)
    try {
      await assert.rejects(pool.query('SELECT pg_sleep(2)'), (error) => error.code === '57014')
      const holder = await operator.connect()
      try {
        await holder.query('BEGIN')
        await holder.query('SELECT 1 FROM store_settings WHERE id = 1 FOR UPDATE')
        await assert.rejects(pool.query('UPDATE store_settings SET free_delivery = free_delivery WHERE id = 1'), (error) => error.code === '55P03')
      } finally {
        await holder.query('ROLLBACK')
        holder.release()
      }
    } finally { await pool.end() }
  } finally {
    await operator.query("ALTER ROLE sf_runtime SET statement_timeout = '15s'; ALTER ROLE sf_runtime SET lock_timeout = '5s'")
    await operator.end()
  }
})

test('production refuses an unbootstrapped database and starts on a bootstrapped one as the runtime role', async () => {
  const PRODUCTION_DB = 'sf_production_runtime'
  const setup = new pg.Pool({ connectionString: instance.url(OPERATOR), max: 1 })
  await setup.query(`CREATE DATABASE ${PRODUCTION_DB}`)
  await setup.end()
  const port = await new Promise((resolve) => { const probe = createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
  const env = {
    PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, PORT: String(port),
    NODE_ENV: 'production', DEPLOY_ENV: 'production', APP_ORIGIN: 'https://shop.example', TRUST_PROXY: '1',
    DATABASE_URL: instance.url('sf_runtime', PRODUCTION_DB, RUNTIME_PASSWORD), MEDIA_STORAGE: 'local', MEDIA_DIR: mediaDir, EMAIL_DELIVERY: 'disabled',
  }
  const refused = spawnSync(process.execPath, ['server/server.js'], { env, encoding: 'utf8', timeout: 30_000 })
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /Production requires a database bootstrapped and marked as production/)
  assert.doesNotMatch(`${refused.stdout}${refused.stderr}`, new RegExp(`${RUNTIME_PASSWORD}|listening`))

  const bootstrapPool = createPool({ databaseUrl: instance.url(OPERATOR, PRODUCTION_DB), deployEnv: 'production', pgPoolMax: 1 }, silent, { mode: 'bootstrap' })
  try { await bootstrapEnvironment({ pool: bootstrapPool, database: PRODUCTION_DB, environment: 'production', logger: silent }) } finally { await bootstrapPool.end() }
  const child = spawn(process.execPath, ['server/server.js'], { env })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  try {
    for (const deadline = Date.now() + 15_000; !/Order emails are disabled/.test(output) && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.ok(output.includes(`listening on port ${port} (production)`), output)
    assert.match(output, /Order emails are disabled: they will queue as pending/)
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/v1/health`)).status, 200)
    assert.doesNotMatch(output, new RegExp(RUNTIME_PASSWORD))
  } finally { child.kill() }
})
