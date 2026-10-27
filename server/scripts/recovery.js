import path from 'node:path'
import { stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { pathToFileURL } from 'node:url'
import { configuredMediaStorage } from '../app.js'
import { ConfigError, getConfig } from '../config.js'
import { assertDirectHost } from '../db/migrate.js'
import { createPool } from '../db/pool.js'
import { BOOTSTRAPPED, DatabaseSafetyError } from '../db/safety.js'
import { integrityProblems } from '../recovery/integrity.js'
import {
  backupDatabase, backupMedia, databaseFacts, postRestore, readManifest, RecoveryError, releaseManifest, restoreDatabase, verifyMedia,
} from '../recovery/recovery.js'
import { copyMedia, createOffsiteClient, offsiteSetting, uploadBackup, verifyLatest } from '../recovery/offsite.js'
import { createLocalMediaStorage } from '../storage/localMediaStorage.js'

/**
 * Recovery tools for the operator (security sweep WP7; runbook in server/PRODUCTION.md). The database is the one
 * DATABASE_URL names, through the guarded pool (DEPLOY_ENV must match its marker). External tools: PG_BIN (directory
 * of pg_dump/pg_restore, else PATH) and AGE (the age binary, else PATH).
 *   backup --out DIR --recipient age1… [--recipient …]   encrypted pg_dump + manifest (also the media manifest)
 *   restore --archive F --manifest M --identity KEYFILE    into a NEW, empty database only; asks to retype the target
 *   post-restore                                            the quarantine: sessions, reset links, outbox, checkout
 *   integrity                                               integrity SQL
 *   facts                                                   row counts, migration head, marker (no customer data)
 *   media-backup --manifest M --to DIR                      copy missing media objects; never deletes
 *   media-verify --manifest M [--from DIR]                  every manifest object present with its size
 *   release-manifest [--worker-version ID] [--image DIGEST] what this checkout would ship
 * Off-site, in the locked R2 backup bucket (no database connection; OFFSITE_ENVIRONMENT, R2_ACCOUNT_ID and
 * OFFSITE_R2_ACCESS_KEY_ID / _SECRET_ACCESS_KEY / _BUCKET; media also MEDIA_SOURCE_R2_ACCESS_KEY_ID / _SECRET_ACCESS_KEY
 * / _BUCKET, a read-only token):
 *   offsite-upload --manifest M                             archive, then manifest; never replaces an object
 *   offsite-media --manifest M                              copy media objects missing off-site
 *   offsite-verify [--max-age-hours 26]                     newest backup fresh and intact; bucket under 80% of free
 */
function option(argv, name, { many = false, required = true } = {}) {
  const values = argv.flatMap((value, index) => (value === `--${name}` ? [argv[index + 1]] : []))
  if (values.some((value) => !value || value.startsWith('--'))) throw new ConfigError(`--${name} needs a value.`)
  if (required && !values.length) throw new ConfigError(`--${name} is required.`)
  return many ? values : values[0] ?? null
}

async function prompt(question) {
  const terminal = createInterface({ input: stdin, output: stdout })
  try { return (await terminal.question(question)).trim() } finally { terminal.close() }
}

const tools = () => ({ pgBin: process.env.PG_BIN?.trim() ?? '', ageCommand: [process.env.AGE?.trim() || 'age'] })
const print = (value) => stdout.write(`${JSON.stringify(value, null, 2)}\n`)

function required(name) {
  const value = process.env[name]?.trim()
  if (!value) throw new ConfigError(`${name} is required.`)
  return value
}

async function offsite(command, argv) {
  const environment = required('OFFSITE_ENVIRONMENT')
  // Every R2 setting is checked before any request; a failure names the setting and the problem, never the value.
  const setting = (name, shape) => offsiteSetting(process.env, name, shape)
  const accountId = setting('R2_ACCOUNT_ID', 'account')
  const bucket = setting('OFFSITE_R2_BUCKET', 'bucket')
  const client = createOffsiteClient({ accountId, accessKeyId: setting('OFFSITE_R2_ACCESS_KEY_ID', 'keyId'), secretAccessKey: setting('OFFSITE_R2_SECRET_ACCESS_KEY', 'secret') })
  if (command === 'offsite-upload') return print(await uploadBackup({ client, bucket, environment, manifestFile: path.resolve(option(argv, 'manifest')) }))
  if (command === 'offsite-media') {
    const { media } = await readManifest(option(argv, 'manifest'))
    const source = media.length ? createOffsiteClient({ accountId, accessKeyId: setting('MEDIA_SOURCE_R2_ACCESS_KEY_ID', 'keyId'), secretAccessKey: setting('MEDIA_SOURCE_R2_SECRET_ACCESS_KEY', 'secret') }) : null
    const report = await copyMedia({ source, sourceBucket: media.length ? setting('MEDIA_SOURCE_R2_BUCKET', 'bucket') : null, client, bucket, environment, media })
    print(report)
    if (report.unavailable.length) process.exitCode = 1
    return undefined
  }
  if (command === 'offsite-verify') {
    const maxAgeHours = Number(option(argv, 'max-age-hours', { required: false }) ?? 26)
    const report = await verifyLatest({ client, bucket, environment, maxAgeHours })
    print(report)
    if (report.problems.length) process.exitCode = 1
    return undefined
  }
  throw new ConfigError('Use offsite-upload, offsite-media or offsite-verify.')
}

async function withPool(config, callback, options) {
  if (BOOTSTRAPPED.has(config.deployEnv)) assertDirectHost(config.databaseUrl)
  const pool = createPool({ ...config, pgPoolMax: 1 }, console, options)
  try { return await callback(pool) } finally { await pool.end() }
}

export async function main(argv = process.argv.slice(2)) {
  const [command] = argv
  if (command === 'release-manifest') {
    return print(await releaseManifest({ workerVersion: option(argv, 'worker-version', { required: false }), image: option(argv, 'image', { required: false }) }))
  }
  if (command?.startsWith('offsite-')) return offsite(command, argv)
  const config = getConfig()
  switch (command) {
    case 'backup': {
      const outDir = path.resolve(option(argv, 'out'))
      const recipients = option(argv, 'recipient', { many: true })
      const { manifest, archive, manifestFile } = await withPool(config, (pool) => backupDatabase({ pool, databaseUrl: config.databaseUrl, outDir, recipients, ...tools() }))
      return print({ archive, manifestFile, migrations: manifest.migrations, rows: Object.values(manifest.tables).reduce((sum, n) => sum + n, 0), media: manifest.media.length, dump: manifest.dump, sealed: manifest.archive })
    }
    case 'restore': {
      if (!stdin.isTTY || !stdout.isTTY) throw new ConfigError('Restore requires an interactive terminal.')
      const manifest = await readManifest(option(argv, 'manifest'))
      const target = new URL(config.databaseUrl)
      stdout.write(`Restore ${manifest.archive.file} (${manifest.createdAt}, ${manifest.migrations.head}) into ${target.hostname}/${target.pathname.slice(1)}.\n`)
      if (await prompt('Retype the target host: ') !== target.hostname || await prompt('Retype the target database: ') !== decodeURIComponent(target.pathname.slice(1))) {
        throw new RecoveryError('The typed target does not match DATABASE_URL; nothing was restored.')
      }
      // Bootstrap mode: the identity is checked and the target must carry no marker yet (a new database).
      const facts = await withPool(config, (pool) => restoreDatabase({
        pool, databaseUrl: config.databaseUrl, archive: path.resolve(option(argv, 'archive')), manifest, identity: path.resolve(option(argv, 'identity')), ...tools(),
      }), BOOTSTRAPPED.has(config.deployEnv) ? { mode: 'bootstrap' } : undefined)
      stdout.write('Restored; row counts match the manifest. Next: db:migrate (privileges), then recovery post-restore.\n')
      return print({ migrations: facts.migrations, environment: facts.environment })
    }
    case 'post-restore': {
      const report = await withPool(config, (pool) => postRestore(pool))
      print(report)
      if (report.problems.length) process.exitCode = 1
      return undefined
    }
    case 'integrity': {
      const problems = await withPool(config, (pool) => integrityProblems(pool))
      print(problems)
      if (Object.keys(problems).length) process.exitCode = 1
      return undefined
    }
    case 'facts': {
      const { media, ...facts } = await withPool(config, (pool) => databaseFacts(pool))
      return print({ ...facts, media: media.length })
    }
    case 'media-backup': {
      const { media } = await readManifest(option(argv, 'manifest'))
      const report = await backupMedia({ storage: configuredMediaStorage(config), media, dir: path.resolve(option(argv, 'to')) })
      print(report)
      if (report.unavailable.length) process.exitCode = 1
      return undefined
    }
    case 'media-verify': {
      const { media } = await readManifest(option(argv, 'manifest'))
      const from = option(argv, 'from', { required: false })
      const problems = await verifyMedia({ storage: from ? createLocalMediaStorage(path.resolve(from)) : configuredMediaStorage(config), media })
      print({ checked: media.length, problems })
      if (problems.length) process.exitCode = 1
      return undefined
    }
    default:
      throw new ConfigError('Use one of: backup, restore, post-restore, integrity, facts, media-backup, media-verify, release-manifest, offsite-upload, offsite-media, offsite-verify.')
  }
}

const entry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href
if (entry === import.meta.url) {
  main().catch((error) => {
    const known = [ConfigError, DatabaseSafetyError, RecoveryError].some((type) => error instanceof type)
    console.error(known ? error.message : 'The recovery command failed.')
    process.exitCode = 1
  })
}
