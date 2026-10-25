import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { configuredTransport, startServer } from '../runtime.js'
import { hashPassword } from '../security/password.js'
import { resetTestDatabase } from './database.js'

// WP1 (EMAIL-SINK, EMAIL-ALLOWLIST): the sink and the allowlist wrap the transport itself, so both Order emails
// (outbox) and Admin password resets (sent directly) are covered. Test database only; no network.
let config, pool, sequence = 0
const one = async (sql, values) => (await pool.query(sql, values)).rows[0]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(check, timeout = 5_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(25)) if (await check()) return true
  return false
}
// Real HTTP only to this test's own server. Anything else is recorded and refused, never forwarded.
function onlyLocal(base) {
  const realFetch = globalThis.fetch
  const blocked = []
  globalThis.fetch = (url, init) => {
    if (new URL(url).origin === new URL(base).origin) return realFetch(url, init)
    blocked.push(String(url))
    return Promise.reject(new TypeError('Network access outside the local test server is blocked.'))
  }
  return { blocked, restore: () => { globalThis.fetch = realFetch } }
}
function recorder() {
  const lines = []
  const log = (level) => (...args) => lines.push({ level, args })
  return { lines, logger: { info: log('info'), warn: log('warn'), error: log('error') } }
}

async function product() {
  sequence += 1
  const created = await one("INSERT INTO products(status,name,slug,sku,base_price_cents,base_sale_price_cents) VALUES('active',$1,$2,$3,5000,4000) RETURNING id", [`Mail Bag ${sequence}`, `mail-bag-${sequence}`, `MB-${sequence}`])
  const variant = await one("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',3,true) RETURNING id", [created.id])
  return { productId: String(created.id), variantId: String(variant.id) }
}
const checkout = (base, item) => fetch(`${base}/api/v1/storefront/orders`, {
  method: 'POST',
  headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' },
  body: JSON.stringify({
    checkoutKey: crypto.randomUUID(),
    customer: { name: 'Maya Saad', email: 'maya@gmail.com', phone: '70 123 456' },
    delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: '', notes: '' },
    lines: [{ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: 5000, expectedUnitCents: 4000 }],
    expected: { subtotalCents: 4000, deliveryFeeCents: 500, totalCents: 4500 },
  }),
})
const forgot = (base, email) => fetch(`${base}/api/v1/auth/forgot-password`, { method: 'POST', headers: { Origin: config.appOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ email }) })

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, { error() {} })
  await assertTestDatabase(pool)
})
beforeEach(async () => {
  await resetTestDatabase(pool); sequence = 0
  await pool.query("UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900,order_notification_email='owner@shop.example'")
  await pool.query("INSERT INTO admins(username,email,name,password_hash) VALUES('mail_admin','admin@shop.example','Mail Admin',$1)", [await hashPassword('test passphrase 123')])
})
after(async () => { await pool.end() })

test('EMAIL_DELIVERY=sink: Order emails are "sent" with sink: ids, nothing reaches a provider, and only keys are logged', async () => {
  const sinkConfig = { ...config, email: loadConfig({ ...process.env, EMAIL_DELIVERY: 'sink' }).email }
  const { lines, logger } = recorder()
  const runtime = await startServer({ config: sinkConfig, logger, port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${runtime.server.address().port}`
  const network = onlyLocal(base)
  try {
    assert.ok(runtime.emailDispatcher, 'the sink drives the normal dispatcher')
    assert.equal((await checkout(base, await product())).status, 201)
    assert.ok(await until(async () => (await one("SELECT count(*)::int AS n FROM email_outbox WHERE status='sent'")).n === 2))
    for (const row of (await pool.query('SELECT provider_message_id, attempt_count FROM email_outbox')).rows) {
      assert.match(row.provider_message_id, /^sink:[0-9a-f-]{36}$/)
      assert.equal(row.attempt_count, 1)
    }

    assert.equal((await forgot(base, 'admin@shop.example')).status, 200)
    // The reply comes first; the reset's simulated email follows.
    assert.ok(await until(() => lines.filter(({ args }) => args[1]?.event === 'email_sink_simulated').length === 3), 'the reset email was simulated')
    assert.equal((await one('SELECT count(*)::int AS n FROM admin_password_resets')).n, 1, 'the reset row stays: the sink "delivered" it')
  } finally {
    await runtime.close()
    network.restore()
  }
  assert.deepEqual(network.blocked, [], 'nothing tried to leave this machine')
  const simulated = lines.filter(({ args }) => args[1]?.event === 'email_sink_simulated')
  assert.equal(simulated.length, 3, 'two Order emails and one password reset')
  for (const { level, args } of simulated) {
    assert.equal(level, 'info')
    assert.deepEqual(Object.keys(args[1]).sort(), ['event', 'idempotencyKey'])
  }
  assert.doesNotMatch(JSON.stringify(lines), /maya|Maya|Main Street|Hamra|owner@shop|admin@shop|token=|reset-password/)
})

test('an allowlist refuses every other recipient before the provider: failed, not retried; resets to others are dropped', async () => {
  const allowConfig = loadConfig({ ...process.env, EMAIL_DELIVERY: 'resend', RESEND_API_KEY: 're_TESTONLYkey000000', RESEND_FROM_EMAIL: 'qa@staging-mail.example', EMAIL_RECIPIENT_ALLOWLIST: 'Owner@Shop.example' })
  const calls = []
  const fetchImpl = async (url, init) => { calls.push(JSON.parse(init.body).to); return new Response(JSON.stringify({ id: `resend-${calls.length}` }), { status: 200 }) }
  const { logger } = recorder()
  const runtime = await startServer({ config: allowConfig, logger, transport: configuredTransport(allowConfig, { fetchImpl }), port: 0, host: '127.0.0.1' })
  const base = `http://127.0.0.1:${runtime.server.address().port}`
  const network = onlyLocal(base)
  try {
    assert.equal((await checkout(base, await product())).status, 201)
    assert.ok(await until(async () => (await one("SELECT count(*)::int AS n FROM email_outbox WHERE status IN ('sent','failed')")).n === 2))
    const rows = (await pool.query('SELECT recipient_email, status, attempt_count, last_error_code, last_error_retryable, provider_message_id FROM email_outbox ORDER BY recipient_email')).rows
    assert.deepEqual(rows.map((row) => [row.recipient_email, row.status, row.attempt_count, row.last_error_code, row.last_error_retryable]), [
      ['maya@gmail.com', 'failed', 1, 'recipient_not_allowed', false],
      ['owner@shop.example', 'sent', 1, null, null],
    ])
    assert.equal(rows[1].provider_message_id, 'resend-1')

    assert.equal((await forgot(base, 'admin@shop.example')).status, 200)
    assert.ok(await until(async () => (await one('SELECT count(*)::int AS n FROM admin_password_resets')).n === 0), 'a refused reset email removes its token')
  } finally {
    await runtime.close()
    network.restore()
  }
  assert.deepEqual(calls, ['owner@shop.example'], 'only the allowlisted address ever reached the (fake) provider')
  assert.deepEqual(network.blocked, [])
})
