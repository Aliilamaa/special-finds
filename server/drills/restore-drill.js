// The restore drill (security sweep WP7, T-K01/T-K04/T-K05): a full pg_dump → age → pg_restore round trip into a
// NEW database of a disposable PostgreSQL (Docker), never a retained, shared or production one. Delivery is fenced
// outside the database: no dispatcher runs and the app gets a recording transport. Prints a JSON evidence report with
// timings; exits 1 if any check fails.
//   npm run drill:restore [-- --evidence <file>]
// Needs Docker Desktop, pg_dump/pg_restore 18 (PG_BIN, default C:\Program Files\PostgreSQL\18\bin when present) and
// network access once, to build the throwaway age image from Alpine's signed packages.
import { execFile, spawn } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { promisify } from 'node:util'
import pg from 'pg'
import WebSocket from 'ws'
import { loadConfig } from '../config.js'
import { migrateDeployment } from '../db/migrate.js'
import { createPool } from '../db/pool.js'
import { backupDatabase, backupMedia, databaseFacts, postRestore, restoreDatabase, verifyMedia } from '../recovery/recovery.js'
import { startServer } from '../runtime.js'
import { saveAdmin } from '../scripts/create-admin.js'
import { bootstrapEnvironment } from '../scripts/bootstrap-environment.js'
import { hashPassword } from '../security/password.js'
import { createSessionToken, hashSessionToken } from '../security/session.js'
import { createOrderService } from '../services/orderService.js'
import { createLocalMediaStorage } from '../storage/localMediaStorage.js'
import { OPERATOR, startDisposablePostgres } from '../tests/disposable-postgres.js'
import { validateCheckout } from '../validation/orders.js'

const AGE_IMAGE = 'special-finds-drill-age:1'
// Alpine 3.22 pinned by digest; age comes from Alpine's signed package repository.
const AGE_DOCKERFILE = 'FROM alpine:3.22@sha256:d406446bc05b82480756ce8f1287964d28768c23955fa9480d2a74a2eae7a654\nRUN apk add --no-cache age\n'
const PASSWORD = 'drill passphrase 123'
const silent = { info() {}, warn() {}, error() {} }

const docker = async (...args) => (await promisify(execFile)('docker', args, { windowsHide: true, timeout: 300_000 })).stdout.trim()
function dockerBuild(tag, dockerfile) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['build', '--quiet', '--tag', tag, '-'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.once('error', reject)
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`docker build failed: ${stderr.trim().split('\n').at(-1)}`))))
    child.stdin.end(dockerfile)
  })
}

async function timed(timings, name, step) {
  const start = performance.now()
  try { return await step() } finally { timings[name] = Math.round(performance.now() - start) }
}

const checkoutBody = (item, email, phone) => ({
  checkoutKey: randomUUID(),
  customer: { name: 'Drill Customer', email, phone },
  delivery: { zone: 'inside_beirut', area: 'Hamra', address: 'Drill Street', building: '', notes: '' },
  lines: [{ productId: item.productId, variantId: item.variantId, quantity: 1, expectedRegularCents: 4000, expectedUnitCents: 4000 }],
  expected: { subtotalCents: 4000, deliveryFeeCents: 500, totalCents: 4500 },
})

/** A small but complete store: Admin, a valid session and a reset link, media, Products, Orders in several states, unsent email; checkout open. */
async function seed(pool, mediaDir) {
  const admin = await saveAdmin(pool, { input: { username: 'drill_owner', email: 'owner@drill.example', name: 'Drill Owner' }, passwordHash: await hashPassword(PASSWORD) })
  await pool.query("UPDATE store_settings SET delivery_fee_inside_cents=500, delivery_fee_outside_cents=900, order_notification_email='orders@drill.example'")
  const sessionToken = createSessionToken()
  await pool.query("INSERT INTO admin_sessions(admin_id,token_hash,last_seen_at,expires_at) VALUES($1,$2,now(),now()+interval '1 day')", [admin.id, hashSessionToken(sessionToken)])
  await pool.query("INSERT INTO admin_password_resets(admin_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 hour')", [admin.id, randomBytes(32).toString('hex')])
  const items = []
  for (let index = 1; index <= 3; index += 1) {
    const key = `${randomUUID()}.png`
    const bytes = randomBytes(256 * index)
    await writeFile(path.join(mediaDir, key), bytes)
    const media = (await pool.query("INSERT INTO media_files(storage_key,original_filename,content_type,byte_size) VALUES($1,$2,'image/png',$3) RETURNING id", [key, `drill-${index}.png`, bytes.length])).rows[0]
    const product = (await pool.query("INSERT INTO products(status,name,slug,sku,base_price_cents) VALUES('active',$1,$2,$3,4000) RETURNING id", [`Drill Bag ${index}`, `drill-bag-${index}`, `DRILL-${index}`])).rows[0]
    await pool.query('INSERT INTO product_media(product_id,media_file_id,alt_text,position) VALUES($1,$2,$3,1)', [product.id, media.id, `Drill Bag ${index}`])
    const variant = (await pool.query("INSERT INTO product_variants(product_id,combination_key,stock,is_active) VALUES($1,'',10,true) RETURNING id", [product.id])).rows[0]
    items.push({ productId: String(product.id), variantId: String(variant.id) })
  }
  const service = createOrderService({ db: pool, baseUrl: '/media', ordersPerContactPerDay: Infinity })
  const ids = []
  for (const [index, item] of items.entries()) {
    const confirmation = await service.checkout(validateCheckout(checkoutBody(item, `drill${index}@gmail.com`, `71 00${index} 000`)))
    ids.push(String((await pool.query('SELECT id FROM orders WHERE tracking_id=$1', [confirmation.reference])).rows[0].id))
  }
  await service.transition(ids[0], 'confirm', admin.id)
  await service.dispatch(ids[0], admin.id)
  await service.transition(ids[1], 'cancel-spam', admin.id)
  return { items, service, sessionCookie: `sf_admin=${sessionToken}` }
}

async function drill() {
  const evidence = { drill: 'T-K01 restore drill', startedAt: new Date().toISOString(), host: os.hostname(), timings: {}, checks: {} }
  const { timings, checks } = evidence
  const work = await mkdtemp(path.join(os.tmpdir(), 'sf-drill-'))
  const dirs = Object.fromEntries(['backups', 'keys', 'media-live', 'media-backup'].map((name) => [name, path.join(work, name)]))
  for (const dir of Object.values(dirs)) await mkdir(dir)
  const pgBin = process.env.PG_BIN?.trim() || (existsSync('C:\\Program Files\\PostgreSQL\\18\\bin\\pg_dump.exe') ? 'C:\\Program Files\\PostgreSQL\\18\\bin' : '')
  let instance
  const pools = []
  const pool = (url, deployEnv, options) => { const created = createPool({ databaseUrl: url, deployEnv, pgPoolMax: 2 }, silent, options); pools.push(created); return created }
  try {
    await timed(timings, 'ageImageMs', () => dockerBuild(AGE_IMAGE, AGE_DOCKERFILE))
    const keyOutput = await docker('run', '--rm', AGE_IMAGE, 'age-keygen')
    const recipient = /public key: (age1[0-9a-z]+)/.exec(keyOutput)[1]
    await writeFile(path.join(dirs.keys, 'identity.txt'), `${keyOutput}\n`, { mode: 0o600 })
    await writeFile(path.join(dirs.keys, 'other.txt'), `${await docker('run', '--rm', AGE_IMAGE, 'age-keygen')}\n`, { mode: 0o600 })
    evidence.tools = { age: await docker('run', '--rm', AGE_IMAGE, 'age', '--version'), ageImage: AGE_DOCKERFILE.split('\n')[0].slice(5), pgBin: pgBin || 'PATH' }

    instance = await timed(timings, 'provisionMs', () => startDisposablePostgres())
    const admin = new pg.Pool({ connectionString: instance.url(OPERATOR), max: 1 })
    for (const name of ['sf_drill_source', 'sf_drill_restored', 'sf_drill_refused', 'sf_drill_unfenced']) await admin.query(`CREATE DATABASE ${name}`)
    await admin.end()
    const sourceUrl = instance.url(OPERATOR, 'sf_drill_source')
    const targetUrl = instance.url(OPERATOR, 'sf_drill_restored')

    // Source: a bootstrapped staging database, as in production (runtime role, matrix, marker).
    await bootstrapEnvironment({ pool: pool(sourceUrl, 'staging', { mode: 'bootstrap' }), database: 'sf_drill_source', logger: silent })
    const runtimePassword = randomBytes(18).toString('base64url')
    const source = pool(sourceUrl, 'staging')
    await source.query(`ALTER ROLE sf_runtime PASSWORD '${runtimePassword}'`)
    const { items, service, sessionCookie } = await timed(timings, 'seedMs', () => seed(source, dirs['media-live']))

    const { manifest, archive } = await timed(timings, 'backupMs', () => backupDatabase({
      pool: source, databaseUrl: sourceUrl, outDir: dirs.backups, recipients: [recipient], pgBin, ageCommand: ['docker', 'run', '--rm', '-i', AGE_IMAGE, 'age'],
    }))
    evidence.backup = { migrations: manifest.migrations, environment: manifest.environment, rows: manifest.tables, media: manifest.media.length, dump: manifest.dump, archive: { bytes: manifest.archive.bytes, sha256: manifest.archive.sha256 } }
    const media = await timed(timings, 'mediaBackupMs', () => backupMedia({ storage: createLocalMediaStorage(dirs['media-live']), media: manifest.media, dir: dirs['media-backup'] }))
    checks.mediaBackedUp = media.unavailable.length === 0 && media.copied === manifest.media.length

    // After the backup point: one more Order, which the restore loses by design (RPO), to reconcile from Admin email.
    await service.checkout(validateCheckout(checkoutBody(items[2], 'late@gmail.com', '71 999 000')))
    checks.archiveIsCiphertext = !(await readFile(archive)).includes(Buffer.from('schema_migrations'))

    // The live system before the incident: an unfenced instance on the source database, an Admin socket open on the
    // old session. (Its dispatcher sending the source's own email is pre-incident traffic, not the restored database's.)
    const runtimeUrl = (database) => instance.url('sf_runtime', database, runtimePassword)
    const baseConfig = { ...loadConfig(process.env), deployEnv: 'staging', mediaStorage: 'local', mediaDir: dirs['media-backup'], pgPoolMax: 2 }
    const recording = (sink) => ({ async send(message) { sink.push(message); return { providerMessageId: 'x' } } })
    const api = (port) => (method, route, { body, cookie } = {}) => fetch(`http://127.0.0.1:${port}/api/v1${route}`, {
      method, headers: { Origin: baseConfig.appOrigin, 'Content-Type': 'application/json', ...(cookie && { Cookie: cookie }) }, body: body && JSON.stringify(body),
    })
    const socket = (port, cookie) => new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/api/v1/admin/realtime`, { headers: { Origin: baseConfig.appOrigin, Cookie: cookie } })
      ws.once('open', () => resolve({ open: true, ws }))
      ws.once('unexpected-response', (_req, response) => { resolve({ open: false, status: response.statusCode }); ws.terminate() })
      ws.once('error', () => resolve({ open: false, status: 'error' }))
    })
    const oldSent = []
    const old = await startServer({ config: { ...baseConfig, databaseUrl: runtimeUrl('sf_drill_source') }, logger: silent, transport: recording(oldSent), port: 0, host: '127.0.0.1' })
    const oldPort = old.server.address().port
    const oldSocket = await socket(oldPort, sessionCookie)
    checks.oldSessionLiveBeforeFence = oldSocket.open && (await api(oldPort)('GET', '/admin/account', { cookie: sessionCookie })).status === 200

    // 1. The fence goes up OUTSIDE the database: the old instance stops (a rollout's SIGTERM), then the instance that
    //    will point at the restored database starts fenced (MAINTENANCE_MODE=on): no pool, no dispatcher, no realtime.
    const fenceUp = performance.now()
    const socketClosed = new Promise((resolve) => oldSocket.ws.once('close', (code) => resolve(code)))
    await old.close()
    evidence.fence = { oldSocketCloseCode: await socketClosed }
    checks.oldInstanceStopped = await fetch(`http://127.0.0.1:${oldPort}/api/v1/health/live`).then(() => false, () => true)
    const fenced = await startServer({ config: { ...baseConfig, databaseUrl: runtimeUrl('sf_drill_restored'), maintenance: true }, logger: silent, transport: recording([]), port: 0, host: '127.0.0.1' })
    const fencedApi = api(fenced.server.address().port)
    checks.fencedInstanceReportsIt = (await (await fencedApi('GET', '/health/live')).json()).maintenance === true && fenced.emailDispatcher === null

    // 2. While restore, migrate and quarantine run, everything an old client could try is probed continuously.
    const monitor = new pg.Pool({ connectionString: instance.url(OPERATOR), max: 1 })
    const probes = { rounds: 0, leaks: [], runtimeConnections: 0 }
    let probing = true
    const probeLoop = (async () => {
      while (probing) {
        const results = [
          ['storefront', (await fencedApi('GET', '/storefront')).status],
          ['checkout', (await fencedApi('POST', '/storefront/orders', { body: checkoutBody(items[0], 'during@gmail.com', '71 777 000') })).status],
          ['old session', (await fencedApi('GET', '/admin/account', { cookie: sessionCookie })).status],
          ['old session socket', (await socket(fenced.server.address().port, sessionCookie)).status],
        ]
        for (const [name, status] of results) if (status !== 503) probes.leaks.push(`${name}: ${status}`)
        probes.runtimeConnections = Math.max(probes.runtimeConnections, (await monitor.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = 'sf_runtime' AND datname = 'sf_drill_restored'")).rows[0].n)
        probes.rounds += 1
      }
    })()
    const target = pool(targetUrl, 'staging')
    try {
      // Restore into the new, empty database (bootstrap-mode guard: identity checked, no marker yet).
      const restored = await timed(timings, 'restoreMs', () => restoreDatabase({
        pool: pool(targetUrl, 'staging', { mode: 'bootstrap' }), databaseUrl: targetUrl, archive, manifest, identity: '/keys/identity.txt',
        pgBin, ageCommand: ['docker', 'run', '--rm', '-i', '--mount', `type=bind,source=${dirs.keys},target=/keys,readonly`, AGE_IMAGE, 'age'],
      }))
      checks.rowCountsMatch = true // restoreDatabase throws otherwise
      checks.markerRestored = restored.environment === 'staging'
      const restoredState = (await target.query("SELECT (SELECT checkout_paused FROM store_settings) AS paused, (SELECT count(*)::int FROM admin_sessions) AS sessions, (SELECT count(*)::int FROM email_outbox WHERE status = 'pending') AS pending")).rows[0]
      evidence.snapshotAsRestored = restoredState
      checks.snapshotWasDangerous = restoredState.paused === false && restoredState.sessions === 1 && restoredState.pending > 0
      // The restored schema is already at the head: migrate applies nothing and re-grants the runtime matrix (--no-privileges dump).
      checks.noMigrationsPending = await timed(timings, 'migrateMs', () => migrateDeployment({ pool: target, logger: silent })) === 0
      const report = await timed(timings, 'postRestoreMs', () => postRestore(target))
      evidence.postRestore = report
      checks.postRestoreClean = report.problems.length === 0 && report.sessionsDeleted === 1 && report.resetLinksDeleted === 1 && report.emailsHeld > 0 && report.checkoutPaused
      checks.mediaVerified = (await verifyMedia({ storage: createLocalMediaStorage(dirs['media-backup']), media: (await databaseFacts(target)).media })).length === 0
    } finally {
      // The fence comes down only here, after quarantine (or on any failure, ending the rehearsal).
      probing = false
      await probeLoop
      await monitor.end()
      await fenced.close()
    }
    timings.fencedMs = Math.round(performance.now() - fenceUp)
    evidence.fence = { ...evidence.fence, probeRounds: probes.rounds, leaks: probes.leaks, maxRuntimeConnectionsToRestored: probes.runtimeConnections }
    checks.fenceHeldUntilQuarantine = probes.rounds >= 5 && probes.leaks.length === 0 && probes.runtimeConnections === 0

    // 3. Fence down only after quarantine: an unfenced instance with a live dispatcher and a recording transport.
    const sent = []
    const opened = await startServer({ config: { ...baseConfig, databaseUrl: runtimeUrl('sf_drill_restored') }, logger: silent, transport: recording(sent), port: 0, host: '127.0.0.1' })
    try {
      await timed(timings, 'smokeMs', async () => {
        const port = opened.server.address().port
        const call = api(port)
        checks.oldSessionRevoked = (await call('GET', '/admin/account', { cookie: sessionCookie })).status === 401
        checks.oldSessionSocketRefused = (await socket(port, sessionCookie)).open === false
        const storefront = await (await call('GET', '/storefront')).json()
        checks.storefrontServesPaused = storefront.settings.checkoutPaused === true
        const refused = await call('POST', '/storefront/orders', { body: checkoutBody(items[0], 'after@gmail.com', '71 888 000') })
        checks.checkoutRefused = refused.status === 503 && (await refused.json()).error.code === 'checkout_paused'
        const login = await call('POST', '/auth/login', { body: { username: 'drill_owner', password: PASSWORD } })
        const cookie = login.headers.get('set-cookie')?.split(';')[0]
        checks.adminSignsIn = login.status === 200 && Boolean(cookie)
        const orders = await (await call('GET', '/admin/orders?page=1&pageSize=25', { cookie })).json()
        checks.ordersRestored = orders.pagination.total === manifest.tables.orders
        const security = await (await call('GET', '/admin/security', { cookie })).json()
        checks.restoreAudited = security.recent.some((event) => event.event === 'database_restored')
        checks.mediaServed = (await fetch(`http://127.0.0.1:${port}/media/${manifest.media[0].key}`)).status === 200
        await opened.emailDispatcher.runOnce() // a full dispatcher cycle: held rows are never claimed
      })
    } finally {
      await opened.close()
    }
    checks.noEmailSent = sent.length === 0
    checks.unsentEmailHeld = (await target.query("SELECT count(*)::int AS n FROM email_outbox WHERE status IN ('pending', 'processing')")).rows[0].n === 0
    evidence.lostAfterBackupPoint = { orders: (await source.query('SELECT count(*)::int AS n FROM orders')).rows[0].n - manifest.tables.orders }

    // Counterfactual, on its own scratch database: the same archive restored WITHOUT the fence, an instance started
    // before quarantine. The probes must see the window the fence closes (old session, open checkout, email sent).
    const unfencedUrl = instance.url(OPERATOR, 'sf_drill_unfenced')
    await restoreDatabase({
      pool: pool(unfencedUrl, 'staging', { mode: 'bootstrap' }), databaseUrl: unfencedUrl, archive, manifest, identity: '/keys/identity.txt',
      pgBin, ageCommand: ['docker', 'run', '--rm', '-i', '--mount', `type=bind,source=${dirs.keys},target=/keys,readonly`, AGE_IMAGE, 'age'],
    })
    await migrateDeployment({ pool: pool(unfencedUrl, 'staging'), logger: silent })
    const leakedSent = []
    const unfenced = await startServer({ config: { ...baseConfig, databaseUrl: runtimeUrl('sf_drill_unfenced') }, logger: silent, transport: recording(leakedSent), port: 0, host: '127.0.0.1' })
    try {
      const call = api(unfenced.server.address().port)
      await unfenced.emailDispatcher.runOnce()
      evidence.counterfactual = {
        oldSession: (await call('GET', '/admin/account', { cookie: sessionCookie })).status,
        checkout: (await call('POST', '/storefront/orders', { body: checkoutBody(items[0], 'window@gmail.com', '71 666 000') })).status,
        emailsSent: leakedSent.length,
      }
    } finally {
      await unfenced.close()
    }
    checks.probesWouldSeeTheWindow = evidence.counterfactual.oldSession === 200 && evidence.counterfactual.checkout === 201 && evidence.counterfactual.emailsSent > 0

    // Refusals leave a target empty: a tampered archive (checksum), the wrong identity (age), a non-empty target.
    const refusedUrl = instance.url(OPERATOR, 'sf_drill_refused')
    const ageWithKeys = ['docker', 'run', '--rm', '-i', '--mount', `type=bind,source=${dirs.keys},target=/keys,readonly`, AGE_IMAGE, 'age']
    const attempt = (options) => restoreDatabase({ pool: pool(refusedUrl, 'staging', { mode: 'bootstrap' }), databaseUrl: refusedUrl, manifest, pgBin, ageCommand: ageWithKeys, ...options }).then(() => 'restored', (error) => error.message)
    const tampered = path.join(dirs.backups, 'tampered.dump.age')
    const bytes = await readFile(archive)
    bytes[bytes.length - 100] ^= 1
    await writeFile(tampered, bytes)
    evidence.refusals = {
      tamperedArchive: await attempt({ archive: tampered, identity: '/keys/identity.txt' }),
      wrongIdentity: await attempt({ archive, identity: '/keys/other.txt' }),
      nonEmptyTarget: await restoreDatabase({ pool: pool(targetUrl, 'staging'), databaseUrl: targetUrl, archive, manifest, identity: '/keys/identity.txt', pgBin, ageCommand: ageWithKeys }).then(() => 'restored', (error) => error.message),
    }
    checks.refusalsLeaveTargetEmpty = Object.values(evidence.refusals).every((outcome) => outcome !== 'restored')
      && (await pool(refusedUrl, 'staging', { mode: 'bootstrap' }).query("SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace")).rows[0].n === 0
    timings.recoveryMs = timings.restoreMs + timings.migrateMs + timings.postRestoreMs + timings.smokeMs
  } finally {
    for (const created of pools) await created.end().catch(() => {})
    await instance?.stop()
    await rm(work, { recursive: true, force: true }) // the identity included
  }
  evidence.finishedAt = new Date().toISOString()
  evidence.passed = Object.values(evidence.checks).every((value) => value === true)
  return evidence
}

const evidenceFile = process.argv.includes('--evidence') ? process.argv[process.argv.indexOf('--evidence') + 1] : null
drill().then(async (evidence) => {
  const text = `${JSON.stringify(evidence, null, 2)}\n`
  if (evidenceFile) await writeFile(evidenceFile, text)
  process.stdout.write(text)
  if (!evidence.passed) process.exitCode = 1
}, (error) => {
  console.error(`Restore drill failed: ${error.message}`)
  process.exitCode = 1
})
