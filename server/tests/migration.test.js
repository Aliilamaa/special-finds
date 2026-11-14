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

test('all migrations build a clean schema including email outbox, password resets, and homepage pictures', async () => {
  const config = loadConfig(process.env)
  const control = new Pool({ connectionString: config.databaseUrl })
  const schema = `migration_clean_${process.pid}`
  await assertTestDatabase(control)
  await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await control.query(`CREATE SCHEMA ${schema}`)
  const isolated = new Pool({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` })
  try {
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 24)
    const state = (await isolated.query(
      "SELECT to_regclass('email_outbox') AS outbox,to_regclass('admin_password_resets') AS resets,(SELECT count(*)::int FROM schema_migrations) AS migrations,(SELECT count(*)::int FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='order_items' AND column_name='image_url') AS image_url",
    )).rows[0]
    assert.equal(state.outbox, 'email_outbox')
    assert.equal(state.resets, 'admin_password_resets')
    assert.equal(state.migrations, 24)
    assert.equal((await isolated.query("SELECT to_regclass('homepage_pictures') AS table_name")).rows[0].table_name, 'homepage_pictures')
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

test('migrations 012 to 024 upgrade a schema already at 011 and then apply nothing more', async () => {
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
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 13)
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

test('migration 024 upgrades an existing 001-023 schema without changing product, stock, or order data', async () => {
  const config = loadConfig(process.env)
  const control = new Pool({ connectionString: config.databaseUrl })
  const schema = `migration_024_existing_${process.pid}`
  const source = new URL('../db/migrations/', import.meta.url)
  const upTo023 = await mkdtemp(path.join(os.tmpdir(), 'sf-migrations-'))
  await assertTestDatabase(control)
  await control.query(`CREATE SCHEMA ${schema}`)
  const isolated = new Pool({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` })
  try {
    for (const name of (await readdir(source)).filter((file) => file < '024')) await copyFile(new URL(name, source), path.join(upTo023, name))
    assert.equal(await runMigrations({ pool: isolated, directory: upTo023, logger: silent }), 23)
    const product = (await isolated.query("INSERT INTO products(status,name,slug,base_price_cents) VALUES('draft','Existing','existing',1000) RETURNING id")).rows[0].id
    const variant = (await isolated.query("INSERT INTO product_variants(product_id,combination_key,stock) VALUES($1,'manual',7) RETURNING id", [product])).rows[0].id
    const order = (await isolated.query(`
      INSERT INTO orders(tracking_id,checkout_key,status,payment_status,payment_method,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
      VALUES('SF-AAAAAA','00000000-0000-4000-8000-000000000001','pending_confirmation','unpaid','cod','Customer','customer@example.test','+96170123456','inside_beirut','Beirut','Test address',1000,0,1000,now()) RETURNING id
    `)).rows[0].id
    await isolated.query("INSERT INTO order_items(order_id,line_number,product_id,variant_id,product_name,sku,quantity,unit_price_cents) VALUES($1,1,$2,$3,'Existing','EXISTING',1,1000)", [order, product, variant])
    await isolated.query("INSERT INTO stock_movements(variant_id,quantity_change,stock_after,reason,source) VALUES($1,7,7,'received','inventory')", [variant])
    const before = (await isolated.query(`
      SELECT (SELECT count(*) FROM products) AS products, (SELECT count(*) FROM product_variants) AS variants,
        (SELECT count(*) FROM stock_movements) AS movements, (SELECT count(*) FROM orders) AS orders,
        (SELECT count(*) FROM order_items) AS order_items,
        (SELECT on_hand FROM variant_stock WHERE variant_id=$1) AS on_hand
    `, [variant])).rows[0]

    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 1)
    assert.equal((await isolated.query("SELECT to_regclass('homepage_pictures') AS table_name")).rows[0].table_name, 'homepage_pictures')
    assert.deepEqual((await isolated.query(`
      SELECT (SELECT count(*) FROM products) AS products, (SELECT count(*) FROM product_variants) AS variants,
        (SELECT count(*) FROM stock_movements) AS movements, (SELECT count(*) FROM orders) AS orders,
        (SELECT count(*) FROM order_items) AS order_items,
        (SELECT on_hand FROM variant_stock WHERE variant_id=$1) AS on_hand
    `, [variant])).rows[0], before)
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 0)
  } finally {
    await isolated.end()
    await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await control.end()
    await rm(upTo023, { recursive: true, force: true })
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
