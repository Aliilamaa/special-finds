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

test('all migrations build a clean schema including email outbox, password resets, homepage pictures, and option images', async () => {
  const config = loadConfig(process.env)
  const control = new Pool({ connectionString: config.databaseUrl })
  const schema = `migration_clean_${process.pid}`
  await assertTestDatabase(control)
  await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
  await control.query(`CREATE SCHEMA ${schema}`)
  const isolated = new Pool({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` })
  try {
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 27)
    const state = (await isolated.query(
      "SELECT to_regclass('email_outbox') AS outbox,to_regclass('admin_password_resets') AS resets,(SELECT count(*)::int FROM schema_migrations) AS migrations,(SELECT count(*)::int FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='order_items' AND column_name='image_url') AS image_url",
    )).rows[0]
    assert.equal(state.outbox, 'email_outbox')
    assert.equal(state.resets, 'admin_password_resets')
    assert.equal(state.migrations, 27)
    assert.equal((await isolated.query("SELECT to_regclass('product_save_operations') AS operations,to_regclass('product_save_stage_media') AS staged_media,to_regclass('product_save_storage_attempts') AS attempts")).rows[0].attempts, 'product_save_storage_attempts')
    assert.equal((await isolated.query("SELECT to_regclass('homepage_pictures') AS table_name")).rows[0].table_name, 'homepage_pictures')
    assert.equal((await isolated.query("SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='product_option_values' AND column_name='media_id'")).rowCount, 1)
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

test('migrations 012 to 027 upgrade a schema already at 011 and then apply nothing more', async () => {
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
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 16)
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

test('migration 025 upgrades a schema at 024 without changing existing data and supports option images', async () => {
  const config = loadConfig(process.env)
  const control = new Pool({ connectionString: config.databaseUrl })
  const schema = `migration_024_existing_${process.pid}`
  const source = new URL('../db/migrations/', import.meta.url)
  const upTo023 = await mkdtemp(path.join(os.tmpdir(), 'sf-migrations-'))
  const migration024 = await mkdtemp(path.join(os.tmpdir(), 'sf-migration-024-'))
  const migration025 = await mkdtemp(path.join(os.tmpdir(), 'sf-migration-025-'))
  await assertTestDatabase(control)
  await control.query(`CREATE SCHEMA ${schema}`)
  const isolated = new Pool({ connectionString: config.databaseUrl, options: `-c search_path=${schema}` })
  try {
    for (const name of (await readdir(source)).filter((file) => file < '024')) await copyFile(new URL(name, source), path.join(upTo023, name))
    await copyFile(new URL('024_homepage_pictures.sql', source), path.join(migration024, '024_homepage_pictures.sql'))
    await copyFile(new URL('025_option_value_images.sql', source), path.join(migration025, '025_option_value_images.sql'))
    assert.equal(await runMigrations({ pool: isolated, directory: upTo023, logger: silent }), 23)
    const product = (await isolated.query("INSERT INTO products(status,name,slug,base_price_cents) VALUES('draft','Existing','existing',1000) RETURNING id")).rows[0].id
    const variant = (await isolated.query("INSERT INTO product_variants(product_id,combination_key,stock) VALUES($1,'manual',7) RETURNING id", [product])).rows[0].id
    await isolated.query("INSERT INTO sku_registry(sku_key,product_id) VALUES('existing-product',$1)", [product])
    await isolated.query("INSERT INTO sku_registry(sku_key,variant_id) VALUES('existing-variant',$1)", [variant])
    const option = (await isolated.query("INSERT INTO product_options(product_id,name,position) VALUES($1,'Finish',1) RETURNING id", [product])).rows[0].id
    const optionValue = (await isolated.query("INSERT INTO product_option_values(option_id,label,position) VALUES($1,'Rose',1) RETURNING id", [option])).rows[0].id
    const homepageMedia = (await isolated.query("INSERT INTO media_files(storage_key,original_filename,content_type,byte_size) VALUES('homepage.png','homepage.png','image/png',10) RETURNING id")).rows[0].id
    const optionMediaFile = (await isolated.query("INSERT INTO media_files(storage_key,original_filename,content_type,byte_size) VALUES('option.png','option.png','image/png',10) RETURNING id")).rows[0].id
    const optionMedia = (await isolated.query("INSERT INTO product_media(product_id,media_file_id,position) VALUES($1,$2,1) RETURNING id", [product, optionMediaFile])).rows[0].id
    const order = (await isolated.query(`
      INSERT INTO orders(tracking_id,checkout_key,status,payment_status,payment_method,customer_name,customer_email,customer_phone,delivery_zone,delivery_area,delivery_address,subtotal_cents,delivery_fee_cents,total_cents,placed_at)
      VALUES('SF-AAAAAA','00000000-0000-4000-8000-000000000001','pending_confirmation','unpaid','cod','Customer','customer@example.test','+96170123456','inside_beirut','Beirut','Test address',1000,0,1000,now()) RETURNING id
    `)).rows[0].id
    await isolated.query("INSERT INTO order_items(order_id,line_number,product_id,variant_id,product_name,sku,quantity,unit_price_cents) VALUES($1,1,$2,$3,'Existing','EXISTING',1,1000)", [order, product, variant])
    await isolated.query("INSERT INTO stock_movements(variant_id,quantity_change,stock_after,reason,source) VALUES($1,7,7,'received','inventory')", [variant])
    assert.equal(await runMigrations({ pool: isolated, directory: migration024, logger: silent }), 1)
    await isolated.query("INSERT INTO homepage_pictures(media_file_id,position,alt_text) VALUES($1,1,'Existing homepage picture')", [homepageMedia])
    const snapshot = async () => ({
      products: (await isolated.query('SELECT id,name,slug,base_price_cents FROM products ORDER BY id')).rows,
      variants: (await isolated.query('SELECT id,product_id,stock FROM product_variants ORDER BY id')).rows,
      optionValues: (await isolated.query('SELECT id,option_id,label,position,price_adjustment_cents,is_active FROM product_option_values ORDER BY id')).rows,
      skuRegistry: (await isolated.query('SELECT sku_key,product_id,variant_id FROM sku_registry ORDER BY sku_key')).rows,
      movements: (await isolated.query('SELECT id,variant_id,quantity_change,stock_after,reason,source FROM stock_movements ORDER BY id')).rows,
      orders: (await isolated.query('SELECT id,tracking_id,status,total_cents FROM orders ORDER BY id')).rows,
      orderItems: (await isolated.query('SELECT order_id,line_number,product_id,variant_id,sku,quantity,unit_price_cents FROM order_items ORDER BY order_id,line_number')).rows,
      homepagePictures: (await isolated.query('SELECT media_file_id,position,alt_text FROM homepage_pictures ORDER BY position')).rows,
      onHand: (await isolated.query('SELECT on_hand FROM variant_stock WHERE variant_id=$1', [variant])).rows[0],
    })
    const before = await snapshot()

    assert.equal(await runMigrations({ pool: isolated, directory: migration025, logger: silent }), 1)
    assert.equal((await isolated.query("SELECT to_regclass('homepage_pictures') AS table_name")).rows[0].table_name, 'homepage_pictures')
    assert.equal((await isolated.query("SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='product_option_values' AND column_name='media_id'")).rowCount, 1)
    assert.equal((await isolated.query("SELECT indexname FROM pg_indexes WHERE schemaname=current_schema() AND indexname='product_option_values_media_idx'")).rowCount, 1)
    assert.match((await isolated.query("SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='product_option_values'::regclass AND conname='product_option_values_media_id_fkey'")).rows[0].definition, /FOREIGN KEY \(media_id\) REFERENCES product_media\(id\) ON DELETE SET NULL/)
    assert.equal((await isolated.query('SELECT media_id FROM product_option_values WHERE id=$1', [optionValue])).rows[0].media_id, null, 'existing option values default to no image')
    await isolated.query('UPDATE product_option_values SET media_id=$2 WHERE id=$1', [optionValue, optionMedia])
    assert.equal((await isolated.query('SELECT media_id FROM product_option_values WHERE id=$1', [optionValue])).rows[0].media_id, optionMedia, 'new option image reference works')
    await assert.rejects(isolated.query('UPDATE product_option_values SET media_id=9223372036854775807 WHERE id=$1', [optionValue]), /foreign key constraint/)
    await isolated.query('DELETE FROM product_media WHERE id=$1', [optionMedia])
    assert.equal((await isolated.query('SELECT media_id FROM product_option_values WHERE id=$1', [optionValue])).rows[0].media_id, null, 'deleting its image safely clears the reference')
    assert.deepEqual(await snapshot(), before)
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 2)
    const stagingTables = (await isolated.query("SELECT to_regclass('product_save_operations') AS operations,to_regclass('product_save_stage_media') AS staged_media,to_regclass('product_save_storage_attempts') AS attempts")).rows[0]
    assert.deepEqual(stagingTables, { operations: 'product_save_operations', staged_media: 'product_save_stage_media', attempts: 'product_save_storage_attempts' })
    assert.deepEqual(await snapshot(), before, 'staging migrations preserve existing products, variants, orders, media, and inventory')
    assert.equal(await runMigrations({ pool: isolated, logger: silent }), 0)
  } finally {
    await isolated.end()
    await control.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`)
    await control.end()
    await rm(upTo023, { recursive: true, force: true })
    await rm(migration024, { recursive: true, force: true })
    await rm(migration025, { recursive: true, force: true })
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
