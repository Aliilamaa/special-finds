import assert from 'node:assert/strict'
import { assertTestDatabase } from '../db/safety.js'

export async function resetTestDatabase(pool) {
  await assertTestDatabase(pool)
  await pool.query(`
    TRUNCATE TABLE
      admin_password_resets,
      admin_sessions,
      stock_movements,
      email_outbox,
      admin_notifications,
      payment_transactions,
      order_status_history,
      order_items,
      orders,
      variant_option_values,
      sku_registry,
      product_variants,
      product_option_values,
      product_options,
      product_media,
      products,
      categories,
      brands,
      content_versions,
      homepage_pictures,
      store_settings,
      media_files,
      admins,
      deployment_environment
    RESTART IDENTITY CASCADE
  `)
  await pool.query('INSERT INTO store_settings (id) VALUES (1)')
}

export async function expectPgError(promise, codes) {
  const accepted = Array.isArray(codes) ? codes : [codes]
  await assert.rejects(promise, (error) => accepted.includes(error.code))
}
