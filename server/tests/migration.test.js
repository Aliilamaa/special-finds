import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import pg from 'pg'
import test from 'node:test'
import { loadConfig } from '../config.js'
import { assertTestDatabase } from '../db/safety.js'
import { MigrationError, runMigrations } from '../db/migrate.js'

const { Pool } = pg
const silent = { info() {}, error() {} }

test('migration runner refuses an edited applied migration in an isolated test schema', async () => {
  const config = loadConfig(process.env)
  const control = new Pool({ connectionString: config.databaseUrl })
  const schema = `migration_checksum_${process.pid}`
  const directory = await mkdtemp(path.join(os.tmpdir(), 'special-finds-migration-'))
  await assertTestDatabase(control)
  await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await control.query(`CREATE SCHEMA ${schema}`)

  const isolated = new Pool({
    connectionString: config.databaseUrl,
    options: `-c search_path=${schema}`,
  })

  try {
    const file = path.join(directory, '001_probe.sql')
    await writeFile(file, 'CREATE TABLE checksum_probe (id integer PRIMARY KEY);\n')
    assert.equal(await runMigrations({ pool: isolated, directory, logger: silent }), 1)
    await writeFile(file, 'CREATE TABLE checksum_probe (id bigint PRIMARY KEY);\n')
    await assert.rejects(
      () => runMigrations({ pool: isolated, directory, logger: silent }),
      MigrationError,
    )
  } finally {
    await isolated.end()
    await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await control.end()
    await rm(directory, { recursive: true, force: true })
  }
})
