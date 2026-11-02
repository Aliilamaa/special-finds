import assert from 'node:assert/strict'
import { copyFile, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import pg from 'pg'
import test from 'node:test'
import { loadConfig } from '../config.js'
import { assertTestDatabase } from '../db/safety.js'
import { MigrationError, runMigrations } from '../db/migrate.js'

const { Pool } = pg
const silent = { info() {}, error() {} }

test('all migrations build a clean schema including email outbox and Admin password resets', async () => {
  const config = loadConfig(process.env)
  const control = new Pool({ connectionString: config.databaseUrl })
  const schema = `migration_clean_${process.pid}`
  await assertTestDatabase(control)
  await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await control.query(`CREATE SCHEMA ${schema}`)
  const isolated = new Pool({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` })
  try {
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 23)
    const state = (await isolated.query(
      "SELECT to_regclass('email_outbox') AS outbox,to_regclass('admin_password_resets') AS resets,(SELECT count(*)::int FROM schema_migrations) AS migrations,(SELECT count(*)::int FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='order_items' AND column_name='image_url') AS image_url",
    )).rows[0]
    assert.equal(state.outbox, 'email_outbox')
    assert.equal(state.resets, 'admin_password_resets')
    assert.equal(state.migrations, 23)
    assert.equal(state.image_url, 1)
    // 019: the marker table exists, and no migration writes a marker (only the staging bootstrap does).
    assert.equal((await isolated.query('SELECT count(*)::int AS count FROM deployment_environment')).rows[0].count, 0)
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 0)
  } finally {
    await isolated.end()
    await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await control.end()
  }
})

test('migrations 012 to 023 upgrade a schema already at 011 and then apply nothing more', async () => {
  const config = loadConfig(process.env)
  const control = new Pool({ connectionString: config.databaseUrl })
  const schema = `migration_upgrade_${process.pid}`
  const source = new URL('../db/migrations/', import.meta.url)
  const upTo011 = await mkdtemp(path.join(os.tmpdir(), 'sf-migrations-'))
  await assertTestDatabase(control)
  await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await control.query(`CREATE SCHEMA ${schema}`)
  const isolated = new Pool({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` })
  try {
    for (const name of (await readdir(source)).filter((file) => file < '012')) await copyFile(new URL(name, source), path.join(upTo011, name))
    assert.equal(await runMigrations({ pool: isolated, directory: upTo011, logger: silent }), 11)
    const existingProduct = (await isolated.query("INSERT INTO products(status,name) VALUES('draft','Existing product') RETURNING id")).rows[0]
    assert.equal((await isolated.query("SELECT to_regclass('email_outbox') AS outbox")).rows[0].outbox, null)
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 12)
    assert.equal((await isolated.query("SELECT to_regclass('email_outbox') AS outbox")).rows[0].outbox, 'email_outbox')
    assert.equal((await isolated.query("SELECT to_regclass('admin_password_resets') AS resets")).rows[0].resets, 'admin_password_resets')
    assert.equal((await isolated.query("SELECT count(*)::int AS count FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='order_items' AND column_name='image_url'")).rows[0].count, 1)
    assert.deepEqual((await isolated.query('SELECT status,name,creation_key,creation_payload_hash FROM products WHERE id=$1', [existingProduct.id])).rows[0], {
      status: 'draft', name: 'Existing product', creation_key: null, creation_payload_hash: null,
    })
    // 018: a customer phone is E.164 for any country now, with the Lebanese-only shape gone.
    const phone = (await isolated.query("SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = to_regclass('orders') AND conname='orders_customer_phone_check'")).rows[0].definition
    assert.match(phone, /customer_phone ~ /)
    assert.doesNotMatch(phone, /961/)
    // 014/021: the cancellation email is an allowed message type, paired with its own template versions only.
    const checks = (await isolated.query("SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = to_regclass('email_outbox') AND conname IN ('email_outbox_message_type_check','email_outbox_template_check') ORDER BY conname")).rows
    assert.match(checks[0].definition, /customer_order_cancelled/)
    assert.match(checks[1].definition, /'customer_order_cancelled'::text\) AND \(template_version = ANY \(ARRAY\['customer-order-cancelled:v1'::text, 'customer-order-cancelled:v2'::text\]\)/)
    // 021: held/expired/cancelled outbox states.
    assert.match((await isolated.query("SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = to_regclass('email_outbox') AND conname = 'email_outbox_status_check'")).rows[0].definition, /held.*expired.*cancelled/)
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 0)
  } finally {
    await isolated.end()
    await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await control.end()
    await rm(upTo011, { recursive: true, force: true })
  }
})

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
