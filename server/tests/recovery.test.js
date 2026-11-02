// WP7 (security sweep B6.2-B6.3, T-K04/T-K05): the post-restore quarantine, integrity SQL, the media manifest
// check and the release manifest, on the local test database. The full pg_dump → age → pg_restore drill (T-K01)
// runs against a disposable PostgreSQL: npm run drill:restore.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { loadConfig } from '../config.js'
import { createPool } from '../db/pool.js'
import { assertTestDatabase } from '../db/safety.js'
import { integrityProblems } from '../recovery/integrity.js'
import { backupDatabase, backupMedia, codeMigrationHead, filterThrough, postRestore, RecoveryError, releaseManifest, restoreDatabase, verifyMedia } from '../recovery/recovery.js'
import { createOrderService } from '../services/orderService.js'
import { createLocalMediaStorage } from '../storage/localMediaStorage.js'
import { validateCheckout } from '../validation/orders.js'
import { resetTestDatabase } from './database.js'
import { WITHOUT_ORDER_LIMITS } from './test-limits.js'

const silent = { error() {}, warn() {}, info() {} }
let config, pool, adminId
const one = async (sql, values) => (await pool.query(sql, values)).rows[0]

async function placeOrder(service, email = 'maya@gmail.com') {
  const product = await one("INSERT INTO products(status,name,slug,sku,base_price_cents) VALUES('active',$1,$2,$3,4000) RETURNING id", [`Bag ${email}`, `bag-${randomUUID().slice(0, 8)}`, `SKU-${randomUUID().slice(0, 8)}`])
  const variant = await one("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',5,true) RETURNING id", [product.id])
  const confirmation = await service.checkout(validateCheckout({
    checkoutKey: randomUUID(),
    customer: { name: 'Maya Saad', email, phone: '70 123 456' },
    delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Main Street', building: '', notes: '' },
    lines: [{ productId: String(product.id), variantId: String(variant.id), quantity: 1, expectedRegularCents: 4000, expectedUnitCents: 4000 }],
    expected: { subtotalCents: 4000, deliveryFeeCents: 500, totalCents: 4500 },
  }))
  return { id: String((await one('SELECT id FROM orders WHERE tracking_id=$1', [confirmation.reference])).id), variantId: String(variant.id) }
}

/** Runs `sql` with one trigger disabled (test owner only), so a test can plant what the database normally refuses. */
async function bypass(table, trigger, sql, values) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`)
    await client.query(sql, values)
    await client.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}

before(async () => {
  config = loadConfig(process.env)
  pool = createPool(config, silent)
  await assertTestDatabase(pool)
})

beforeEach(async () => {
  await resetTestDatabase(pool)
  await pool.query("UPDATE store_settings SET delivery_fee_inside_cents=500,delivery_fee_outside_cents=900,order_notification_email='orders@example.com'")
  adminId = String((await one("INSERT INTO admins(username,email,name,password_hash) VALUES('recovery_admin','owner@example.com','Owner','unused') RETURNING id")).id)
})

after(async () => { await pool.end() })

test('T-K05: post-restore deletes sessions and reset links, holds every unsent email, pauses checkout, audits, and checks the head', async () => {
  const service = createOrderService({ db: pool, baseUrl: '/media', ...WITHOUT_ORDER_LIMITS })
  await placeOrder(service)
  await placeOrder(service, 'sara@gmail.com')
  await pool.query("UPDATE email_outbox SET status='sent', sent_at=now() WHERE id = (SELECT min(id) FROM email_outbox)")
  await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [adminId, 'a'.repeat(64)])
  await pool.query("INSERT INTO admin_password_resets(admin_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')", [adminId, 'b'.repeat(64)])

  const report = await postRestore(pool)
  assert.deepEqual(report, {
    sessionsDeleted: 1, resetLinksDeleted: 1, emailsHeld: 3, checkoutPaused: true,
    migrationHead: await codeMigrationHead(), expectedHead: await codeMigrationHead(), integrity: {}, problems: [],
  })
  assert.deepEqual((await pool.query('SELECT status, count(*)::int AS n FROM email_outbox GROUP BY status ORDER BY status')).rows, [{ status: 'held', n: 3 }, { status: 'sent', n: 1 }])
  assert.equal((await one('SELECT checkout_paused FROM store_settings')).checkout_paused, true)
  assert.equal((await one("SELECT count(*)::int AS n FROM security_events WHERE event='database_restored'")).n, 1)
  for (const table of ['admin_sessions', 'admin_password_resets']) assert.equal((await one(`SELECT count(*)::int AS n FROM ${table}`)).n, 0, table)

  // A database behind or ahead of this release is reported, never silently accepted.
  assert.match((await postRestore(pool, { expectedHead: '999_future.sql' })).problems[0], /run db:migrate to reach 999_future\.sql/)
  assert.match((await postRestore(pool, { expectedHead: '001_foundation.sql' })).problems[0], /newer than this release/)
})

test('integrity SQL is clean after real Order, payment and stock flows, and names every planted violation', async () => {
  const service = createOrderService({ db: pool, baseUrl: '/media', ...WITHOUT_ORDER_LIMITS })
  const shipped = await placeOrder(service)
  const failed = await placeOrder(service, 'sara@gmail.com')
  const cancelled = await placeOrder(service, 'nour@gmail.com')
  for (const order of [shipped, failed]) {
    await service.transition(order.id, 'confirm', adminId)
    await service.dispatch(order.id, adminId)
  }
  await service.deliveryFailed(failed.id, adminId)
  await service.transition(cancelled.id, 'cancel', adminId)
  const whish = await placeOrder(service, 'whish@gmail.com')
  await service.transition(whish.id, 'confirm', adminId)
  await service.markWhishPaid(whish.id, { publicId: 'WH-INTEGRITY' }, adminId)
  await service.dispatch(whish.id, adminId)
  await service.deliveryFailed(whish.id, adminId)
  assert.deepEqual(await integrityProblems(pool), {})

  await bypass('orders', 'orders_protect_snapshot', 'UPDATE orders SET subtotal_cents = subtotal_cents + 1, total_cents = total_cents + 1 WHERE id = $1', [shipped.id])
  await pool.query('UPDATE product_variants SET stock = stock + 7 WHERE id = $1', [failed.variantId])
  await bypass('payment_transactions', 'payment_transactions_immutable', 'DELETE FROM payment_transactions WHERE order_id = $1 AND kind = $2', [failed.id, 'reversal'])
  const payment = String((await one("SELECT id FROM payment_transactions WHERE order_id = $1 AND kind = 'payment'", [shipped.id])).id)
  // The disabled trigger exists only inside this transaction, which always rolls back: a killed run cannot leak it.
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('ALTER TABLE security_events DISABLE TRIGGER security_events_append_only')
    assert.deepEqual(await integrityProblems(client), {
      'order totals': [shipped.id],
      'payment amount <> order total': [payment],
      'order payment state': [failed.id],
      'stock movement history disagrees with On hand': [failed.variantId],
      'protecting trigger missing or disabled': ['security_events.security_events_append_only'],
    })
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
})

test('T-K04: media backup copies each manifest object once and never deletes; verify names missing and wrong-size objects', async () => {
  const live = await mkdtemp(path.join(os.tmpdir(), 'sf-media-live-'))
  const copy = await mkdtemp(path.join(os.tmpdir(), 'sf-media-copy-'))
  try {
    const keys = Array.from({ length: 3 }, () => `${randomUUID()}.png`)
    await writeFile(path.join(live, keys[0]), Buffer.alloc(10, 1))
    await writeFile(path.join(live, keys[1]), Buffer.alloc(20, 2))
    const media = [{ key: keys[0], bytes: 10 }, { key: keys[1], bytes: 20 }, { key: keys[2], bytes: 30 }]
    const storage = createLocalMediaStorage(live)
    assert.deepEqual(await backupMedia({ storage, media, dir: copy }), { copied: 2, present: 0, unavailable: [keys[2]] })
    assert.deepEqual(await backupMedia({ storage, media, dir: copy }), { copied: 0, present: 2, unavailable: [keys[2]] })
    await writeFile(path.join(copy, 'unrelated.txt'), 'kept')
    await backupMedia({ storage, media: media.slice(0, 1), dir: copy })
    assert.equal((await readdir(copy)).length, 3, 'nothing is ever removed from the copy')
    assert.deepEqual(await verifyMedia({ storage: createLocalMediaStorage(copy), media }), [`${keys[2]}: missing`])
    assert.deepEqual(await verifyMedia({ storage: createLocalMediaStorage(copy), media: [{ key: keys[1], bytes: 21 }] }), [`${keys[1]}: 20 bytes, expected 21`])
  } finally {
    await rm(live, { recursive: true, force: true })
    await rm(copy, { recursive: true, force: true })
  }
})

test('restore refuses the source database and any non-empty target before reading the archive; backup refuses bad recipients', async () => {
  const manifest = { source: { host: 'db.example', database: 'shop' }, archive: { sha256: 'x' }, dump: { sha256: 'y' }, tables: {} }
  const missing = path.join(os.tmpdir(), `sf-missing-${randomUUID()}.age`)
  await assert.rejects(restoreDatabase({ pool, databaseUrl: 'postgresql://op:pw@db.example/shop', archive: missing, manifest, identity: missing }), /over the database the backup was taken from/)
  await assert.rejects(restoreDatabase({ pool, databaseUrl: config.databaseUrl, archive: missing, manifest, identity: missing }), /not empty/)
  for (const recipients of [[], ['age1short'], ['--decrypt'], [`age1${'b'.repeat(58)}`]]) {
    await assert.rejects(backupDatabase({ pool, databaseUrl: config.databaseUrl, outDir: os.tmpdir(), recipients }), /age recipient/)
  }
})

test('backup failures identify the stage and safe error code without leaking the connection string or error message', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sf-backup-diagnostic-'))
  const tmpDir = path.join(root, 'tmp')
  const databaseUrl = 'postgresql://sf_backup:private-test-value@127.0.0.1:5432/special_finds_test'
  await mkdir(tmpDir)
  try {
    const failure = Object.assign(new Error(`failed for ${databaseUrl}`), { code: 'ECONNRESET' })
    await assert.rejects(
      backupDatabase({
        pool: { async connect() { throw failure } },
        databaseUrl,
        outDir: path.join(root, 'output'),
        recipients: ['age1a0q3gzqqzqdal52qjn9e8pe3xqspmlpm509qc5aely5w65nmh3zsasrxsr'],
        tmpDir,
      }),
      (error) => error instanceof RecoveryError
        && /connecting to the database \(ECONNRESET\)/.test(error.message)
        && !error.message.includes(databaseUrl)
        && !error.message.includes('private-test-value'),
    )
    assert.deepEqual(await readdir(tmpDir), [], 'failed database connection leaves no temporary workspace')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// Review fix 3: an encrypt/decrypt child that fails early, fails midway or cannot write must end in a RecoveryError
// through normal cleanup: no unhandled EPIPE, no plaintext or partial output left behind.
const FAKE_FILTER = `import { writeFileSync } from 'node:fs'
const mode = process.argv[2]
if (mode === 'stall') {
  // Alive, deaf to SIGTERM, never reading stdin: the input pipeline fills the pipe and blocks.
  writeFileSync(process.argv[3], String(process.pid))
  process.on('SIGTERM', () => {})
  setInterval(() => {}, 1000)
} else {
if (mode === 'exit-early') { process.stderr.write('age: error: header is invalid\\n'); process.exit(1) }
if (mode === 'fail-mid') {
  let seen = 0
  process.stdin.on('data', (chunk) => {
    seen += chunk.length
    if (seen > 65536) { process.stdout.write(chunk.subarray(0, 1000)); process.stderr.write('age: error: no identity matched any of the recipients\\n'); process.exit(1) }
  })
} else process.stdin.pipe(process.stdout)
}
`

async function filterFixture(callback) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'sf-filter-'))
  const stray = []
  const record = (error) => stray.push(error)
  process.on('unhandledRejection', record)
  process.on('uncaughtException', record)
  try {
    const script = path.join(dir, 'fake-age.mjs')
    await writeFile(script, FAKE_FILTER)
    const input = path.join(dir, 'input.bin')
    const bytes = randomBytes(16 * 1024 * 1024) // far beyond a pipe buffer, so an early exit means EPIPE
    await writeFile(input, bytes)
    await callback({ dir, input, bytes, command: (mode) => [process.execPath, script, mode] })
    await new Promise((resolve) => setTimeout(resolve, 100))
  } finally {
    process.off('unhandledRejection', record)
    process.off('uncaughtException', record)
    await rm(dir, { recursive: true, force: true })
  }
  assert.deepEqual(stray.map(String), [], 'nothing unhandled')
}

test('the filter fails under control when the child exits early, fails midway or cannot be written, and leaves no partial output', async () => {
  await filterFixture(async ({ dir, input, bytes, command }) => {
    const run = (mode, to) => { const [exe, ...args] = command(mode); return filterThrough(exe, args, input, to) }
    const out = (name) => path.join(dir, name)
    await run('copy', out('copy.bin'))
    assert.ok((await readFile(out('copy.bin'))).equals(bytes), 'a healthy child copies every byte')

    await assert.rejects(run('exit-early', out('early.bin')), (error) => error instanceof RecoveryError && /exited with 1: age: error: header is invalid/.test(error.message))
    await assert.rejects(run('fail-mid', out('mid.bin')), (error) => error instanceof RecoveryError && /no identity matched/.test(error.message))
    // Output that cannot be written: a missing directory, and an existing file (never overwritten, never removed).
    await assert.rejects(run('copy', path.join(dir, 'missing', 'out.bin')), (error) => error instanceof RecoveryError && /ENOENT/.test(error.message))
    await writeFile(out('existing.bin'), 'keep me')
    await assert.rejects(run('copy', out('existing.bin')), (error) => error instanceof RecoveryError && /EEXIST/.test(error.message))
    assert.equal(await readFile(out('existing.bin'), 'utf8'), 'keep me')
    await assert.rejects(filterThrough(path.join(dir, 'no-such-tool'), [], input, out('nothing.bin')), (error) => error instanceof RecoveryError && /could not start/.test(error.message))
    assert.deepEqual((await readdir(dir)).sort(), ['copy.bin', 'existing.bin', 'fake-age.mjs', 'input.bin'], 'no partial output left behind')
  })
})

// A stalled child (alive, never reading stdin) must not hold the filter open when the other side fails: both streams
// are cancelled and the child stopped at once, with bounded completion. (Review fix: no wait on the blocked pipeline.)
async function stalledRun({ dir, command }, from, to) {
  const pidFile = path.join(dir, 'stall.pid')
  const [exe, ...args] = command('stall')
  const started = Date.now()
  const outcome = await filterThrough(exe, [...args, pidFile], from, to, { killGraceMs: 500 }).then(() => null, (error) => error)
  const elapsed = Date.now() - started
  // If the child ever started it wrote its pid; whether or not it did, it must not be alive now.
  await new Promise((resolve) => setTimeout(resolve, 1500))
  const pid = await readFile(pidFile, 'utf8').then(Number, () => null)
  const alive = pid !== null && (() => { try { process.kill(pid, 0); return true } catch { return false } })()
  if (alive) process.kill(pid)
  return { outcome, elapsed, alive }
}

test('a stalled child is stopped at once when the output cannot be created: bounded, terminated, nothing left', { timeout: 20_000 }, async () => {
  await filterFixture(async ({ dir, input, command }) => {
    const { outcome, elapsed, alive } = await stalledRun({ dir, command }, input, path.join(dir, 'missing', 'out.bin'))
    assert.ok(outcome instanceof RecoveryError && /ENOENT/.test(outcome.message), String(outcome))
    assert.ok(elapsed < 5000, `bounded (${elapsed} ms)`)
    assert.equal(alive, false, 'the child was terminated')
    assert.deepEqual((await readdir(dir)).filter((name) => name !== 'stall.pid').sort(), ['fake-age.mjs', 'input.bin'], 'no output left behind')
  })
})

test('a stalled child is stopped at once when the input fails; the partial output it was writing is removed', { timeout: 20_000 }, async () => {
  await filterFixture(async ({ dir, command }) => {
    const target = path.join(dir, 'partial.bin')
    const { outcome, elapsed, alive } = await stalledRun({ dir, command }, path.join(dir, 'no-such-input.bin'), target)
    assert.ok(outcome instanceof RecoveryError && /ENOENT/.test(outcome.message), String(outcome))
    assert.ok(elapsed < 5000, `bounded (${elapsed} ms)`)
    assert.equal(alive, false, 'the child was terminated')
    assert.equal(await readFile(target).then(() => 'exists', () => 'gone'), 'gone', 'the partial output was removed')
  })
})

test('a decryption failure during restore removes the temporary plaintext and changes nothing', async () => {
  await filterFixture(async ({ dir, input, command }) => {
    const tmpDir = path.join(dir, 'tmp')
    await rm(tmpDir, { recursive: true, force: true })
    await import('node:fs/promises').then(({ mkdir }) => mkdir(tmpDir))
    const sha256 = createHash('sha256').update(await readFile(input)).digest('hex')
    const manifest = { source: { host: 'source.example', database: 'shop' }, archive: { sha256 }, dump: { sha256: 'never' }, tables: {} }
    let queries = 0
    const emptyTarget = { connect: async () => ({ query: async () => { queries += 1; return { rows: [{ n: 0 }] } }, release() {} }) }
    for (const mode of ['exit-early', 'fail-mid']) {
      await assert.rejects(restoreDatabase({
        pool: emptyTarget, databaseUrl: 'postgresql://operator:secret@target.example/restored', archive: input, manifest,
        identity: 'unused', ageCommand: command(mode), tmpDir,
      }), (error) => error instanceof RecoveryError, mode)
      assert.deepEqual(await readdir(tmpDir), [], `${mode}: no temporary plaintext left`)
    }
    assert.equal(queries, 2, 'only the empty-target check ran: nothing was restored')
  })
})

test('the release manifest names the commit, every migration by hash and the deploy configuration', async () => {
  const manifest = await releaseManifest({ workerVersion: 'v-1', image: 'sha256:abc' })
  assert.match(manifest.commit, /^[0-9a-f]{40}$/)
  assert.equal(typeof manifest.uncommittedChanges, 'boolean')
  assert.equal(manifest.migrations.head, await codeMigrationHead())
  assert.equal(manifest.migrations.count, (await readdir(new URL('../db/migrations/', import.meta.url))).filter((name) => name.endsWith('.sql')).length)
  assert.match(manifest.migrations.sha256, /^[0-9a-f]{64}$/)
  assert.match(manifest.files['wrangler.jsonc'], /^[0-9a-f]{64}$/)
  assert.deepEqual([manifest.workerVersion, manifest.image], ['v-1', 'sha256:abc'])
})
