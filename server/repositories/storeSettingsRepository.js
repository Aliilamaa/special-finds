export async function findStoreSettings(db) {
  const result = await db.query(
    `SELECT support_email, business_phone, instagram_url, order_notification_email,
            free_delivery, delivery_fee_inside_cents, delivery_fee_outside_cents, checkout_paused, updated_at
     FROM store_settings
     WHERE id = 1`,
  )
  return result.rows[0]
}

export async function updateStoreSettings(db, values) {
  const result = await db.query(
    `UPDATE store_settings
     SET support_email = $1,
         business_phone = $2,
         instagram_url = $3,
         order_notification_email = $4,
         free_delivery = $5,
         delivery_fee_inside_cents = $6,
         delivery_fee_outside_cents = $7
     WHERE id = 1
     RETURNING support_email, business_phone, instagram_url, order_notification_email,
               free_delivery, delivery_fee_inside_cents, delivery_fee_outside_cents, checkout_paused, updated_at`,
    [
      values.supportEmail,
      values.businessPhone,
      values.instagramUrl,
      values.orderNotificationEmail,
      values.freeDelivery,
      values.deliveryFeeInsideCents,
      values.deliveryFeeOutsideCents,
    ],
  )
  return result.rows[0]
}

export async function lockStoreSettings(db) {
  return (await db.query('SELECT order_notification_email FROM store_settings WHERE id = 1 FOR UPDATE')).rows[0]
}
