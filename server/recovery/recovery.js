import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { withTransaction } from '../db/pool.js'
import { holdEmails } from '../repositories/emailOutboxRepository.js'
import { setCheckoutPaused } from '../repositories/orderRepository.js'
import { insertSecurityEvent, SECURITY_EVENTS } from '../security/events.js'
import { integrityProblems } from './integrity.js'

// Recoverability (security sweep WP7, B6.2-B6.3). Database backups are `pg_dump -Fc` archives encrypted with `age`
// to public recipients, so the machine that takes a backup cannot read one; the identity (private key) stays
// offline. Each archive has a plaintext manifest (no customer data): checksums, migration head, row counts and the
// media manifest. Restores go only into a new, empty database and are followed by the post-restore quarantine.

export class RecoveryError extends Error {
  constructor(message) {
    super(message)
    this.name = 'RecoveryError'
  }
}

const MIGRATIONS = fileURLToPath(new URL('../db/migrations/', import.meta.url))
const AGE_RECIPIENT = /^age1[02-9ac-hj-np-z]{58}$/
const FORMAT = 1

const CHILD_CONSEQUENCES = new Set(['EPIPE', 'ECONNRESET', 'EOF', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_STREAM_DESTROYED'])
const firstLine = (text) => String(text).trim().split('\n')[0]?.slice(0, 300) ?? ''
const tool = (pgBin, name) => (pgBin ? path.join(pgBin, name) : name)
const safeFailureCode = (error) => {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,32}$/i.test(error.code) ? error.code : null
  return code ?? (error?.name === 'AggregateError' ? 'AggregateError' : 'unexpected error')
}

/** The connection for pg_dump/pg_restore as PG* variables: never in argv, where a password shows in process lists. */
export function pgEnv(databaseUrl) {
  const url = new URL(databaseUrl)
  return {
    PGHOST: url.hostname,
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGSSLMODE: url.searchParams.get('sslmode') ?? 'prefer',
    PGCHANNELBINDING: url.searchParams.get('channel_binding') ?? 'prefer',
    PGAPPNAME: 'special-finds-recovery',
  }
}

function run(command, args, { env = {}, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.once('error', (error) => reject(new RecoveryError(`${path.basename(command)} could not start (${error.code ?? error.message}).`)))
    child.once('close', (code) => (code === 0 ? resolve(stdout) : reject(new RecoveryError(`${path.basename(command)} exited with ${code}: ${firstLine(stderr)}`))))
  })
}

/**
 * Streams `from` through a filter command (stdin to stdout) into a new file `to`.
 *
 * Each pipeline has its own failure handler. The first failure on either side cancels everything at once: every
 * stream is destroyed (so neither pipeline can wait on its companion, e.g. a stalled child that never reads stdin)
 * and the child is stopped, forcibly after `killGraceMs`; if it has still not closed after a second grace period the
 * wait ends anyway. Only then is the incomplete output removed and a RecoveryError thrown, so the caller's cleanup
 * always runs and nothing is left unhandled.
 *
 * The output is created exclusively (`wx`). An existing `to` is refused before the child starts, and cleanup only
 * ever removes a file this call itself opened.
 */
export async function filterThrough(command, args, from, to, { killGraceMs = 5_000 } = {}) {
  const name = path.basename(command)
  if (await lstat(to).then(() => true, () => false)) throw new RecoveryError(`${name} failed: EEXIST (the output already exists)`)
  const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const input = createReadStream(from)
  const output = createWriteStream(to, { flags: 'wx' })
  let created = false
  output.once('open', () => { created = true })

  let failure = null
  let stopped = false
  let escalate = null
  let abandon = null
  let giveUp
  const deadline = new Promise((resolve) => { giveUp = resolve })
  function stop() {
    if (stopped) return
    stopped = true
    for (const stream of [input, child.stdin, child.stdout, output]) stream.destroy()
    child.kill()
    escalate = setTimeout(() => {
      child.kill('SIGKILL')
      abandon = setTimeout(() => giveUp({ timedOut: true }), killGraceMs)
    }, killGraceMs)
  }
  const exited = new Promise((resolve) => {
    child.once('error', (error) => { stop(); resolve({ error }) })
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
  // Handled the moment it happens, whichever side fails first.
  const watch = (promise) => promise.catch((error) => { failure ??= error; stop() })
  const streams = Promise.all([watch(pipeline(input, child.stdin)), watch(pipeline(child.stdout, output))])
  const exit = await Promise.race([Promise.all([streams, exited]).then(([, result]) => result), deadline])
  clearTimeout(escalate)
  clearTimeout(abandon)
  if (!failure && !exit.error && !exit.timedOut && exit.code === 0) return

  if (!output.closed) await new Promise((resolve) => { output.once('close', resolve); output.destroy() })
  if (created) await rm(to, { force: true })
  if (exit.error) throw new RecoveryError(`${name} could not start (${exit.error.code ?? exit.error.message}).`)
  // Our own read or write failing (ENOENT, EEXIST, ENOSPC…) is the cause; a broken pipe only follows the child's exit.
  if (failure && !CHILD_CONSEQUENCES.has(failure.code)) throw new RecoveryError(`${name} failed: ${failure.code ?? 'stream error'}`)
  if (exit.timedOut) throw new RecoveryError(`${name} did not exit after it was stopped.`)
  if (exit.code !== 0 && firstLine(stderr)) throw new RecoveryError(`${name} exited with ${exit.code}: ${firstLine(stderr)}`)
  throw new RecoveryError(`${name} failed: ${failure?.code ?? `exit ${exit.code ?? exit.signal}`}`)
}

async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return { sha256: hash.digest('hex'), bytes: (await stat(file)).size }
}

/** The newest migration this code ships: the head a restored database must be at (or be migrated to). */
export async function codeMigrationHead() {
  return (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).sort().at(-1)
}

/** Row counts of every table, applied migrations, the environment marker and the media manifest. */
export async function databaseFacts(db) {
  const tables = {}
  const names = (await db.query("SELECT relname AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p') ORDER BY 1")).rows
  for (const { name } of names) tables[name] = Number((await db.query(`SELECT count(*) AS n FROM public.${pg.escapeIdentifier(name)}`)).rows[0].n)
  const migrations = (await db.query('SELECT name FROM schema_migrations ORDER BY name')).rows.map((row) => row.name)
  const environment = 'deployment_environment' in tables
    ? (await db.query('SELECT environment FROM deployment_environment')).rows[0]?.environment ?? null
    : null
  return {
    tables,
    migrations: { count: migrations.length, head: migrations.at(-1) ?? null },
    environment,
    media: await mediaFromDatabase(db),
  }
}

export async function mediaFromDatabase(db) {
  return (await db.query('SELECT storage_key, byte_size, content_type FROM media_files ORDER BY id')).rows
    .map((row) => ({ key: row.storage_key, bytes: Number(row.byte_size), type: row.content_type }))
}

/**
 * One consistent backup: the manifest facts and pg_dump read the same exported snapshot. The plaintext dump is
 * checked with `pg_restore --list`, hashed, encrypted to the recipients, and removed. Returns the manifest.
 */
export async function backupDatabase({ pool, databaseUrl, outDir, recipients, pgBin = '', ageCommand = ['age'], now = new Date(), tmpDir = os.tmpdir() }) {
  if (!recipients?.length || recipients.some((recipient) => !AGE_RECIPIENT.test(recipient))) throw new RecoveryError('Give at least one age recipient (age1…).')
  const name = `special-finds-${now.toISOString().replace(/[:.]/g, '-')}`
  let stage = 'creating the output directory'
  let work
  let client
  try {
    await mkdir(outDir, { recursive: true })
    stage = 'creating the temporary workspace'
    work = await mkdtemp(path.join(tmpDir, 'sf-backup-'))
    stage = 'connecting to the database'
    client = await pool.connect()
    stage = 'reading the database snapshot'
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const snapshot = (await client.query('SELECT pg_export_snapshot() AS id')).rows[0].id
    const facts = await databaseFacts(client)
    const source = (await client.query("SELECT current_database() AS database, current_setting('server_version') AS version")).rows[0]
    const dump = path.join(work, 'database.dump')
    stage = 'running pg_dump'
    await run(tool(pgBin, 'pg_dump'), ['--format=custom', '--no-owner', '--no-privileges', `--snapshot=${snapshot}`, '--file', dump], { env: pgEnv(databaseUrl) })
    stage = 'committing the database snapshot'
    await client.query('COMMIT')

    stage = 'validating the PostgreSQL archive'
    const toc = await run(tool(pgBin, 'pg_restore'), ['--list', dump])
    if (!/TABLE DATA public schema_migrations/.test(toc)) throw new RecoveryError('The dump has no schema_migrations data; it is not a Special Finds database.')
    const archive = path.join(outDir, `${name}.dump.age`)
    const plain = await digest(dump)
    stage = 'encrypting the database archive'
    await filterThrough(ageCommand[0], [...ageCommand.slice(1), '--encrypt', ...recipients.flatMap((recipient) => ['--recipient', recipient])], dump, archive)
    const manifest = {
      format: FORMAT,
      createdAt: now.toISOString(),
      source: { host: new URL(databaseUrl).hostname, database: source.database, serverVersion: source.version },
      ...facts,
      dump: { ...plain, tocEntries: toc.split('\n').filter((line) => line && !line.startsWith(';')).length, tool: firstLine(await run(tool(pgBin, 'pg_dump'), ['--version'])) },
      archive: { file: path.basename(archive), ...(await digest(archive)), recipients },
    }
    const manifestFile = path.join(outDir, `${name}.manifest.json`)
    stage = 'writing the manifest'
    await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
    return { manifest, archive, manifestFile }
  } catch (error) {
    await client?.query('ROLLBACK').catch(() => {})
    if (error instanceof RecoveryError) throw new RecoveryError(`Backup failed while ${stage}: ${error.message}`)
    throw new RecoveryError(`Backup failed while ${stage} (${safeFailureCode(error)}).`)
  } finally {
    client?.release()
    if (work) await rm(work, { recursive: true, force: true }).catch((error) => {
      throw new RecoveryError(`Backup failed while removing the temporary workspace (${safeFailureCode(error)}).`)
    })
  }
}

export async function readManifest(file) {
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  if (manifest?.format !== FORMAT || !manifest.archive?.sha256 || !manifest.dump?.sha256 || !manifest.tables) throw new RecoveryError('Not a Special Finds backup manifest.')
  return manifest
}

/**
 * Restores an archive into a new, empty database (`pool` is that target, identity-checked and unmarked; one
 * connection is held throughout, since the restored marker makes the guard refuse new ones). The archive and the
 * decrypted dump must match the manifest; afterwards every table's row count must too. Never over the source, never
 * over a database with anything in it.
 */
export async function restoreDatabase({ pool, databaseUrl, archive, manifest, identity, pgBin = '', ageCommand = ['age'], tmpDir = os.tmpdir() }) {
  const target = new URL(databaseUrl)
  if (target.hostname === manifest.source.host && decodeURIComponent(target.pathname.slice(1)) === manifest.source.database) {
    throw new RecoveryError('Refusing to restore over the database the backup was taken from.')
  }
  const client = await pool.connect()
  const work = await mkdtemp(path.join(tmpDir, 'sf-restore-'))
  let facts
  try {
    if ((await client.query("SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace")).rows[0].n) {
      throw new RecoveryError('The target database is not empty; restore only into a new, empty database.')
    }
    if ((await digest(archive)).sha256 !== manifest.archive.sha256) throw new RecoveryError('The archive does not match its manifest; nothing was restored.')
    const dump = path.join(work, 'database.dump')
    await filterThrough(ageCommand[0], [...ageCommand.slice(1), '--decrypt', '--identity', identity], archive, dump)
    if ((await digest(dump)).sha256 !== manifest.dump.sha256) throw new RecoveryError('The decrypted dump does not match its manifest; nothing was restored.')
    const env = pgEnv(databaseUrl)
    await run(tool(pgBin, 'pg_restore'), ['--no-owner', '--no-privileges', '--exit-on-error', '--single-transaction', `--dbname=${env.PGDATABASE}`, dump], { env })
    facts = await databaseFacts(client)
  } finally {
    client.release()
    await rm(work, { recursive: true, force: true })
  }
  const mismatches = Object.keys({ ...manifest.tables, ...facts.tables })
    .filter((name) => manifest.tables[name] !== facts.tables[name])
    .map((name) => `${name}: ${facts.tables[name] ?? 'missing'} rows, manifest ${manifest.tables[name] ?? 'missing'}`)
  if (mismatches.length) throw new RecoveryError(`Restored row counts differ from the manifest: ${mismatches.join('; ')}`)
  return facts
}

/**
 * The mandatory post-restore quarantine (B6.3), in one transaction: every Admin session and reset link deleted,
 * every unsent email held, checkout paused, and one audit event. Then the migration head and integrity SQL are
 * checked. Reopening is an explicit operator step after review (`email:release`, Store Details → Resume checkout).
 */
export async function postRestore(pool, { expectedHead } = {}) {
  const head = expectedHead ?? await codeMigrationHead()
  const report = await withTransaction(pool, async (client) => {
    const sessionsDeleted = (await client.query('DELETE FROM admin_sessions')).rowCount
    const resetLinksDeleted = (await client.query('DELETE FROM admin_password_resets')).rowCount
    const emailsHeld = (await holdEmails(client)).length
    const checkoutPaused = await setCheckoutPaused(client, true)
    await insertSecurityEvent(client, { event: SECURITY_EVENTS.databaseRestored, outcome: 'info' })
    const migrationHead = (await client.query('SELECT max(name) AS head FROM schema_migrations')).rows[0].head
    return { sessionsDeleted, resetLinksDeleted, emailsHeld, checkoutPaused, migrationHead, expectedHead: head }
  })
  report.integrity = await integrityProblems(pool)
  report.problems = [
    ...(report.migrationHead === head ? [] : [report.migrationHead < head
      ? `The database is at ${report.migrationHead}; run db:migrate to reach ${head} before reopening.`
      : `The database is at ${report.migrationHead}, newer than this release (${head}); deploy a release that supports it.`]),
    ...Object.entries(report.integrity).map(([check, ids]) => `integrity ${check}: ${ids.slice(0, 20).join(', ')}${ids.length > 20 ? ` (+${ids.length - 20})` : ''}`),
  ]
  return report
}

/** Copies every manifest object missing from `dir` (same key, same size); never deletes or overwrites a copy. */
export async function backupMedia({ storage, media, dir }) {
  await mkdir(dir, { recursive: true })
  const report = { copied: 0, present: 0, unavailable: [] }
  for (const { key, bytes } of media) {
    const target = path.join(dir, path.basename(key))
    if ((await stat(target).catch(() => null))?.size === bytes) {
      report.present += 1
      continue
    }
    const partial = `${target}.partial`
    try {
      const object = await storage.open(key)
      await pipeline(object.stream, createWriteStream(partial))
      if ((await stat(partial)).size !== bytes) throw new Error('size')
      await rename(partial, target)
      report.copied += 1
    } catch {
      await rm(partial, { force: true })
      report.unavailable.push(key)
    }
  }
  return report
}

/** Every manifest object exists in `storage` with its recorded size (T-K04 media check). */
export async function verifyMedia({ storage, media }) {
  const problems = []
  for (const { key, bytes } of media) {
    try {
      const object = await storage.open(key)
      object.stream.destroy()
      if (object.byteSize !== bytes) problems.push(`${key}: ${object.byteSize} bytes, expected ${bytes}`)
    } catch {
      problems.push(`${key}: missing`)
    }
  }
  return problems
}

/**
 * What a deploy shipped (B6.3): commit, migration head and the hash of every migration, the Wrangler config and
 * the lockfile. The Worker version ID and Container image digest come from the deploy's own output.
 */
export async function releaseManifest({ root = process.cwd(), workerVersion = null, image = null, now = new Date() } = {}) {
  const git = (args) => run('git', args, { cwd: root }).then((text) => text.trim())
  const names = (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql')).sort()
  const migrationsHash = createHash('sha256')
  for (const name of names) migrationsHash.update(`${name}:${(await digest(path.join(MIGRATIONS, name))).sha256}\n`)
  const files = {}
  for (const name of ['wrangler.jsonc', 'package-lock.json', 'Dockerfile']) {
    files[name] = await digest(path.join(root, name)).then(({ sha256 }) => sha256, () => null)
  }
  return {
    format: FORMAT,
    createdAt: now.toISOString(),
    commit: await git(['rev-parse', 'HEAD']),
    uncommittedChanges: (await git(['status', '--porcelain'])).length > 0,
    migrations: { count: names.length, head: names.at(-1), sha256: migrationsHash.digest('hex') },
    files,
    workerVersion,
    image,
    node: process.version,
  }
}
