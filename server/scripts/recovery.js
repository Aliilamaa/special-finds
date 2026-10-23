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
      throw new ConfigError('Use one of: backup, restore, post-restore, integrity, facts, media-backup, media-verify, release-manifest.')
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
